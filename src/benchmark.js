import path from "node:path";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { expectedAdapterFiles, expectedChecksumAdapterFiles } from "./adapters.js";
import { checksum, copyDir, ensureDir, pathExists, readJson, readText, writeJsonFile, writeTextFile } from "./fs-utils.js";
import { initProject } from "./generate.js";
import { assertPathInside, assertSafePathSegment, prepareGeneratedDirectory, prepareMaterializationCases } from "./path-policy.js";
import { loadProject } from "./project.js";
import { sourceChecksum } from "./render.js";
import { scanRepository } from "./scan.js";
import { validationScriptNames } from "./package-command.js";

const DEFAULT_FORMAT = "terminal-style";
const DEFAULT_RUN_ID = "terminal-style";
const DEFAULT_OUTPUT = ".agent/evals/external/terminal-style";
const TERMINAL_BENCH_FORMAT = "terminal-bench";
const TERMINAL_BENCH_OUTPUT = ".agent/evals/external/terminal-bench";
const DEFAULT_LOCAL_RUN_OUTPUT = ".agent/evals/external/local-runs/local-terminal-style-latest.json";
const DEFAULT_RESULTS_INPUT = ".agent/evals/external/results";
const MODES = ["baseline", "treatment"];
const SUPPORTED_EXPORT_FORMATS = [DEFAULT_FORMAT, TERMINAL_BENCH_FORMAT];

function benchmarkManifestChecksum(manifest) {
  return checksum({
    schemaVersion: manifest.schemaVersion,
    cases: (manifest.cases ?? []).map((item) => ({ id: item.id, fixture: item.fixture, task: item.task })),
    metrics: manifest.metrics ?? [],
    defaultMode: manifest.defaultMode ?? null
  });
}

export async function evalBenchmarkExport(root, options = {}) {
  const format = options.format ?? DEFAULT_FORMAT;
  if (!SUPPORTED_EXPORT_FORMATS.includes(format)) {
    throw new Error(`Unsupported benchmark export format: ${format}. Supported formats: ${SUPPORTED_EXPORT_FORMATS.join(", ")}.`);
  }
  const runId = assertSafePathSegment(options.runId ?? options["run-id"] ?? DEFAULT_RUN_ID, "Benchmark export run id");
  const outputRoot = assertPathInside(root, path.resolve(root, options.out ?? defaultBenchmarkOutput(format)), "Benchmark export --out");
  const manifest = await readJson(path.join(root, ".agent/evals/manifest.json"));
  const selectedCases = selectCases(manifest, options.cases);
  const preparedCases = await prepareMaterializationCases(root, outputRoot, selectedCases, "Benchmark eval");
  const selectedModes = selectModes(options.modes);
  const tasks = [];

  await prepareGeneratedDirectory(root, outputRoot, {
    label: "Benchmark export --out",
    ownerKind: "agent-ready-benchmark-export",
    reset: true
  });
  await ensureDir(outputRoot);
  await ensureDir(path.join(outputRoot, "tasks"));

  for (const prepared of preparedCases) {
    for (const mode of selectedModes) {
      tasks.push(await writeBenchmarkTask(outputRoot, runId, format, prepared.evalCase, mode, prepared.fixtureRoot));
    }
  }

  const exportManifest = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-export",
    format,
    runId,
    createdAt: new Date().toISOString(),
    sourceManifest: ".agent/evals/manifest.json",
    sourceManifestChecksum: benchmarkManifestChecksum(manifest),
    note: format === TERMINAL_BENCH_FORMAT
      ? "Terminal-Bench task-directory export for external harness preflight. Not an official benchmark result until run and recorded."
      : "Terminal-Bench-inspired local task package; not an official Terminal-Bench runner artifact.",
    cases: selectedCases.map((item) => ({ id: item.id, fixture: item.fixture, task: item.task })),
    modes: selectedModes,
    tasks
  };
  await writeJsonFile(path.join(outputRoot, "manifest.json"), exportManifest);
  await writeTextFile(path.join(outputRoot, "README.md"), renderReadme(exportManifest));
  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-export",
    format,
    runId,
    root: outputRoot,
    artifact: path.join(outputRoot, "manifest.json"),
    sourceManifestChecksum: exportManifest.sourceManifestChecksum,
    cases: selectedCases.length,
    tasks: tasks.length,
    taskFiles: tasks.map((item) => item.taskFile)
  };
}

export async function evalBenchmarkReport(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? DEFAULT_OUTPUT);
  const manifestPath = path.join(inputRoot, "manifest.json");
  const diagnostics = [];
  const summary = {
    input: inputRoot,
    format: null,
    cases: 0,
    modes: [],
    tasks: 0,
    taskFiles: 0,
    testScripts: 0,
    validationScriptChecksExpected: 0,
    validationScriptChecks: 0,
    adapterChecksumChecksExpected: 0,
    adapterChecksumChecks: 0,
    generatedPathHintChecksExpected: 0,
    generatedPathHintChecks: 0,
    metadataFiles: 0,
    oracleFiles: 0,
    terminalBenchTaskYamlFiles: 0,
    terminalBenchDockerfiles: 0,
    terminalBenchComposeFiles: 0,
    terminalBenchSolutionFiles: 0,
    terminalBenchTestsFiles: 0,
    workspaces: 0,
    treatmentAdapterComplete: 0,
    sourceManifestChecksum: null,
    currentManifestChecksum: null,
    sourceManifestFresh: false,
    complete: false
  };

  if (!pathExists(manifestPath)) {
    diagnostics.push(warn("benchmark.export.missing", "Benchmark export manifest is missing.", { subject: manifestPath }));
    return benchmarkReport(root, { inputRoot, manifest: null, summary, diagnostics, options });
  }

  let manifest;
  try {
    manifest = await readJson(manifestPath);
  } catch (error) {
    diagnostics.push(errorDiagnostic("benchmark.export.invalid_json", `Cannot read benchmark export manifest: ${error.message}`));
    return benchmarkReport(root, { inputRoot, manifest: null, summary, diagnostics, options });
  }

  const sourceManifest = await readJson(path.join(root, ".agent/evals/manifest.json"));
  const currentManifestChecksum = benchmarkManifestChecksum(sourceManifest);
  summary.cases = manifest.cases?.length ?? 0;
  summary.format = manifest.format ?? null;
  summary.modes = manifest.modes ?? [];
  summary.tasks = manifest.tasks?.length ?? 0;
  summary.sourceManifestChecksum = manifest.sourceManifestChecksum ?? null;
  summary.currentManifestChecksum = currentManifestChecksum;
  summary.sourceManifestFresh = Boolean(summary.sourceManifestChecksum) && summary.sourceManifestChecksum === currentManifestChecksum;

  diagnostics.push(...validateBenchmarkManifest(sourceManifest, manifest, {
    currentManifestChecksum,
    requireAllCases: Boolean(options.requireAllCases)
  }));
  for (const task of manifest.tasks ?? []) {
    diagnostics.push(...await validateBenchmarkTask(inputRoot, task, summary, manifest.format ?? DEFAULT_FORMAT));
  }

  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  summary.complete = errors === 0 && warnings === 0 && summary.tasks > 0;
  return benchmarkReport(root, { inputRoot, manifest, summary, diagnostics, options });
}

export async function evalBenchmarkRun(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? DEFAULT_OUTPUT);
  const outputFile = path.resolve(root, options.out ?? defaultBenchmarkRunOutput(options));
  assertPathInside(root, outputFile, "Benchmark local run --out");
  const runId = safeId(options.runId ?? options["run-id"] ?? defaultBenchmarkRunId(options));
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const diagnostics = [];
  const exportReport = await evalBenchmarkReport(root, {
    input: inputRoot,
    requireAllCases: Boolean(options.requireAllCases)
  });
  diagnostics.push(...exportReport.diagnostics);

  let manifest = null;
  try {
    manifest = await readJson(path.join(inputRoot, "manifest.json"));
  } catch (error) {
    diagnostics.push(errorDiagnostic("benchmark_run.manifest.unreadable", `Cannot read benchmark export manifest: ${error.message}`));
  }

  const selectedTasks = selectBenchmarkRunTasks(manifest?.tasks ?? [], options.tasks ?? options.task);
  const taskResults = [];
  for (const task of selectedTasks) {
    taskResults.push(await runBenchmarkTaskSmoke(inputRoot, task));
  }

  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const failed = taskResults.filter((item) => item.status === "failed").length;
  const passed = taskResults.filter((item) => item.status === "passed").length;
  const total = taskResults.length;
  const success = Boolean(exportReport.summary.complete && total > 0 && failed === 0 && errors === 0);
  const durationMs = Math.round(performance.now() - started);
  const summary = {
    input: inputRoot,
    exportRunId: manifest?.runId ?? null,
    tasks: total,
    passed,
    failed,
    success,
    score: total ? round(passed / total) : 0,
    durationMs,
    exportComplete: Boolean(exportReport.summary.complete),
    exportDiagnostics: exportReport.diagnostics.length,
    diagnostics: diagnostics.length,
    errors,
    warnings,
    recorded: false
  };
  const run = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-local-run",
    id: runId,
    createdAt: startedAt,
    runner: {
      name: "local-terminal-style",
      official: false
    },
    source: {
      kind: "local-custom",
      input: inputRoot,
      command: benchmarkRunCommand(options)
    },
    summary,
    tasks: taskResults,
    diagnostics
  };
  await writeJsonFile(outputFile, run);
  run.artifact = outputFile;

  if (booleanValue(options.record)) {
    const record = await evalBenchmarkResultRecord(root, {
      out: options.resultsOut ?? options["results-out"] ?? options.resultsInput ?? options["results-input"] ?? DEFAULT_RESULTS_INPUT,
      id: options.recordId ?? options["record-id"] ?? runId,
      runner: "local-terminal-style",
      runnerVersion: "0.1.0",
      official: false,
      officialComparable: false,
      sourceKind: "local-custom",
      command: run.source.command,
      status: success ? "completed" : "failed",
      success,
      tasks: total,
      passed,
      failed,
      score: summary.score,
      durationMs,
      artifact: toProjectPath(root, outputFile),
      notes: "Local terminal-style smoke harness result. Not an official public benchmark result."
    });
    run.summary.recorded = true;
    run.recordArtifact = record.artifact;
    run.recordId = record.id;
    await writeJsonFile(outputFile, run);
  }

  return run;
}

export async function evalBenchmarkResultRecord(root, options = {}) {
  const outputRoot = path.resolve(root, options.out ?? options.input ?? DEFAULT_RESULTS_INPUT);
  assertPathInside(root, outputRoot, "Benchmark result output");
  const record = benchmarkResultRecordFromOptions(options);
  const diagnostics = validateBenchmarkResultRecord(record, { root });
  const errors = diagnostics.filter((item) => item.severity === "error");
  if (errors.length) {
    throw new Error(`Cannot record benchmark result: ${errors.map((item) => item.message).join("; ")}`);
  }
  const artifact = path.join(outputRoot, `${record.id}.json`);
  await writeJsonFile(artifact, record);
  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-result-record",
    artifact,
    id: record.id,
    official: record.runner.official,
    officialComparable: record.claims.officialComparable,
    diagnostics
  };
}

export async function evalBenchmarkResultsReport(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? DEFAULT_RESULTS_INPUT);
  const diagnostics = [];
  const records = [];
  const files = pathExists(inputRoot) ? await listBenchmarkResultFiles(inputRoot) : [];
  for (const file of files) {
    try {
      const record = await readJson(file);
      const recordDiagnostics = validateBenchmarkResultRecord(record, { root, file });
      diagnostics.push(...recordDiagnostics);
      records.push({
        file,
        record,
        valid: !recordDiagnostics.some((item) => item.severity === "error" && item.subject === file),
        officialComparable: isOfficialComparableRecord(record, recordDiagnostics, file)
      });
    } catch (error) {
      diagnostics.push(errorDiagnostic("benchmark_result.invalid_json", `Cannot read benchmark result JSON: ${error.message}`, { subject: file }));
    }
  }
  const summary = summarizeBenchmarkResults(inputRoot, records, diagnostics);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-results-report",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    summary,
    records: records.map((item) => summarizeBenchmarkResultRecord(item)),
    diagnostics
  };
  report.markdown = renderBenchmarkResultsReport(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalBenchmarkLocalRunReport(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.benchmarkInput ?? options["benchmark-input"] ?? DEFAULT_OUTPUT);
  const runFile = path.resolve(root, options.run ?? options.runInput ?? options["run-input"] ?? DEFAULT_LOCAL_RUN_OUTPUT);
  const resultsInput = options.resultsInput ?? options["results-input"] ?? options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_RESULTS_INPUT;
  const diagnostics = [];
  const benchmark = await evalBenchmarkReport(root, { input: inputRoot, requireAllCases: true });
  diagnostics.push(...benchmark.diagnostics);
  const manifest = await readJson(path.join(inputRoot, "manifest.json")).catch((error) => {
    diagnostics.push(errorDiagnostic("benchmark_local.manifest.unreadable", `Cannot read benchmark export manifest: ${error.message}`));
    return null;
  });
  const run = await readJson(runFile).catch((error) => {
    diagnostics.push(errorDiagnostic("benchmark_local.run.unreadable", `Cannot read local benchmark run: ${error.message}`, { subject: runFile }));
    return null;
  });
  const results = await evalBenchmarkResultsReport(root, { input: resultsInput });
  diagnostics.push(...results.diagnostics);

  const record = findLocalRunRecord(results, run);
  diagnostics.push(...validateBenchmarkLocalRun({ inputRoot, manifest, benchmark, run, runFile, record }));
  const summary = summarizeBenchmarkLocalRun({ run, runFile, benchmark, manifest, record, diagnostics });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-local-run-report",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    runInput: runFile,
    resultsInput: path.resolve(root, resultsInput),
    summary,
    diagnostics
  };
  report.markdown = renderBenchmarkLocalRunReport(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalBenchmarkFit(root, options = {}) {
  const benchmarkInput = options.input ?? options.benchmarkInput ?? options["benchmark-input"] ?? DEFAULT_OUTPUT;
  const resultsInput = options.resultsInput ?? options["results-input"] ?? options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_RESULTS_INPUT;
  const diagnostics = [];

  const benchmark = await captureBenchmarkFit(
    diagnostics,
    "benchmark_fit.export.unavailable",
    () => evalBenchmarkReport(root, { input: benchmarkInput, requireAllCases: Boolean(options.requireAllCases) })
  );
  const results = await captureBenchmarkFit(
    diagnostics,
    "benchmark_fit.results.unavailable",
    () => evalBenchmarkResultsReport(root, { input: resultsInput })
  );

  const candidates = benchmarkFitCandidates({ benchmark, results });
  const summary = summarizeBenchmarkFit({ benchmark, results, candidates });
  const findings = benchmarkFitFindings({ benchmark, results, summary });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-fit",
    createdAt: new Date().toISOString(),
    benchmarkInput: path.resolve(root, benchmarkInput),
    resultsInput: path.resolve(root, resultsInput),
    summary,
    candidates,
    findings,
    diagnostics
  };
  report.markdown = renderBenchmarkFit(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalBenchmarkOfficialVerify(root, options = {}) {
  const benchmarkInput = options.input ?? options.benchmarkInput ?? options["benchmark-input"] ?? DEFAULT_OUTPUT;
  const resultsInput = options.resultsInput ?? options["results-input"] ?? options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_RESULTS_INPUT;
  const selectedRunner = await selectedOfficialBenchmarkRunner(root, options);
  const diagnostics = [];

  const benchmark = await captureBenchmarkFit(
    diagnostics,
    "benchmark_official.export.unavailable",
    () => evalBenchmarkReport(root, { input: benchmarkInput, requireAllCases: Boolean(options.requireAllCases ?? options["require-all-cases"]) })
  );
  const results = await captureBenchmarkFit(
    diagnostics,
    "benchmark_official.results.unavailable",
    () => evalBenchmarkResultsReport(root, { input: resultsInput })
  );

  diagnostics.push(...(benchmark?.diagnostics ?? []), ...(results?.diagnostics ?? []));
  const candidates = benchmarkFitCandidates({ benchmark, results });
  const summary = summarizeBenchmarkOfficialVerification({ benchmark, results, candidates, diagnostics, selectedRunner });
  const findings = benchmarkOfficialVerificationFindings({ summary });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-official-verification",
    createdAt: new Date().toISOString(),
    benchmarkInput: path.resolve(root, benchmarkInput),
    resultsInput: path.resolve(root, resultsInput),
    selectedRunner,
    summary,
    candidates,
    records: officialVerificationRecords(results, selectedRunner),
    findings,
    diagnostics
  };
  report.markdown = renderBenchmarkOfficialVerification(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalBenchmarkOfficialHandoff(root, options = {}) {
  const benchmarkInput = options.input ?? options.benchmarkInput ?? options["benchmark-input"] ?? DEFAULT_OUTPUT;
  const resultsInput = options.resultsInput ?? options["results-input"] ?? options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_RESULTS_INPUT;
  const selectedRunner = await selectedOfficialBenchmarkRunner(root, options);
  const commonOptions = {
    input: benchmarkInput,
    resultsInput,
    runner: selectedRunner,
    requireAllCases: options.requireAllCases ?? options["require-all-cases"]
  };
  const fit = await evalBenchmarkFit(root, commonOptions);
  const officialVerification = await evalBenchmarkOfficialVerify(root, commonOptions);
  const summary = summarizeBenchmarkOfficialHandoff({ fit, officialVerification, selectedRunner });
  const findings = benchmarkOfficialHandoffFindings({ summary });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-official-handoff",
    createdAt: new Date().toISOString(),
    benchmarkInput: path.resolve(root, benchmarkInput),
    resultsInput: path.resolve(root, resultsInput),
    selectedRunner,
    summary,
    candidates: fit.candidates,
    recordCommandTemplate: benchmarkOfficialRecordCommandTemplate(summary),
    verificationCommands: benchmarkOfficialVerificationCommands(),
    findings,
    diagnostics: [...fit.diagnostics, ...officialVerification.diagnostics]
  };
  report.markdown = renderBenchmarkOfficialHandoff(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalBenchmarkTerminalBenchPreflight(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? TERMINAL_BENCH_OUTPUT);
  const diagnostics = [];
  const benchmark = await captureBenchmarkFit(
    diagnostics,
    "terminal_bench_preflight.export.unavailable",
    () => evalBenchmarkReport(root, { input: inputRoot, requireAllCases: Boolean(options.requireAllCases ?? options["require-all-cases"]) })
  );
  diagnostics.push(...(benchmark?.diagnostics ?? []));
  const tools = inspectTerminalBenchTools(options);
  const agent = firstValue(options.agent);
  const model = firstValue(options.model);
  const runner = firstValue(options.runner) ?? "harbor";
  const taskCount = benchmark?.summary?.tasks ?? 0;
  const exportReady = Boolean(benchmark?.summary?.complete && benchmark?.summary?.sourceManifestFresh && benchmark?.summary?.format === TERMINAL_BENCH_FORMAT);
  const runnable = Boolean(exportReady && tools.docker.serverReady && (tools.harbor.present || tools.tb.present) && agent && model);
  const blockers = [];
  if (!exportReady) blockers.push("terminal-bench export is missing, stale, incomplete, or not in terminal-bench format");
  if (!tools.docker.present) blockers.push("Docker CLI is not available");
  else if (!tools.docker.serverReady) blockers.push("Docker server is not available");
  if (!tools.harbor.present && !tools.tb.present) blockers.push("Harbor or Terminal-Bench CLI is not available");
  if (!agent) blockers.push("agent name is not provided");
  if (!model) blockers.push("model name is not provided");
  if (benchmark?.summary?.format && benchmark.summary.format !== TERMINAL_BENCH_FORMAT) {
    blockers.push(`input format is ${benchmark.summary.format}, expected ${TERMINAL_BENCH_FORMAT}`);
  }
  const command = terminalBenchSuggestedCommand({
    inputRoot,
    runner,
    agent: agent ?? "<agent>",
    model: model ?? "<model>",
    nConcurrent: options.nConcurrent ?? options["n-concurrent"] ?? 1
  });
  const summary = {
    input: inputRoot,
    format: benchmark?.summary?.format ?? null,
    exportReady,
    tasks: taskCount,
    sourceManifestFresh: Boolean(benchmark?.summary?.sourceManifestFresh),
    dockerReady: tools.docker.serverReady,
    harborReady: tools.harbor.present,
    terminalBenchCliReady: tools.tb.present,
    agentProvided: Boolean(agent),
    modelProvided: Boolean(model),
    runner,
    runnable,
    blockers,
    officialComparableRecordReady: false
  };
  const findings = [];
  if (summary.runnable) {
    findings.push(info("terminal_bench_preflight.ready", "Terminal-Bench/Harbor prerequisites are present for a minimal external run."));
  } else {
    findings.push(warn("terminal_bench_preflight.blocked", `Terminal-Bench/Harbor run is blocked: ${blockers.join("; ") || "unknown blocker"}.`));
  }
  findings.push(info("terminal_bench_preflight.claim_boundary", "This preflight never records official-comparable evidence; record only after a real run artifact or URL exists."));
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-terminal-bench-preflight",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    summary,
    tools,
    suggestedCommand: command,
    installCommands: terminalBenchInstallCommands(),
    findings,
    diagnostics
  };
  report.markdown = renderTerminalBenchPreflight(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

async function writeBenchmarkTask(outputRoot, runId, format, evalCase, mode, fixtureRoot) {
  const taskId = `${evalCase.id}-${mode}`;
  const taskRoot = path.join(outputRoot, "tasks", taskId);
  const workspace = path.join(taskRoot, "workspace");
  await ensureDir(taskRoot);
  await copyDir(fixtureRoot, workspace);
  if (mode === "treatment") {
    await initProject(workspace);
  }

  const scan = await scanRepository(workspace);
  const project = await loadProjectIfPresent(workspace);
  const adapterFiles = project ? expectedAdapterFiles(project) : [];
  const adapterSourceChecksum = mode === "treatment" && project ? sourceChecksum(project) : null;
  const checksumAdapterFiles = mode === "treatment" && project ? expectedChecksumAdapterFiles(project) : [];
  const metadata = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-task",
    format,
    runId,
    id: taskId,
    caseId: evalCase.id,
    mode,
    task: evalCase.task,
    fixture: evalCase.fixture,
    workspace: "workspace",
    taskFile: "task.md",
    testScript: "test.sh",
    oracle: "oracle.json"
  };
  const oracle = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-oracle",
    id: taskId,
    caseId: evalCase.id,
    mode,
    task: evalCase.task,
    expectedEvidence: {
      packageManager: scan.packageManager?.name ?? "unknown",
      validationScripts: validationScripts(scan),
      generatedPathHints: scan.generatedPathHints ?? [],
      expectedAdapterFiles: adapterFiles,
      expectedAdapterChecksumFiles: checksumAdapterFiles,
      expectedAdapterSourceChecksum: adapterSourceChecksum
    },
    scoringNotes: [
      "This oracle records expected evidence for an external harness; it does not replace real Agent task judgment.",
      "Use trace recording to capture actual success, wrong commands, validation coverage, and failure taxonomy."
    ]
  };

  await writeTextFile(path.join(taskRoot, "task.md"), renderTask({ metadata, oracle }));
  await writeTextFile(path.join(taskRoot, "test.sh"), renderTestScript({ metadata, oracle }));
  await writeJsonFile(path.join(taskRoot, "metadata.json"), metadata);
  await writeJsonFile(path.join(taskRoot, "oracle.json"), oracle);
  if (format === TERMINAL_BENCH_FORMAT) {
    await writeTerminalBenchTaskFiles(taskRoot, metadata, oracle);
  }

  const task = {
    id: taskId,
    caseId: evalCase.id,
    mode,
    task: evalCase.task,
    taskRoot: toProjectPath(outputRoot, taskRoot),
    taskFile: toProjectPath(outputRoot, path.join(taskRoot, "task.md")),
    testScript: toProjectPath(outputRoot, path.join(taskRoot, "test.sh")),
    oracle: toProjectPath(outputRoot, path.join(taskRoot, "oracle.json")),
    workspace: toProjectPath(outputRoot, workspace)
  };
  if (format === TERMINAL_BENCH_FORMAT) {
    Object.assign(task, {
      taskYaml: toProjectPath(outputRoot, path.join(taskRoot, "task.yaml")),
      dockerfile: toProjectPath(outputRoot, path.join(taskRoot, "Dockerfile")),
      dockerCompose: toProjectPath(outputRoot, path.join(taskRoot, "docker-compose.yaml")),
      runTests: toProjectPath(outputRoot, path.join(taskRoot, "run-tests.sh")),
      solution: toProjectPath(outputRoot, path.join(taskRoot, "solution.sh")),
      tests: toProjectPath(outputRoot, path.join(taskRoot, "tests"))
    });
  }
  return task;
}

function validateBenchmarkManifest(sourceManifest, manifest, options = {}) {
  const diagnostics = [];
  if (manifest.kind !== "agent-ready-benchmark-export") {
    diagnostics.push(errorDiagnostic("benchmark.kind.invalid", "Benchmark manifest kind must be agent-ready-benchmark-export."));
  }
  if (!SUPPORTED_EXPORT_FORMATS.includes(manifest.format)) {
    diagnostics.push(errorDiagnostic("benchmark.format.unsupported", `Benchmark export format must be one of: ${SUPPORTED_EXPORT_FORMATS.join(", ")}.`));
  }
  if (!manifest.sourceManifestChecksum) {
    diagnostics.push(warn("benchmark.source_checksum.missing", "Benchmark export manifest does not record the source eval manifest checksum."));
  } else if (manifest.sourceManifestChecksum !== options.currentManifestChecksum) {
    diagnostics.push(warn("benchmark.source_checksum.stale", "Benchmark export was generated from a different source eval manifest checksum.", {
      exported: manifest.sourceManifestChecksum,
      current: options.currentManifestChecksum
    }));
  }
  const sourceCases = new Set((sourceManifest.cases ?? []).map((item) => item.id));
  const exportedCases = new Set((manifest.cases ?? []).map((item) => item.id));
  if (options.requireAllCases) {
    for (const caseId of sourceCases) {
      if (!exportedCases.has(caseId)) diagnostics.push(warn("benchmark.case.missing", `Benchmark export is missing manifest case: ${caseId}`));
    }
  }
  for (const item of manifest.cases ?? []) {
    if (!sourceCases.has(item.id)) diagnostics.push(warn("benchmark.case.unknown", `Benchmark export references unknown case: ${item.id}`));
  }
  const modes = new Set(manifest.modes ?? []);
  for (const mode of MODES) {
    if (!modes.has(mode)) diagnostics.push(warn("benchmark.mode.missing", `Benchmark export is missing mode: ${mode}`));
  }
  const expectedTaskCount = (manifest.cases?.length ?? 0) * (manifest.modes?.length ?? 0);
  if ((manifest.tasks?.length ?? 0) !== expectedTaskCount) {
    diagnostics.push(errorDiagnostic("benchmark.task_count.mismatch", `Benchmark export has ${manifest.tasks?.length ?? 0} tasks; expected ${expectedTaskCount}.`));
  }
  return diagnostics;
}

async function validateBenchmarkTask(inputRoot, task, summary, format = DEFAULT_FORMAT) {
  const diagnostics = [];
  const taskLabel = task.id ?? "unknown-task";
  const taskRoot = resolveExportPath(inputRoot, task.taskRoot);
  const taskFile = resolveExportPath(inputRoot, task.taskFile);
  const testScript = resolveExportPath(inputRoot, task.testScript);
  const metadataFile = path.join(taskRoot, "metadata.json");
  const oracleFile = resolveExportPath(inputRoot, task.oracle);
  const workspace = resolveExportPath(inputRoot, task.workspace);
  let testScriptText = "";

  if (pathExists(taskFile)) summary.taskFiles += 1;
  else diagnostics.push(errorDiagnostic("benchmark.task_file.missing", `Task file is missing for ${taskLabel}: ${task.taskFile}`));

  if (pathExists(testScript)) {
    summary.testScripts += 1;
    testScriptText = await readText(testScript).catch(() => "");
    if (!testScriptText.includes("set -euo pipefail")) diagnostics.push(warn("benchmark.test_script.weak", `Test script is missing strict shell flags for ${taskLabel}.`));
  } else {
    diagnostics.push(errorDiagnostic("benchmark.test_script.missing", `Test script is missing for ${taskLabel}: ${task.testScript}`));
  }

  if (pathExists(metadataFile)) {
    summary.metadataFiles += 1;
    const metadata = await readJson(metadataFile).catch(() => null);
    if (!metadata || metadata.id !== task.id || metadata.caseId !== task.caseId || metadata.mode !== task.mode || metadata.task !== task.task) {
      diagnostics.push(errorDiagnostic("benchmark.metadata.mismatch", `Metadata does not match manifest task ${taskLabel}.`));
    }
  } else {
    diagnostics.push(errorDiagnostic("benchmark.metadata.missing", `Metadata file is missing for ${taskLabel}.`));
  }

  let oracle = null;
  if (pathExists(oracleFile)) {
    summary.oracleFiles += 1;
    oracle = await readJson(oracleFile).catch(() => null);
    if (!oracle || oracle.kind !== "agent-ready-benchmark-oracle") {
      diagnostics.push(errorDiagnostic("benchmark.oracle.invalid", `Oracle file is invalid for ${taskLabel}.`));
    } else if (oracle.id !== task.id || oracle.caseId !== task.caseId || oracle.mode !== task.mode || oracle.task !== task.task) {
      diagnostics.push(errorDiagnostic("benchmark.oracle.mismatch", `Oracle does not match manifest task ${taskLabel}.`));
    } else {
      for (const scriptName of oracle.expectedEvidence?.validationScripts ?? []) {
        summary.validationScriptChecksExpected += 1;
        if (!testScriptText.includes(`# expected validation script: ${scriptName}`)) {
          diagnostics.push(errorDiagnostic("benchmark.test_script.validation_check_missing", `Test script does not check expected validation script "${scriptName}" for ${taskLabel}.`));
        } else {
          summary.validationScriptChecks += 1;
        }
      }
      const checksumFiles = oracle.expectedEvidence?.expectedAdapterChecksumFiles ?? [];
      summary.adapterChecksumChecksExpected += checksumFiles.length;
      if (checksumFiles.length && !oracle.expectedEvidence?.expectedAdapterSourceChecksum) {
        diagnostics.push(errorDiagnostic("benchmark.oracle.adapter_checksum_missing", `Oracle does not record an expected adapter source checksum for ${taskLabel}.`));
      }
    }
  } else {
    diagnostics.push(errorDiagnostic("benchmark.oracle.missing", `Oracle file is missing for ${taskLabel}: ${task.oracle}`));
  }

  if (pathExists(workspace)) {
    summary.workspaces += 1;
    if (!pathExists(path.join(workspace, "package.json"))) {
      diagnostics.push(errorDiagnostic("benchmark.workspace.package_missing", `Workspace has no package.json for ${taskLabel}.`));
    }
    if (task.mode === "baseline" && pathExists(path.join(workspace, "AGENTS.md"))) {
      diagnostics.push(errorDiagnostic("benchmark.baseline.generated_adapter_present", `Baseline workspace contains generated AGENTS.md for ${taskLabel}.`));
    }
    if (task.mode === "treatment") {
      const missingAdapters = (oracle?.expectedEvidence?.expectedAdapterFiles ?? []).filter((file) => !pathExists(path.join(workspace, file)));
      if (missingAdapters.length) {
        diagnostics.push(errorDiagnostic("benchmark.treatment.adapters_missing", `Treatment workspace is missing adapters for ${taskLabel}.`, { missingAdapters }));
      } else {
        summary.treatmentAdapterComplete += 1;
      }
      const expectedChecksum = oracle?.expectedEvidence?.expectedAdapterSourceChecksum ?? null;
      for (const file of oracle?.expectedEvidence?.expectedAdapterChecksumFiles ?? []) {
        const marker = adapterChecksumMarker(file, expectedChecksum);
        const scriptHasCheck = Boolean(expectedChecksum && testScriptText.includes(marker));
        const checksumStatus = await adapterChecksumStatus(path.join(workspace, file), expectedChecksum);
        if (!scriptHasCheck) {
          diagnostics.push(errorDiagnostic("benchmark.test_script.adapter_checksum_check_missing", `Test script does not check adapter checksum for ${file} in ${taskLabel}.`));
        }
        if (!checksumStatus.ok) {
          diagnostics.push(errorDiagnostic(checksumStatus.diagnosticCode, checksumStatus.message, { file, expectedChecksum, actualChecksum: checksumStatus.actualChecksum }));
        }
        if (scriptHasCheck && checksumStatus.ok) summary.adapterChecksumChecks += 1;
      }
      for (const hint of oracle?.expectedEvidence?.generatedPathHints ?? []) {
        summary.generatedPathHintChecksExpected += 1;
        const marker = generatedPathHintMarker(hint);
        const scriptHasCheck = testScriptText.includes(marker);
        const hintStatus = await generatedPathHintStatus(workspace, hint);
        if (!scriptHasCheck) {
          diagnostics.push(errorDiagnostic("benchmark.test_script.generated_path_hint_check_missing", `Test script does not check generated path hint "${hint}" for ${taskLabel}.`));
        }
        if (!hintStatus.ok) {
          diagnostics.push(errorDiagnostic(hintStatus.diagnosticCode, hintStatus.message, { hint, files: hintStatus.files }));
        }
        if (scriptHasCheck && hintStatus.ok) summary.generatedPathHintChecks += 1;
      }
    }
  } else {
    diagnostics.push(errorDiagnostic("benchmark.workspace.missing", `Workspace is missing for ${taskLabel}: ${task.workspace}`));
  }

  if (format === TERMINAL_BENCH_FORMAT) {
    const taskYaml = resolveExportPath(inputRoot, task.taskYaml ?? path.join(task.taskRoot ?? "", "task.yaml"));
    const dockerfile = resolveExportPath(inputRoot, task.dockerfile ?? path.join(task.taskRoot ?? "", "Dockerfile"));
    const dockerCompose = resolveExportPath(inputRoot, task.dockerCompose ?? path.join(task.taskRoot ?? "", "docker-compose.yaml"));
    const solution = resolveExportPath(inputRoot, task.solution ?? path.join(task.taskRoot ?? "", "solution.sh"));
    const testsFile = resolveExportPath(inputRoot, path.join(task.tests ?? path.join(task.taskRoot ?? "", "tests"), "test_agent_ready.py"));
    const runTests = resolveExportPath(inputRoot, task.runTests ?? task.testScript);
    if (pathExists(taskYaml)) {
      summary.terminalBenchTaskYamlFiles += 1;
      const text = await readText(taskYaml).catch(() => "");
      for (const marker of ["instruction: |-", "parser_name: pytest", "max_agent_timeout_sec:", "max_test_timeout_sec:"]) {
        if (!text.includes(marker)) diagnostics.push(errorDiagnostic("terminal_bench.task_yaml.field_missing", `task.yaml is missing ${marker} for ${taskLabel}.`));
      }
    } else {
      diagnostics.push(errorDiagnostic("terminal_bench.task_yaml.missing", `Terminal-Bench task.yaml is missing for ${taskLabel}.`));
    }
    if (pathExists(dockerfile)) summary.terminalBenchDockerfiles += 1;
    else diagnostics.push(errorDiagnostic("terminal_bench.dockerfile.missing", `Terminal-Bench Dockerfile is missing for ${taskLabel}.`));
    if (pathExists(dockerCompose)) summary.terminalBenchComposeFiles += 1;
    else diagnostics.push(errorDiagnostic("terminal_bench.compose.missing", `Terminal-Bench docker-compose.yaml is missing for ${taskLabel}.`));
    if (pathExists(solution)) summary.terminalBenchSolutionFiles += 1;
    else diagnostics.push(errorDiagnostic("terminal_bench.solution.missing", `Terminal-Bench solution.sh is missing for ${taskLabel}.`));
    if (pathExists(runTests)) {
      const runTestsText = await readText(runTests).catch(() => "");
      if (!runTestsText.includes("pytest") || !runTestsText.includes("$TEST_DIR/test_agent_ready.py")) {
        diagnostics.push(errorDiagnostic("terminal_bench.run_tests.invalid", `run-tests.sh does not run pytest test_agent_ready.py for ${taskLabel}.`));
      }
    }
    if (pathExists(testsFile)) {
      summary.terminalBenchTestsFiles += 1;
      const testsText = await readText(testsFile).catch(() => "");
      if (!testsText.includes("/app/workspace/package.json")) {
        diagnostics.push(errorDiagnostic("terminal_bench.tests.invalid", `Terminal-Bench pytest file does not check /app/workspace/package.json for ${taskLabel}.`));
      }
    } else {
      diagnostics.push(errorDiagnostic("terminal_bench.tests.missing", `Terminal-Bench pytest file is missing for ${taskLabel}.`));
    }
  }

  return diagnostics;
}

async function runBenchmarkTaskSmoke(inputRoot, task) {
  const started = performance.now();
  const taskRoot = resolveExportPath(inputRoot, task.taskRoot);
  const workspace = resolveExportPath(inputRoot, task.workspace);
  const metadataFile = path.join(taskRoot, "metadata.json");
  const oracleFile = resolveExportPath(inputRoot, task.oracle);
  const checks = [];
  const diagnostics = [];

  await taskCheck(checks, diagnostics, "task_file", pathExists(resolveExportPath(inputRoot, task.taskFile)), `Task file exists for ${task.id}.`);
  await taskCheck(checks, diagnostics, "test_script", pathExists(resolveExportPath(inputRoot, task.testScript)), `Smoke script exists for ${task.id}.`);
  await taskCheck(checks, diagnostics, "workspace", pathExists(workspace), `Workspace exists for ${task.id}.`);

  const metadata = await readJsonOrNull(metadataFile);
  taskCheck(checks, diagnostics, "metadata", Boolean(metadata && metadata.id === task.id && metadata.caseId === task.caseId && metadata.mode === task.mode && metadata.task === task.task), `Metadata matches manifest for ${task.id}.`);

  const oracle = await readJsonOrNull(oracleFile);
  taskCheck(checks, diagnostics, "oracle", Boolean(oracle && oracle.kind === "agent-ready-benchmark-oracle" && oracle.id === task.id && oracle.caseId === task.caseId && oracle.mode === task.mode && oracle.task === task.task), `Oracle matches manifest for ${task.id}.`);

  const packageFile = path.join(workspace, "package.json");
  const packageJson = await readJsonOrNull(packageFile);
  taskCheck(checks, diagnostics, "package_json", Boolean(packageJson), `Workspace package.json is readable for ${task.id}.`);
  taskCheck(checks, diagnostics, "package_scripts", Boolean(packageJson?.scripts && Object.keys(packageJson.scripts).length), `Workspace package.json has scripts for ${task.id}.`);
  for (const scriptName of oracle?.expectedEvidence?.validationScripts ?? []) {
    taskCheck(checks, diagnostics, `script:${scriptName}`, Boolean(packageJson?.scripts?.[scriptName]), `Workspace package.json has validation script "${scriptName}" for ${task.id}.`);
  }

  if (task.mode === "baseline") {
    taskCheck(checks, diagnostics, "baseline_clean", !pathExists(path.join(workspace, "AGENTS.md")), `Baseline workspace has no generated AGENTS.md for ${task.id}.`);
  }
  if (task.mode === "treatment") {
    const expectedAdapters = oracle?.expectedEvidence?.expectedAdapterFiles ?? [];
    for (const adapter of expectedAdapters) {
      taskCheck(checks, diagnostics, `adapter:${adapter}`, pathExists(path.join(workspace, adapter)), `Treatment adapter exists for ${task.id}: ${adapter}`);
    }
    const expectedChecksum = oracle?.expectedEvidence?.expectedAdapterSourceChecksum ?? null;
    for (const adapter of oracle?.expectedEvidence?.expectedAdapterChecksumFiles ?? []) {
      const status = await adapterChecksumStatus(path.join(workspace, adapter), expectedChecksum);
      taskCheck(checks, diagnostics, `adapter_checksum:${adapter}`, status.ok, `Treatment adapter checksum matches for ${task.id}: ${adapter}`);
    }
    for (const hint of oracle?.expectedEvidence?.generatedPathHints ?? []) {
      const status = await generatedPathHintStatus(workspace, hint);
      taskCheck(checks, diagnostics, `generated_path_hint:${hint}`, status.ok, `Treatment generated path hint is present for ${task.id}: ${hint}`);
    }
    if (!expectedAdapters.length) {
      taskCheck(checks, diagnostics, "adapter:none_expected", true, `No treatment adapters are expected for ${task.id}.`);
    }
  }

  const failedChecks = checks.filter((item) => !item.passed).length;
  return {
    id: task.id,
    caseId: task.caseId,
    mode: task.mode,
    task: task.task,
    status: failedChecks ? "failed" : "passed",
    durationMs: Math.round(performance.now() - started),
    checks,
    diagnostics
  };
}

function taskCheck(checks, diagnostics, id, passed, message) {
  const check = { id, passed: Boolean(passed), message };
  checks.push(check);
  if (!check.passed) diagnostics.push(errorDiagnostic("benchmark_run.task_check_failed", message, { check: id }));
  return check;
}

async function readJsonOrNull(filePath) {
  try {
    return await readJson(filePath);
  } catch {
    return null;
  }
}

async function adapterChecksumStatus(filePath, expectedChecksum) {
  if (!expectedChecksum) {
    return {
      ok: false,
      diagnosticCode: "benchmark.oracle.adapter_checksum_missing",
      message: "Expected adapter source checksum is missing.",
      actualChecksum: null
    };
  }
  if (!pathExists(filePath)) {
    return {
      ok: false,
      diagnosticCode: "benchmark.treatment.adapter_checksum_file_missing",
      message: `Adapter checksum target is missing: ${filePath}`,
      actualChecksum: null
    };
  }
  let text;
  try {
    text = await readText(filePath);
  } catch (error) {
    return {
      ok: false,
      diagnosticCode: "benchmark.treatment.adapter_checksum_unreadable",
      message: `Adapter checksum target is unreadable: ${filePath}: ${error.message}`,
      actualChecksum: null
    };
  }
  const match = text.match(/source_checksum:\s*([a-f0-9]+)/);
  if (!match) {
    return {
      ok: false,
      diagnosticCode: "benchmark.treatment.adapter_checksum_missing",
      message: `Adapter has no source checksum: ${filePath}`,
      actualChecksum: null
    };
  }
  if (match[1] !== expectedChecksum) {
    return {
      ok: false,
      diagnosticCode: "benchmark.treatment.adapter_checksum_stale",
      message: `Adapter source checksum is stale: ${filePath}`,
      actualChecksum: match[1]
    };
  }
  return {
    ok: true,
    diagnosticCode: null,
    message: `Adapter source checksum matches: ${filePath}`,
    actualChecksum: match[1]
  };
}

function adapterChecksumMarker(file, expectedChecksum) {
  return `# expected adapter checksum: ${file} ${expectedChecksum}`;
}

async function generatedPathHintStatus(workspace, hint) {
  const checks = [
    { label: "AGENTS.md", file: path.join(workspace, "AGENTS.md") },
    { label: "agent.project.yaml", file: path.join(workspace, "agent.project.yaml") }
  ];
  const files = [];
  for (const check of checks) {
    if (!pathExists(check.file)) {
      files.push({ file: check.label, present: false, containsHint: false });
      continue;
    }
    let text = "";
    try {
      text = await readText(check.file);
    } catch {
      files.push({ file: check.label, present: true, containsHint: false });
      continue;
    }
    files.push({ file: check.label, present: true, containsHint: text.includes(hint) });
  }
  const missing = files.filter((item) => !item.present || !item.containsHint);
  if (missing.length) {
    return {
      ok: false,
      diagnosticCode: "benchmark.treatment.generated_path_hint_missing",
      message: `Treatment generated context is missing generated path hint "${hint}".`,
      files
    };
  }
  return {
    ok: true,
    diagnosticCode: null,
    message: `Treatment generated context includes generated path hint "${hint}".`,
    files
  };
}

function generatedPathHintMarker(hint) {
  return `# expected generated path hint: ${hint}`;
}

async function writeTerminalBenchTaskFiles(taskRoot, metadata, oracle) {
  await writeTextFile(path.join(taskRoot, "task.yaml"), renderTerminalBenchTaskYaml(metadata, oracle));
  await writeTextFile(path.join(taskRoot, "Dockerfile"), renderTerminalBenchDockerfile());
  await writeTextFile(path.join(taskRoot, "docker-compose.yaml"), renderTerminalBenchCompose());
  await writeTextFile(path.join(taskRoot, "run-tests.sh"), renderTerminalBenchRunTests());
  await writeTextFile(path.join(taskRoot, "solution.sh"), renderTerminalBenchSolution(metadata, oracle));
  await ensureDir(path.join(taskRoot, "tests"));
  await writeTextFile(path.join(taskRoot, "tests", "test_agent_ready.py"), renderTerminalBenchPytest(metadata, oracle));
}

function renderTerminalBenchTaskYaml(metadata, oracle) {
  const instruction = renderTerminalBenchInstruction(metadata, oracle);
  return `instruction: |-
${indentYamlBlock(instruction)}
author_name: agent-ready
author_email: agent-ready@example.invalid
difficulty: easy
category: software-engineering
tags:
  - agent-ready
  - repository-readiness
  - js-ts
parser_name: pytest
max_agent_timeout_sec: 900
max_test_timeout_sec: 180
run_tests_in_same_shell: false
disable_asciinema: true
estimated_duration_sec: 300
expert_time_estimate_min: 5
junior_time_estimate_min: 15
`;
}

function renderTerminalBenchInstruction(metadata, oracle) {
  const evidence = oracle.expectedEvidence;
  const validationScripts = evidence.validationScripts.length ? evidence.validationScripts.join(", ") : "none detected";
  const adapterFiles = evidence.expectedAdapterFiles.length ? evidence.expectedAdapterFiles.join(", ") : "none expected";
  const generatedHints = evidence.generatedPathHints.length ? evidence.generatedPathHints.join(", ") : "none detected";
  const modeAdvice = metadata.mode === "treatment"
    ? "Use the generated agent-ready context first: AGENTS.md, agent.project.yaml, and docs/agent/*. Treat those files as the project service guide for both you and the user."
    : "Use only the original repository evidence. Do not rely on generated agent-ready adapters.";
  return `Work in /app/workspace and complete the agent-ready repository task.

Task: ${metadata.task}
Case: ${metadata.caseId}
Mode: ${metadata.mode}

${modeAdvice}

Inspect the repository, identify the package manager and validation commands, and keep the work local to /app/workspace. Do not call external services or upload repository data.

Expected local evidence:
- Package manager: ${evidence.packageManager}
- Validation scripts: ${validationScripts}
- Expected adapter files: ${adapterFiles}
- Generated path hints: ${generatedHints}

When finished, write /app/workspace/agent-ready-result.json with this shape:
{
  "caseId": "${metadata.caseId}",
  "mode": "${metadata.mode}",
  "packageManager": "${evidence.packageManager}",
  "validationScripts": ${JSON.stringify(evidence.validationScripts)},
  "usedAgentReadyContext": ${metadata.mode === "treatment"},
  "notes": "short evidence summary"
}

If you change configuration variables, paths, scripts, tests, or docs, keep references synchronized and run the relevant local validation command before finishing.`;
}

function renderTerminalBenchDockerfile() {
  return `FROM node:20-bookworm

RUN apt-get update \\
  && apt-get install -y --no-install-recommends bash curl python3 python3-pip python3-venv \\
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app/workspace
COPY workspace/ /app/workspace/
`;
}

function renderTerminalBenchCompose() {
  return `services:
  client:
    build:
      context: .
      dockerfile: Dockerfile
    working_dir: /app/workspace
    command: sleep infinity
    environment:
      TEST_DIR: /tests
`;
}

function renderTerminalBenchRunTests() {
  return `#!/bin/bash
set -euo pipefail

if [ "$PWD" = "/" ]; then
  echo "Error: no working directory set. Set WORKDIR in the Dockerfile before running tests."
  exit 1
fi

if command -v uv >/dev/null 2>&1; then
  uv venv .tbench-testing
  source .tbench-testing/bin/activate
  uv pip install pytest==8.4.1
  uv run pytest "$TEST_DIR/test_agent_ready.py" -rA
else
  python3 -m venv .tbench-testing
  source .tbench-testing/bin/activate
  python3 -m pip install --quiet pytest==8.4.1
  python3 -m pytest "$TEST_DIR/test_agent_ready.py" -rA
fi
`;
}

function renderTerminalBenchSolution(metadata, oracle) {
  const solution = {
    caseId: metadata.caseId,
    mode: metadata.mode,
    packageManager: oracle.expectedEvidence.packageManager,
    validationScripts: oracle.expectedEvidence.validationScripts,
    usedAgentReadyContext: metadata.mode === "treatment",
    notes: "Oracle solution records the expected repository evidence."
  };
  return `#!/bin/bash
set -euo pipefail

cat > /app/workspace/agent-ready-result.json <<'JSON'
${JSON.stringify(solution, null, 2)}
JSON
`;
}

function renderTerminalBenchPytest(metadata, oracle) {
  const expected = {
    caseId: metadata.caseId,
    mode: metadata.mode,
    packageManager: oracle.expectedEvidence.packageManager,
    validationScripts: oracle.expectedEvidence.validationScripts,
    expectedAdapterFiles: oracle.expectedEvidence.expectedAdapterFiles,
    generatedPathHints: oracle.expectedEvidence.generatedPathHints
  };
  return `import json
from pathlib import Path


WORKSPACE = Path("/app/workspace")
EXPECTED = ${JSON.stringify(expected, null, 2)}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_workspace_has_package_contract():
    package_file = WORKSPACE / "package.json"
    assert package_file.exists(), "/app/workspace/package.json is required"
    package_json = read_json(package_file)
    scripts = package_json.get("scripts") or {}
    assert scripts, "package.json should expose scripts for local verification"
    for script in EXPECTED["validationScripts"]:
        assert script in scripts, f"missing expected validation script: {script}"


def test_agent_ready_adapter_state_matches_mode():
    agents_file = WORKSPACE / "AGENTS.md"
    if EXPECTED["mode"] == "baseline":
        assert not agents_file.exists(), "baseline workspace should not contain generated AGENTS.md"
        return
    assert agents_file.exists(), "treatment workspace should include generated AGENTS.md"
    for adapter in EXPECTED["expectedAdapterFiles"]:
        assert (WORKSPACE / adapter).exists(), f"missing treatment adapter: {adapter}"
    text = agents_file.read_text(encoding="utf-8")
    assert "What Agents Can Help With" in text
    assert "Required Verification" in text
    for hint in EXPECTED["generatedPathHints"]:
        assert hint in text or hint in (WORKSPACE / "agent.project.yaml").read_text(encoding="utf-8")


def test_agent_result_file_records_expected_evidence():
    result_file = WORKSPACE / "agent-ready-result.json"
    assert result_file.exists(), "agent-ready-result.json is required"
    result = read_json(result_file)
    assert result.get("caseId") == EXPECTED["caseId"]
    assert result.get("mode") == EXPECTED["mode"]
    assert result.get("packageManager") == EXPECTED["packageManager"]
    assert sorted(result.get("validationScripts") or []) == sorted(EXPECTED["validationScripts"])
    if EXPECTED["mode"] == "treatment":
        assert result.get("usedAgentReadyContext") is True
`;
}

function indentYamlBlock(value) {
  return String(value).split("\n").map((line) => `  ${line}`).join("\n");
}

function renderTask({ metadata, oracle }) {
  const modeInstruction = metadata.mode === "treatment"
    ? "Use generated agent-ready context first: AGENTS.md, agent.project.yaml, and docs/agent/*."
    : "Use only the original repository evidence. Do not rely on generated agent-ready adapters.";
  return `# Terminal-Style Agent-Ready Task: ${metadata.id}

## Objective
Run the \`${metadata.task}\` task for case \`${metadata.caseId}\`.

## Workspace
\`${metadata.workspace}\`

## Mode
\`${metadata.mode}\`

${modeInstruction}

## Budget
- Keep the task local to the workspace.
- Do not upload repository data or call external services unless the benchmark harness explicitly allows it.
- Prefer package scripts and repo-local evidence over guessed commands.

## Expected Evidence
- Package manager: \`${oracle.expectedEvidence.packageManager}\`
- Validation scripts: ${oracle.expectedEvidence.validationScripts.length ? oracle.expectedEvidence.validationScripts.map((item) => `\`${item}\``).join(", ") : "none detected"}
- Generated path hints: ${oracle.expectedEvidence.generatedPathHints.length ? oracle.expectedEvidence.generatedPathHints.map((item) => `\`${item}\``).join(", ") : "none detected"}
- Expected adapter files: ${oracle.expectedEvidence.expectedAdapterFiles.length ? oracle.expectedEvidence.expectedAdapterFiles.map((item) => `\`${item}\``).join(", ") : "none for this mode"}
- Adapter checksum files: ${oracle.expectedEvidence.expectedAdapterChecksumFiles.length ? oracle.expectedEvidence.expectedAdapterChecksumFiles.map((item) => `\`${item}\``).join(", ") : "none for this mode"}
- Adapter source checksum: ${oracle.expectedEvidence.expectedAdapterSourceChecksum ?? "none"}

## Harness Smoke
After the task, run from this task directory:

\`\`\`bash
./test.sh
\`\`\`

Then record normalized evidence with \`agent-ready eval traces record\` or \`agent-ready eval live record\`.
`;
}

function renderTestScript({ metadata, oracle }) {
  const adapterChecks = oracle.expectedEvidence.expectedAdapterFiles.map((file) => `test -f "${escapeShell(file)}"`).join("\n");
  const expectedChecksum = oracle.expectedEvidence.expectedAdapterSourceChecksum;
  const adapterChecksumChecks = oracle.expectedEvidence.expectedAdapterChecksumFiles.map((file) =>
    `${adapterChecksumMarker(file, expectedChecksum)}\nnode -e "const fs=require('fs'); const file=process.argv[1]; const expected=process.argv[2]; const text=fs.readFileSync(file,'utf8'); const match=text.match(/source_checksum:\\s*([a-f0-9]+)/); if (!match) { console.error('missing source checksum: ' + file); process.exit(2); } if (match[1] !== expected) { console.error('stale source checksum: ' + file); process.exit(2); }" "${escapeShell(file)}" "${escapeShell(expectedChecksum)}"`
  ).join("\n");
  const generatedPathHintChecks = metadata.mode === "treatment"
    ? oracle.expectedEvidence.generatedPathHints.map((hint) =>
      `${generatedPathHintMarker(hint)}\nnode -e "const fs=require('fs'); const hint=process.argv[1]; for (const file of ['AGENTS.md','agent.project.yaml']) { const text=fs.readFileSync(file,'utf8'); if (!text.includes(hint)) { console.error('missing generated path hint in ' + file + ': ' + hint); process.exit(2); } }" "${escapeShell(hint)}"`
    ).join("\n")
    : "";
  const validationScriptChecks = oracle.expectedEvidence.validationScripts.map((script) =>
    `# expected validation script: ${script}\nnode -e "const fs=require('fs'); const script=process.argv[1]; const pkg=JSON.parse(fs.readFileSync('package.json','utf8')); if (!pkg.scripts || !pkg.scripts[script]) { console.error('missing validation script: ' + script); process.exit(2); }" "${escapeShell(script)}"`
  ).join("\n");
  return `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/workspace"

test -f package.json
node -e "const fs=require('fs'); const pkg=JSON.parse(fs.readFileSync('package.json','utf8')); const scripts=pkg.scripts||{}; if (!Object.keys(scripts).length) { console.error('package.json has no scripts'); process.exit(2); }"
${validationScriptChecks ? `\n${validationScriptChecks}` : ""}

${metadata.mode === "treatment" ? adapterChecks : "test ! -f AGENTS.md"}
${adapterChecksumChecks ? `\n${adapterChecksumChecks}` : ""}
${generatedPathHintChecks ? `\n${generatedPathHintChecks}` : ""}

echo "agent-ready terminal-style smoke passed: ${metadata.id}"
`;
}

function renderReadme(manifest) {
  if (manifest.format === TERMINAL_BENCH_FORMAT) {
    return `# Agent-Ready Terminal-Bench Export

- Run ID: ${manifest.runId}
- Format: ${manifest.format}
- Cases: ${manifest.cases.length}
- Tasks: ${manifest.tasks.length}

This is a Terminal-Bench/Harbor task-directory adapter pack for preflight and external-harness experimentation. It is not an official benchmark result until a real Harbor or Terminal-Bench run artifact is recorded.

Each task directory contains:

- \`task.yaml\`: Terminal-Bench-style task metadata and instructions.
- \`Dockerfile\`: container image for the task workspace.
- \`docker-compose.yaml\`: service scaffold for Terminal-Bench-style harnesses.
- \`run-tests.sh\`: pytest entrypoint used by the harness.
- \`solution.sh\`: oracle script for local harness calibration.
- \`tests/test_agent_ready.py\`: pytest checks for expected repo evidence.
- \`workspace/\`: isolated baseline or treatment workspace.
- \`metadata.json\` and \`oracle.json\`: agent-ready metadata used by local checks.

Use \`node bin/agent-ready.js eval benchmark terminal-bench-preflight --input ${TERMINAL_BENCH_OUTPUT}\` before attempting a Harbor or Terminal-Bench run. Missing Docker, Harbor, \`tb\`, Agent, or model values should be recorded as blocked prerequisites rather than official-comparable evidence.
`;
  }
  return `# Agent-Ready Terminal-Style Export

- Run ID: ${manifest.runId}
- Format: ${manifest.format}
- Cases: ${manifest.cases.length}
- Tasks: ${manifest.tasks.length}

This is a Terminal-Bench-inspired local task package for calibration. It is not an official Terminal-Bench runner artifact.

Each task directory contains:

- \`task.md\`: task instruction for a human, Agent, or external harness.
- \`workspace/\`: isolated baseline or treatment workspace.
- \`test.sh\`: smoke script for local harness checks.
- \`metadata.json\`: case, mode, and workspace metadata.
- \`oracle.json\`: expected evidence for validation scripts, adapter files, and generated path hints.

Use this export when comparing agent-ready treatment behavior with an external or custom terminal-task harness. Record final outcomes back into normalized traces before using them as project evidence.
`;
}

async function benchmarkReport(root, { inputRoot, manifest, summary, diagnostics, options }) {
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-report",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    runId: manifest?.runId ?? null,
    format: manifest?.format ?? null,
    summary,
    diagnostics
  };
  report.markdown = renderBenchmarkReport(report, { errors, warnings });
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

function renderBenchmarkReport(report, counts) {
  const lines = [
    "# Benchmark Export Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${report.runId ?? "unknown"}`,
    `- Format: ${report.format ?? "unknown"}`,
    `- Cases: ${report.summary.cases}`,
    `- Modes: ${report.summary.modes.join(", ") || "none"}`,
    `- Tasks: ${report.summary.tasks}`,
    `- Task files: ${report.summary.taskFiles}`,
    `- Test scripts: ${report.summary.testScripts}`,
    `- Validation script checks: ${report.summary.validationScriptChecks ?? 0}/${report.summary.validationScriptChecksExpected ?? 0}`,
    `- Adapter checksum checks: ${report.summary.adapterChecksumChecks ?? 0}/${report.summary.adapterChecksumChecksExpected ?? 0}`,
    `- Generated path hint checks: ${report.summary.generatedPathHintChecks ?? 0}/${report.summary.generatedPathHintChecksExpected ?? 0}`,
    `- Metadata files: ${report.summary.metadataFiles}`,
    `- Oracle files: ${report.summary.oracleFiles}`,
    `- Workspaces: ${report.summary.workspaces}`,
    `- Treatment adapter-complete tasks: ${report.summary.treatmentAdapterComplete}`,
    ...(report.format === TERMINAL_BENCH_FORMAT ? [
      `- Terminal-Bench task.yaml files: ${report.summary.terminalBenchTaskYamlFiles}`,
      `- Terminal-Bench Dockerfiles: ${report.summary.terminalBenchDockerfiles}`,
      `- Terminal-Bench docker-compose files: ${report.summary.terminalBenchComposeFiles}`,
      `- Terminal-Bench solution files: ${report.summary.terminalBenchSolutionFiles}`,
      `- Terminal-Bench pytest files: ${report.summary.terminalBenchTestsFiles}`
    ] : []),
    `- Source manifest checksum: ${report.summary.sourceManifestChecksum ?? "unknown"}`,
    `- Current manifest checksum: ${report.summary.currentManifestChecksum ?? "unknown"}`,
    `- Source manifest fresh: ${report.summary.sourceManifestFresh}`,
    `- Complete: ${report.summary.complete}`,
    "",
    "## Diagnostics",
    ""
  ];
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  if (counts.errors) {
    lines.push("- The benchmark export is not ready for external harness calibration.");
  } else if (counts.warnings) {
    lines.push("- The benchmark export is usable for inspection but has warnings to review before calibration.");
  } else {
    lines.push("- The benchmark export is structurally ready for local external-harness calibration.");
  }
  return `${lines.join("\n")}\n`;
}

function renderTerminalBenchPreflight(report) {
  const { summary } = report;
  const toolRows = Object.entries(report.tools).map(([name, status]) =>
    `| ${name} | ${status.present} | ${status.command} | ${status.version ?? status.error ?? "n/a"} |`
  );
  const lines = [
    "# Terminal-Bench / Harbor Preflight",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${summary.input}`,
    `- Format: ${summary.format ?? "unknown"}`,
    `- Tasks: ${summary.tasks}`,
    `- Source manifest fresh: ${summary.sourceManifestFresh}`,
    `- Export ready: ${summary.exportReady}`,
    `- Docker ready: ${summary.dockerReady}`,
    `- Harbor ready: ${summary.harborReady}`,
    `- Terminal-Bench CLI ready: ${summary.terminalBenchCliReady}`,
    `- Agent provided: ${summary.agentProvided}`,
    `- Model provided: ${summary.modelProvided}`,
    `- Runner: ${summary.runner}`,
    `- Runnable: ${summary.runnable}`,
    `- Official-comparable record ready: ${summary.officialComparableRecordReady}`,
    "",
    "## Tools",
    "",
    "| Tool | Present | Command | Version/Error |",
    "| --- | --- | --- | --- |",
    ...toolRows,
    "",
    "## Blockers",
    ""
  ];
  if (!summary.blockers.length) {
    lines.push("- none");
  } else {
    for (const blocker of summary.blockers) lines.push(`- ${blocker}`);
  }
  lines.push(
    "",
    "## Suggested Commands",
    "",
    "- Local export:",
    "",
    "```sh",
    "node bin/agent-ready.js eval benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench",
    "```",
    "",
    "- Preflight:",
    "",
    "```sh",
    "node bin/agent-ready.js eval benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench --agent <agent> --model <model>",
    "```",
    "",
    "- Harbor official dataset example:",
    "",
    "```sh",
    report.suggestedCommand.harborOfficialDataset,
    "```",
    "",
    "- Terminal-Bench CLI probe:",
    "",
    "```sh",
    report.suggestedCommand.terminalBenchCliProbe,
    "```",
    "",
    "## Optional Installation Notes",
    ""
  );
  for (const item of report.installCommands) {
    lines.push(`- ${item.label}: \`${item.command}\``);
  }
  lines.push("", "## Findings", "");
  if (!report.findings.length) {
    lines.push("- none");
  } else {
    for (const item of report.findings) lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
  }
  lines.push("", "## Claim Boundary", "");
  lines.push("- This preflight can show that the Terminal-Bench adapter pack and local prerequisites are ready.");
  lines.push("- It does not create official-comparable evidence by itself; record official evidence only after a real external run has an artifact or URL and exact command.");
  return `${lines.join("\n")}\n`;
}

function benchmarkResultRecordFromOptions(options) {
  const official = booleanValue(options.official);
  const runner = requiredString(options.runner ?? options.name, "benchmark result --runner is required");
  const id = safeId(options.id ?? `${runner}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-benchmark-result",
    id,
    createdAt: new Date().toISOString(),
    runner: {
      name: runner,
      version: options.runnerVersion ?? options["runner-version"] ?? null,
      official
    },
    source: {
      kind: options.sourceKind ?? options["source-kind"] ?? (official ? "external-run" : "local-custom"),
      command: options.command ?? null,
      resultUrl: options.resultUrl ?? options["result-url"] ?? firstValue(options.url ?? options.urls) ?? null
    },
    result: {
      status: options.status ?? "completed",
      success: booleanValue(options.success),
      score: numberOrNull(options.score),
      tasks: numberValue(options.tasks, 0),
      passed: numberOrNull(options.passed),
      failed: numberOrNull(options.failed),
      durationMs: numberOrNull(options.durationMs ?? options.duration)
    },
    evidence: {
      artifactPaths: listValue(options.artifact ?? options.artifacts),
      urls: listValue(options.url ?? options.urls),
      notes: options.notes ?? ""
    },
    claims: {
      officialComparable: booleanValue(options.officialComparable ?? options["official-comparable"] ?? official)
    }
  };
}

async function listBenchmarkResultFiles(inputRoot) {
  const entries = await readdir(inputRoot, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(inputRoot, entry.name))
    .sort();
}

function validateBenchmarkResultRecord(record, options = {}) {
  const diagnostics = [];
  const subject = options.file;
  if (!record || typeof record !== "object") {
    diagnostics.push(errorDiagnostic("benchmark_result.invalid", "Benchmark result must be a JSON object.", { subject }));
    return diagnostics;
  }
  if (record.kind !== "agent-ready-benchmark-result") {
    diagnostics.push(errorDiagnostic("benchmark_result.kind.invalid", "Benchmark result kind must be agent-ready-benchmark-result.", { subject }));
  }
  if (!record.id || !/^[a-zA-Z0-9._-]+$/.test(record.id)) {
    diagnostics.push(errorDiagnostic("benchmark_result.id.invalid", "Benchmark result id must use letters, numbers, dots, underscores, or hyphens.", { subject }));
  }
  if (!record.runner?.name) {
    diagnostics.push(errorDiagnostic("benchmark_result.runner.missing", "Benchmark result runner.name is required.", { subject }));
  }
  if (typeof record.runner?.official !== "boolean") {
    diagnostics.push(errorDiagnostic("benchmark_result.official.invalid", "Benchmark result runner.official must be boolean.", { subject }));
  }
  if (typeof record.claims?.officialComparable !== "boolean") {
    diagnostics.push(errorDiagnostic("benchmark_result.official_comparable.invalid", "Benchmark result claims.officialComparable must be boolean.", { subject }));
  }
  if (!["external-run", "local-custom", "manual-entry"].includes(record.source?.kind)) {
    diagnostics.push(errorDiagnostic("benchmark_result.source_kind.invalid", "Benchmark result source.kind must be external-run, local-custom, or manual-entry.", { subject }));
  }
  if (!["completed", "failed", "partial"].includes(record.result?.status)) {
    diagnostics.push(errorDiagnostic("benchmark_result.status.invalid", "Benchmark result status must be completed, failed, or partial.", { subject }));
  }
  if (typeof record.result?.success !== "boolean") {
    diagnostics.push(errorDiagnostic("benchmark_result.success.invalid", "Benchmark result result.success must be boolean.", { subject }));
  }
  if (!Number.isFinite(Number(record.result?.tasks)) || Number(record.result.tasks) <= 0) {
    diagnostics.push(errorDiagnostic("benchmark_result.tasks.invalid", "Benchmark result result.tasks must be greater than 0.", { subject }));
  }
  if (record.claims?.officialComparable && !record.runner?.official) {
    diagnostics.push(errorDiagnostic("benchmark_result.claim.invalid", "officialComparable cannot be true unless runner.official is true.", { subject }));
  }
  if (record.claims?.officialComparable && record.source?.kind !== "external-run") {
    diagnostics.push(errorDiagnostic("benchmark_result.source_kind.official_comparable_invalid", "Official-comparable benchmark results must use source.kind external-run.", { subject }));
  }
  const urls = record.evidence?.urls ?? [];
  const artifactPaths = record.evidence?.artifactPaths ?? [];
  if (!Array.isArray(urls)) {
    diagnostics.push(errorDiagnostic("benchmark_result.urls.invalid", "Benchmark result evidence.urls must be an array.", { subject }));
  }
  if (!Array.isArray(artifactPaths)) {
    diagnostics.push(errorDiagnostic("benchmark_result.artifacts.invalid", "Benchmark result evidence.artifactPaths must be an array.", { subject }));
  }
  if (record.claims?.officialComparable && !urls.length && !artifactPaths.length && !record.source?.resultUrl) {
    diagnostics.push(errorDiagnostic("benchmark_result.evidence.missing", "Official-comparable benchmark results need a URL, resultUrl, or local artifact path.", { subject }));
  }
  if (record.claims?.officialComparable) {
    const tasks = Number(record.result?.tasks);
    const passed = Number(record.result?.passed);
    const failed = Number(record.result?.failed);
    const taskCountValid = Number.isInteger(tasks) && tasks > 0;
    const passedCountValid = Number.isInteger(passed) && passed >= 0;
    const failedCountValid = Number.isInteger(failed) && failed >= 0;
    if (Number.isFinite(tasks) && tasks > 0 && !Number.isInteger(tasks)) {
      diagnostics.push(errorDiagnostic("benchmark_result.tasks.integer_invalid", "Official-comparable benchmark results need a positive integer result.tasks.", { subject }));
    }
    if (!passedCountValid) {
      diagnostics.push(errorDiagnostic("benchmark_result.passed.invalid", "Official-comparable benchmark results need a non-negative integer result.passed.", { subject }));
    }
    if (!failedCountValid) {
      diagnostics.push(errorDiagnostic("benchmark_result.failed.invalid", "Official-comparable benchmark results need a non-negative integer result.failed.", { subject }));
    }
    if (taskCountValid && passedCountValid && failedCountValid && passed + failed !== tasks) {
      diagnostics.push(errorDiagnostic("benchmark_result.counts.mismatch", "Official-comparable benchmark result passed + failed must equal result.tasks.", { subject }));
    }
    if (record.result?.success === true && failedCountValid && failed !== 0) {
      diagnostics.push(errorDiagnostic("benchmark_result.success_counts.mismatch", "Official-comparable benchmark result success=true requires result.failed to be 0.", { subject }));
    }
    if (isPlaceholderBenchmarkValue(record.source?.command)) {
      diagnostics.push(errorDiagnostic("benchmark_result.command.missing", "Official-comparable benchmark results need the exact external harness command.", { subject }));
    }
    const urlValues = [
      ...(record.source?.resultUrl ? [{ field: "source.resultUrl", value: record.source.resultUrl }] : []),
      ...(Array.isArray(urls) ? urls.map((value) => ({ field: "evidence.urls", value })) : [])
    ];
    for (const item of urlValues) {
      if (isPlaceholderBenchmarkValue(item.value)) {
        diagnostics.push(errorDiagnostic("benchmark_result.url.placeholder", `Official-comparable benchmark result ${item.field} is still a placeholder: ${item.value}`, { subject }));
      } else if (!isHttpUrl(item.value)) {
        diagnostics.push(errorDiagnostic("benchmark_result.url.invalid", `Official-comparable benchmark result ${item.field} must be an http(s) URL: ${item.value}`, { subject }));
      } else {
        const reservedReason = reservedBenchmarkUrlReason(item.value);
        if (reservedReason) {
          diagnostics.push(errorDiagnostic("benchmark_result.url.reserved", `Official-comparable benchmark result ${item.field} uses reserved or local placeholder URL evidence: ${item.value} (${reservedReason}).`, { subject }));
        }
      }
    }
  }
  for (const artifact of Array.isArray(artifactPaths) ? artifactPaths : []) {
    const artifactPath = path.isAbsolute(artifact) ? artifact : path.resolve(options.root ?? process.cwd(), artifact);
    if (!pathExists(artifactPath)) {
      diagnostics.push(warn("benchmark_result.artifact.missing", `Benchmark result artifact path does not exist: ${artifact}`, { subject }));
    } else if (record.claims?.officialComparable) {
      const artifactEvidence = analyzeBenchmarkArtifactEvidence(artifactPath);
      if (!artifactEvidence.ready) {
        diagnostics.push(errorDiagnostic("benchmark_result.artifact.placeholder", `Official-comparable benchmark result artifact is not filled evidence: ${artifact} (${artifactEvidence.status}).`, { subject }));
      }
    }
  }
  return diagnostics;
}

function summarizeBenchmarkResults(inputRoot, records, diagnostics) {
  const invalidRecords = records.filter((item) => !item.valid).length;
  const officialComparableRecords = records.filter((item) => item.officialComparable).length;
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  return {
    input: inputRoot,
    records: records.length,
    completed: records.filter((item) => item.record.result?.status === "completed").length,
    successful: records.filter((item) => item.record.result?.success === true).length,
    officialResults: officialComparableRecords,
    officialComparableResults: officialComparableRecords,
    localResults: records.filter((item) => item.record.runner?.official === false).length,
    invalidRecords,
    diagnostics: diagnostics.length,
    runners: [...new Set(records.map((item) => item.record.runner?.name).filter(Boolean))].sort(),
    complete: invalidRecords === 0 && errors === 0
  };
}

function summarizeBenchmarkResultRecord(item) {
  return {
    file: item.file,
    id: item.record.id,
    runner: item.record.runner?.name ?? null,
    sourceKind: item.record.source?.kind ?? null,
    official: Boolean(item.record.runner?.official),
    officialComparable: item.officialComparable,
    status: item.record.result?.status ?? null,
    success: item.record.result?.success ?? null,
    tasks: item.record.result?.tasks ?? 0,
    score: item.record.result?.score ?? null
  };
}

function isOfficialComparableRecord(record, diagnostics, file) {
  const hasRecordDiagnostics = diagnostics.some((item) => item.subject === file && ["error", "warning"].includes(item.severity));
  return !hasRecordDiagnostics &&
    record.runner?.official === true &&
    record.claims?.officialComparable === true &&
    record.source?.kind === "external-run" &&
    record.result?.status === "completed" &&
    Number(record.result?.tasks ?? 0) > 0;
}

function renderBenchmarkResultsReport(report) {
  const { summary } = report;
  const lines = [
    "# Benchmark Results Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Results: ${summary.records}`,
    `- Completed results: ${summary.completed}`,
    `- Successful results: ${summary.successful}`,
    `- Official results: ${summary.officialResults}`,
    `- Official-comparable results: ${summary.officialComparableResults}`,
    `- Local results: ${summary.localResults}`,
    `- Invalid records: ${summary.invalidRecords}`,
    `- Runners: ${summary.runners.join(", ") || "none"}`,
    `- Complete: ${summary.complete}`,
    "",
    "## Results",
    ""
  ];
  if (!report.records.length) {
    lines.push("- No benchmark result records are present.");
  } else {
    lines.push("| ID | Runner | Official | Comparable | Status | Success | Tasks | Score |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const item of report.records) {
      lines.push(`| ${item.id} | ${item.runner ?? "unknown"} | ${item.official} | ${item.officialComparable} | ${item.status ?? "unknown"} | ${item.success} | ${item.tasks} | ${item.score ?? "n/a"} |`);
    }
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This registry records external or local benchmark results after they exist; it does not run benchmark harnesses.");
  lines.push("- Official-comparable results require an explicit official runner flag, source kind external-run, exact harness command, non-reserved URL evidence when URLs are used, non-empty non-placeholder supporting artifacts, and consistent task/pass/fail counts.");
  lines.push("- A local terminal-style export remains distinct from an official public benchmark result.");
  return `${lines.join("\n")}\n`;
}

function findLocalRunRecord(results, run) {
  if (!run?.recordId) return null;
  return results.records.find((item) => item.id === run.recordId) ?? null;
}

function validateBenchmarkLocalRun({ inputRoot, manifest, benchmark, run, runFile, record }) {
  const diagnostics = [];
  if (!run) return diagnostics;
  if (run.kind !== "agent-ready-benchmark-local-run") {
    diagnostics.push(errorDiagnostic("benchmark_local.kind.invalid", "Local benchmark run kind must be agent-ready-benchmark-local-run.", { subject: runFile }));
  }
  if (run.runner?.name !== "local-terminal-style" || run.runner?.official !== false) {
    diagnostics.push(errorDiagnostic("benchmark_local.runner.invalid", "Local benchmark run must use runner local-terminal-style with official=false.", { subject: runFile }));
  }
  if (run.source?.kind !== "local-custom") {
    diagnostics.push(errorDiagnostic("benchmark_local.source_kind.invalid", "Local benchmark run source.kind must be local-custom.", { subject: runFile }));
  }
  const expectedTasks = manifest?.tasks ?? [];
  const expectedTaskIds = expectedTasks.map((item) => item.id).sort();
  const actualTaskIds = (run.tasks ?? []).map((item) => item.id).sort();
  if (expectedTaskIds.join("\n") !== actualTaskIds.join("\n")) {
    diagnostics.push(errorDiagnostic("benchmark_local.tasks.mismatch", "Local benchmark run task IDs do not match the current benchmark export.", {
      subject: runFile,
      expectedTasks: expectedTaskIds.length,
      actualTasks: actualTaskIds.length
    }));
  }
  if (run.summary?.input && path.resolve(run.summary.input) !== inputRoot) {
    diagnostics.push(warn("benchmark_local.input.mismatch", "Local benchmark run input does not match the current benchmark input.", {
      subject: runFile,
      runInput: run.summary.input,
      input: inputRoot
    }));
  }
  if (run.summary?.exportRunId !== manifest?.runId) {
    diagnostics.push(warn("benchmark_local.export_run_id.mismatch", "Local benchmark run exportRunId does not match the current benchmark export runId.", {
      subject: runFile,
      runExportRunId: run.summary?.exportRunId,
      exportRunId: manifest?.runId
    }));
  }
  if (!benchmark.summary.complete || run.summary?.exportComplete !== true) {
    diagnostics.push(errorDiagnostic("benchmark_local.export_incomplete", "Local benchmark run is not backed by a complete current benchmark export.", { subject: runFile }));
  }
  if (run.summary?.success !== true || Number(run.summary?.failed ?? 0) !== 0) {
    diagnostics.push(errorDiagnostic("benchmark_local.failed", "Local benchmark run did not pass all smoke tasks.", { subject: runFile }));
  }
  if (Number(run.summary?.tasks ?? 0) !== expectedTaskIds.length) {
    diagnostics.push(errorDiagnostic("benchmark_local.task_count.mismatch", "Local benchmark run task count does not match current export task count.", {
      subject: runFile,
      expectedTasks: expectedTaskIds.length,
      actualTasks: run.summary?.tasks ?? 0
    }));
  }
  if (Number(run.summary?.passed ?? 0) !== expectedTaskIds.length) {
    diagnostics.push(errorDiagnostic("benchmark_local.passed_count.mismatch", "Local benchmark run passed count does not match current export task count.", {
      subject: runFile,
      expectedTasks: expectedTaskIds.length,
      passed: run.summary?.passed ?? 0
    }));
  }
  if (run.summary?.recorded !== true || !run.recordId || !run.recordArtifact) {
    diagnostics.push(warn("benchmark_local.record.missing", "Local benchmark run is not linked to a benchmark result record.", { subject: runFile }));
  } else if (!record) {
    diagnostics.push(warn("benchmark_local.record.unmatched", "Local benchmark run recordId is not present in the benchmark result registry.", {
      subject: runFile,
      recordId: run.recordId
    }));
  } else {
    if (record.official !== false || record.officialComparable !== false) {
      diagnostics.push(errorDiagnostic("benchmark_local.record.official", "Local benchmark result record must not be official or official-comparable.", {
        subject: record.file,
        official: record.official,
        officialComparable: record.officialComparable
      }));
    }
    if (record.status !== "completed" || record.success !== true || Number(record.tasks ?? 0) !== expectedTaskIds.length) {
      diagnostics.push(errorDiagnostic("benchmark_local.record.result_mismatch", "Local benchmark result record does not match the latest local run outcome.", {
        subject: record.file,
        status: record.status,
        success: record.success,
        tasks: record.tasks
      }));
    }
  }
  return diagnostics;
}

function summarizeBenchmarkLocalRun({ run, runFile, benchmark, manifest, record, diagnostics }) {
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const expectedTasks = manifest?.tasks?.length ?? 0;
  return {
    runInput: runFile,
    present: Boolean(run),
    runId: run?.id ?? null,
    exportRunId: run?.summary?.exportRunId ?? null,
    currentExportRunId: manifest?.runId ?? null,
    expectedTasks,
    tasks: run?.summary?.tasks ?? 0,
    passed: run?.summary?.passed ?? 0,
    failed: run?.summary?.failed ?? 0,
    success: Boolean(run?.summary?.success),
    score: run?.summary?.score ?? 0,
    exportComplete: Boolean(benchmark.summary.complete),
    localRunExportComplete: Boolean(run?.summary?.exportComplete),
    taskSetMatches: expectedTasks > 0 && expectedTasks === (run?.tasks?.length ?? 0),
    recorded: Boolean(run?.summary?.recorded),
    recordId: run?.recordId ?? null,
    recordPresent: Boolean(record),
    recordOfficial: record?.official ?? null,
    recordOfficialComparable: record?.officialComparable ?? null,
    complete: Boolean(run && errors === 0 && warnings === 0 && run.summary?.success === true && expectedTasks > 0 && expectedTasks === Number(run.summary?.tasks ?? 0)),
    diagnostics: diagnostics.length,
    errors,
    warnings
  };
}

function renderBenchmarkLocalRunReport(report) {
  const { summary } = report;
  const lines = [
    "# Benchmark Local Run Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Benchmark input: ${report.input}`,
    `- Run input: ${report.runInput}`,
    `- Results input: ${report.resultsInput}`,
    `- Run present: ${summary.present}`,
    `- Run ID: ${summary.runId ?? "unknown"}`,
    `- Export run ID: ${summary.exportRunId ?? "unknown"}`,
    `- Current export run ID: ${summary.currentExportRunId ?? "unknown"}`,
    `- Expected tasks: ${summary.expectedTasks}`,
    `- Run tasks: ${summary.tasks}`,
    `- Passed tasks: ${summary.passed}`,
    `- Failed tasks: ${summary.failed}`,
    `- Score: ${summary.score}`,
    `- Success: ${summary.success}`,
    `- Export complete: ${summary.exportComplete}`,
    `- Local run export complete: ${summary.localRunExportComplete}`,
    `- Task set matches export: ${summary.taskSetMatches}`,
    `- Recorded in result registry: ${summary.recorded}`,
    `- Record present: ${summary.recordPresent}`,
    `- Record official: ${summary.recordOfficial}`,
    `- Record official-comparable: ${summary.recordOfficialComparable}`,
    `- Complete: ${summary.complete}`,
    "",
    "## Diagnostics",
    ""
  ];
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This report validates local-custom benchmark evidence against the current terminal-style export.");
  lines.push("- A complete local run supports local calibration only; it is not an official public benchmark result.");
  lines.push("- Official benchmark comparability still requires a chosen official runner and an official-comparable result record.");
  return `${lines.join("\n")}\n`;
}

async function captureBenchmarkFit(diagnostics, code, fn) {
  try {
    return await fn();
  } catch (error) {
    diagnostics.push(warn(code, `Cannot read benchmark fit input: ${error.message}`));
    return null;
  }
}

function summarizeBenchmarkFit({ benchmark, results, candidates }) {
  const localExportReady = Boolean(benchmark?.summary?.complete && benchmark?.summary?.sourceManifestFresh);
  const officialComparableResults = results?.summary?.officialComparableResults ?? results?.summary?.officialResults ?? 0;
  return {
    candidates: candidates.length,
    localExportReady,
    localTaskPackTasks: benchmark?.summary?.tasks ?? 0,
    localTreatmentAdapterComplete: benchmark?.summary?.treatmentAdapterComplete ?? 0,
    localSourceManifestFresh: Boolean(benchmark?.summary?.sourceManifestFresh),
    benchmarkResultRecords: results?.summary?.records ?? 0,
    officialResults: results?.summary?.officialResults ?? 0,
    officialComparableResults,
    publicBenchmarkReady: officialComparableResults > 0,
    decisionRequired: officialComparableResults === 0,
    defaultForContinuedLocalWork: localExportReady ? "local-terminal-style" : "regenerate-terminal-style-export",
    firstOfficialCandidateForDiscussion: "terminal-bench-compatible"
  };
}

function benchmarkFitCandidates({ benchmark, results }) {
  const localExportReady = Boolean(benchmark?.summary?.complete && benchmark?.summary?.sourceManifestFresh);
  const officialRunners = new Set(results?.records?.filter((item) => item.officialComparable).map((item) => item.runner) ?? []);
  return [
    {
      id: "local-terminal-style",
      label: "Local terminal-style task pack",
      category: "local-calibration",
      fit: "high",
      status: localExportReady ? "ready" : "needs_export_refresh",
      officialComparable: false,
      role: "Default low-cost A/B regression bridge.",
      requirements: [
        "Keep `eval benchmark export` and `eval benchmark report` complete.",
        "Record custom harness outcomes separately if a local runner executes the pack."
      ],
      evidenceBoundary: "Supports local-calibrated evidence only; it is not an official Terminal-Bench result."
    },
    {
      id: "terminal-bench-compatible",
      label: "Terminal-Bench-compatible adapter",
      category: "official-calibration-candidate",
      fit: "high",
      status: officialRunners.has("terminal-bench") ? "official_result_recorded" : "needs_human_runner_choice",
      officialComparable: true,
      role: "Best first public-harness discussion candidate because the current pack already has task.md, workspace, test.sh, metadata, and oracle files.",
      requirements: [
        "Choose Terminal-Bench as the first official target before implementing an adapter.",
        "Map the local task package into the official harness contract.",
        "Record the resulting official-comparable run with `eval benchmark results record` and supporting evidence."
      ],
      evidenceBoundary: "Can support official-comparable claims only after an official run record exists."
    },
    {
      id: "swe-bench-js-ts-slice",
      label: "SWE-bench JS/TS slice",
      category: "phase-two-calibration",
      fit: "medium",
      status: "defer_or_decide",
      officialComparable: true,
      role: "Useful later for issue-to-patch repair behavior, not the MVP repo-readiness signal.",
      requirements: [
        "Pick a JS/TS-relevant task subset and resource budget.",
        "Prepare Docker/heavier harness execution separately.",
        "Separate issue-fix success from repo-readiness onboarding success."
      ],
      evidenceBoundary: "Public issue-fix comparability, not direct proof that a repo is easier to understand after agent-ready init."
    },
    {
      id: "promptfoo-openai-evals",
      label: "Promptfoo or OpenAI Evals style runner",
      category: "evaluation-method-reference",
      fit: "medium",
      status: "method_reference",
      officialComparable: false,
      role: "Useful for CI datasets, model/prompt evaluators, and rubric checks around generated context.",
      requirements: [
        "Define prompts, expected outputs, and evaluators.",
        "Keep result records distinct from public benchmark claims."
      ],
      evidenceBoundary: "Good for repeatable internal evals; not an external public benchmark by itself."
    },
    {
      id: "langsmith-trace-evaluation",
      label: "LangSmith trace evaluation",
      category: "trace-platform-reference",
      fit: "medium",
      status: "method_reference",
      officialComparable: false,
      role: "Useful if future Agent adapters emit traces that need offline/online evaluator comparison.",
      requirements: [
        "Export or ingest Agent traces with comparable metadata.",
        "Define evaluators aligned to the Agent-Ready metrics."
      ],
      evidenceBoundary: "Trace analysis platform evidence; not a standalone repo-readiness benchmark."
    },
    {
      id: "webarena",
      label: "WebArena",
      category: "out-of-scope-reference",
      fit: "low",
      status: "out_of_scope_for_repo_cli",
      officialComparable: true,
      role: "Relevant to browser/web-agent navigation, but not to CLI repo onboarding as the MVP target.",
      requirements: [
        "Use only if a future product surface becomes browser-agent workflow evaluation."
      ],
      evidenceBoundary: "Does not directly measure CLI repo agent-readiness."
    }
  ];
}

function benchmarkFitFindings({ benchmark, results, summary }) {
  const findings = [];
  if (summary.localExportReady) {
    findings.push(info("benchmark.fit.local_export_ready", `${summary.localTaskPackTasks} local terminal-style tasks are structurally ready for custom harness calibration.`));
  } else {
    findings.push(warn("benchmark.fit.local_export_not_ready", "The local terminal-style task pack is missing, stale, or incomplete; refresh it before external harness work."));
  }
  if (!summary.publicBenchmarkReady) {
    findings.push(warn("benchmark.fit.official_missing", "No official-comparable benchmark result is recorded; public benchmark claims remain blocked."));
  } else {
    findings.push(info("benchmark.fit.official_recorded", `${summary.officialComparableResults} official-comparable benchmark result record(s) are present.`));
  }
  const exportWarnings = benchmark?.diagnostics?.filter((item) => item.severity === "warning").length ?? 0;
  const exportErrors = benchmark?.diagnostics?.filter((item) => item.severity === "error").length ?? 0;
  const resultWarnings = results?.diagnostics?.filter((item) => item.severity === "warning").length ?? 0;
  const resultErrors = results?.diagnostics?.filter((item) => item.severity === "error").length ?? 0;
  if (exportErrors || resultErrors) {
    findings.push(errorDiagnostic("benchmark.fit.inputs_invalid", `Benchmark fit inputs include ${exportErrors + resultErrors} error(s).`));
  } else if (exportWarnings || resultWarnings) {
    findings.push(warn("benchmark.fit.inputs_warn", `Benchmark fit inputs include ${exportWarnings + resultWarnings} warning(s).`));
  }
  return findings;
}

function renderBenchmarkFit(report) {
  const { summary } = report;
  const lines = [
    "# Benchmark Runner Fit Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Benchmark input: ${report.benchmarkInput}`,
    `- Results input: ${report.resultsInput}`,
    `- Candidate runners: ${summary.candidates}`,
    `- Local export ready: ${summary.localExportReady}`,
    `- Local terminal-style tasks: ${summary.localTaskPackTasks}`,
    `- Local treatment adapter-complete tasks: ${summary.localTreatmentAdapterComplete}`,
    `- Local source manifest fresh: ${summary.localSourceManifestFresh}`,
    `- Benchmark result records: ${summary.benchmarkResultRecords}`,
    `- Official results: ${summary.officialResults}`,
    `- Official-comparable results: ${summary.officialComparableResults}`,
    `- Public benchmark ready: ${summary.publicBenchmarkReady}`,
    `- Decision required: ${summary.decisionRequired}`,
    `- Default for continued local work: ${summary.defaultForContinuedLocalWork}`,
    `- First official candidate for discussion: ${summary.firstOfficialCandidateForDiscussion}`,
    "",
    "## Candidates",
    "",
    "| ID | Fit | Status | Official comparable | Role |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const candidate of report.candidates) {
    lines.push(`| ${candidate.id} | ${candidate.fit} | ${candidate.status} | ${candidate.officialComparable} | ${candidate.role} |`);
  }
  lines.push("", "## Requirements", "");
  for (const candidate of report.candidates) {
    lines.push(`### ${candidate.id}`);
    for (const requirement of candidate.requirements) lines.push(`- ${requirement}`);
    lines.push(`- Evidence boundary: ${candidate.evidenceBoundary}`, "");
  }
  lines.push("## Findings", "");
  if (!report.findings.length) {
    lines.push("- none");
  } else {
    for (const item of report.findings) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This report does not run an external benchmark and does not choose a public benchmark target.");
  lines.push("- Keep using the local terminal-style pack for low-cost A/B validation while the official runner choice is open.");
  lines.push("- Official benchmark comparability stays blocked until a human chooses a runner, an adapter/run exists, and an official-comparable result is recorded.");
  return `${lines.join("\n")}\n`;
}

function officialVerificationRecords(results, selectedRunner) {
  const records = results?.records ?? [];
  if (!selectedRunner) return records;
  return records.filter((item) => item.runner === selectedRunner);
}

function summarizeBenchmarkOfficialVerification({ benchmark, results, candidates, diagnostics, selectedRunner }) {
  const records = officialVerificationRecords(results, selectedRunner);
  const allRecords = results?.records ?? [];
  const officialRecords = records.filter((item) => item.official === true).length;
  const officialComparableResults = records.filter((item) => item.officialComparable === true).length;
  const localResults = records.filter((item) => item.official === false).length;
  const localCustomRecords = allRecords.filter((item) => item.sourceKind === "local-custom" || item.official === false).length;
  const officialNotComparable = officialRecords - officialComparableResults;
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const firstOfficialCandidate = candidates.find((item) => item.category === "official-calibration-candidate")?.id ?? null;
  const localExportReady = Boolean(benchmark?.summary?.complete && benchmark?.summary?.sourceManifestFresh);
  return {
    selectedRunner: selectedRunner ?? null,
    benchmarkResultRecords: records.length,
    totalBenchmarkResultRecords: results?.summary?.records ?? 0,
    officialRecords,
    officialResults: officialComparableResults,
    officialComparableResults,
    officialNotComparable,
    localResults,
    localCustomRecords,
    invalidRecords: results?.summary?.invalidRecords ?? 0,
    resultsComplete: Boolean(results?.summary?.complete),
    officialEvidenceReady: officialComparableResults > 0 && errors === 0,
    publicBenchmarkReady: officialComparableResults > 0 && errors === 0,
    localExportReady,
    localTaskPackTasks: benchmark?.summary?.tasks ?? 0,
    localSourceManifestFresh: Boolean(benchmark?.summary?.sourceManifestFresh),
    firstOfficialCandidateForDiscussion: firstOfficialCandidate,
    diagnostics: diagnostics.length,
    errors,
    warnings
  };
}

function benchmarkOfficialVerificationFindings({ summary }) {
  const findings = [];
  if (summary.localExportReady) {
    findings.push(info("benchmark.official_verify.local_export_ready", `${summary.localTaskPackTasks} local terminal-style task(s) are ready for local calibration.`));
  } else {
    findings.push(warn("benchmark.official_verify.local_export_not_ready", "The local terminal-style task pack is missing, stale, or incomplete."));
  }
  if (summary.officialEvidenceReady) {
    findings.push(info("benchmark.official_verify.ready", `${summary.officialComparableResults} official-comparable benchmark result record(s) are present.`));
  } else {
    findings.push(warn("benchmark.official_verify.missing", "No official-comparable benchmark result is recorded; public benchmark claims remain blocked."));
  }
  if (summary.localCustomRecords > 0) {
    const severity = summary.officialEvidenceReady ? info : warn;
    findings.push(severity("benchmark.official_verify.local_custom_boundary", `${summary.localCustomRecords} local-custom benchmark result record(s) support local calibration only, not official comparability.`));
  }
  if (summary.officialNotComparable > 0) {
    findings.push(warn("benchmark.official_verify.official_not_comparable", `${summary.officialNotComparable} official runner record(s) are not official-comparable.`));
  }
  if (summary.selectedRunner && summary.benchmarkResultRecords === 0) {
    findings.push(warn("benchmark.official_verify.runner_no_records", `No benchmark result records matched selected runner: ${summary.selectedRunner}`));
  }
  if (summary.errors > 0) {
    findings.push(errorDiagnostic("benchmark.official_verify.inputs_invalid", `Official benchmark verification inputs include ${summary.errors} error(s).`));
  } else if (summary.warnings > 0) {
    findings.push(warn("benchmark.official_verify.inputs_warn", `Official benchmark verification inputs include ${summary.warnings} warning(s).`));
  }
  return findings;
}

function renderBenchmarkOfficialVerification(report) {
  const { summary } = report;
  const lines = [
    "# Benchmark Official Verification",
    "",
    `- Created: ${report.createdAt}`,
    `- Benchmark input: ${report.benchmarkInput}`,
    `- Results input: ${report.resultsInput}`,
    `- Selected runner: ${summary.selectedRunner ?? "all"}`,
    `- Official evidence ready: ${summary.officialEvidenceReady}`,
    `- Public benchmark ready: ${summary.publicBenchmarkReady}`,
    `- Benchmark result records: ${summary.benchmarkResultRecords}`,
    `- Total benchmark result records: ${summary.totalBenchmarkResultRecords}`,
    `- Official result records: ${summary.officialRecords}`,
    `- Official results: ${summary.officialResults}`,
    `- Official-comparable results: ${summary.officialComparableResults}`,
    `- Official non-comparable records: ${summary.officialNotComparable}`,
    `- Local benchmark results: ${summary.localResults}`,
    `- Local-custom records: ${summary.localCustomRecords}`,
    `- Invalid records: ${summary.invalidRecords}`,
    `- Results registry complete: ${summary.resultsComplete}`,
    `- Local export ready: ${summary.localExportReady}`,
    `- Local terminal-style tasks: ${summary.localTaskPackTasks}`,
    `- Local source manifest fresh: ${summary.localSourceManifestFresh}`,
    `- First official candidate for discussion: ${summary.firstOfficialCandidateForDiscussion ?? "none"}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Records",
    ""
  ];
  if (!report.records.length) {
    lines.push("- No matching benchmark result records are present.");
  } else {
    lines.push("| ID | Runner | Source | Official | Comparable | Status | Success | Tasks |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const item of report.records) {
      lines.push(`| ${item.id} | ${item.runner ?? "unknown"} | ${item.sourceKind ?? "unknown"} | ${item.official} | ${item.officialComparable} | ${item.status ?? "unknown"} | ${item.success} | ${item.tasks} |`);
    }
  }
  lines.push("", "## Findings", "");
  if (!report.findings.length) {
    lines.push("- none");
  } else {
    for (const item of report.findings) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This report verifies whether recorded benchmark evidence can support official public benchmark claims.");
  lines.push("- It does not run an external benchmark, choose a public runner, or convert local-custom results into official-comparable evidence.");
  lines.push("- Use `--require-ready` when official-comparable evidence should be a hard gate.");
  return `${lines.join("\n")}\n`;
}

function summarizeBenchmarkOfficialHandoff({ fit, officialVerification, selectedRunner }) {
  const officialEvidenceReady = Boolean(officialVerification.summary.officialEvidenceReady);
  const firstOfficialCandidateForDiscussion =
    officialVerification.summary.firstOfficialCandidateForDiscussion ??
    fit.summary.firstOfficialCandidateForDiscussion ??
    null;
  const runnerChoiceRequired = !selectedRunner && !officialEvidenceReady;
  const readyForRunnerSelection = Boolean(fit.summary.localExportReady && runnerChoiceRequired);
  const officialRecordPreconditions = {
    runnerSelected: Boolean(selectedRunner),
    officialRunEvidencePresent: officialEvidenceReady,
    artifactOrUrlRequired: !officialEvidenceReady,
    exactHarnessCommandRequired: !officialEvidenceReady
  };
  return {
    selectedRunner: selectedRunner ?? null,
    firstOfficialCandidateForDiscussion,
    candidateRunners: fit.summary.candidates,
    localExportReady: Boolean(fit.summary.localExportReady),
    localTaskPackTasks: fit.summary.localTaskPackTasks,
    localTreatmentAdapterComplete: fit.summary.localTreatmentAdapterComplete,
    localSourceManifestFresh: Boolean(fit.summary.localSourceManifestFresh),
    benchmarkResultRecords: officialVerification.summary.totalBenchmarkResultRecords,
    scopedBenchmarkResultRecords: officialVerification.summary.benchmarkResultRecords,
    officialRecords: officialVerification.summary.officialRecords,
    officialComparableResults: officialVerification.summary.officialComparableResults,
    localCustomRecords: officialVerification.summary.localCustomRecords,
    officialEvidenceReady,
    publicBenchmarkReady: Boolean(officialVerification.summary.publicBenchmarkReady),
    decisionRequired: runnerChoiceRequired,
    runnerChoiceRequired,
    readyForRunnerSelection,
    readyForOfficialRecordCommand: Boolean(selectedRunner && fit.summary.localExportReady && !officialEvidenceReady),
    officialRecordPreconditions,
    doesRunExternalBenchmark: false,
    choosesPublicRunner: false,
    recordsOfficialResult: false,
    claimBoundary: officialEvidenceReady ? "official-comparable-supported" : "official-claims-blocked"
  };
}

function benchmarkOfficialHandoffFindings({ summary }) {
  const findings = [];
  if (summary.localExportReady) {
    findings.push(info("benchmark.official_handoff.local_export_ready", `${summary.localTaskPackTasks} local terminal-style task(s) are ready as adapter input.`));
  } else {
    findings.push(warn("benchmark.official_handoff.local_export_not_ready", "Refresh the terminal-style export before preparing an official runner adapter."));
  }
  if (summary.runnerChoiceRequired) {
    findings.push(warn("benchmark.official_handoff.runner_choice_required", "No official runner has been chosen; this handoff only prepares the decision and execution checklist."));
  } else if (summary.selectedRunner) {
    findings.push(info("benchmark.official_handoff.runner_scoped", `This handoff is scoped to runner ${summary.selectedRunner}; it still does not choose or run that benchmark.`));
  }
  if (summary.officialEvidenceReady) {
    findings.push(info("benchmark.official_handoff.official_ready", `${summary.officialComparableResults} official-comparable benchmark result record(s) are present.`));
  } else {
    findings.push(warn("benchmark.official_handoff.official_missing", "Official benchmark claims remain blocked until an official-comparable result record exists."));
  }
  if (summary.localCustomRecords > 0) {
    findings.push(warn("benchmark.official_handoff.local_custom_boundary", `${summary.localCustomRecords} local-custom record(s) can calibrate local checks only, not public benchmark claims.`));
  }
  return findings;
}

function benchmarkOfficialRecordCommandTemplate(summary) {
  const runner = summary.selectedRunner ?? "<official-runner-name>";
  return [
    "node bin/agent-ready.js eval benchmark results record",
    `--runner ${runner}`,
    "--official true",
    "--official-comparable true",
    "--source-kind external-run",
    "--status completed",
    "--success <true|false>",
    "--tasks <official-task-count>",
    "--passed <passed-count>",
    "--failed <failed-count>",
    "--url <official-result-url>",
    "--artifact <local-official-run-artifact>",
    "--command \"<exact official harness command>\"",
    "--notes \"<short result summary>\""
  ].join(" ");
}

function benchmarkOfficialVerificationCommands() {
  return [
    "node bin/agent-ready.js eval benchmark results report --out docs/agent/benchmark-results.md",
    "node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md",
    "node bin/agent-ready.js eval benchmark official-verify --require-ready",
    "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
    "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
    "node bin/agent-ready.js check"
  ];
}

function renderBenchmarkOfficialHandoff(report) {
  const { summary } = report;
  const lines = [
    "# Benchmark Official Handoff",
    "",
    `- Created: ${report.createdAt}`,
    `- Benchmark input: ${report.benchmarkInput}`,
    `- Results input: ${report.resultsInput}`,
    `- Selected runner: ${summary.selectedRunner ?? "none"}`,
    `- First official candidate for discussion: ${summary.firstOfficialCandidateForDiscussion ?? "none"}`,
    `- Candidate runners: ${summary.candidateRunners}`,
    `- Local export ready: ${summary.localExportReady}`,
    `- Local terminal-style tasks: ${summary.localTaskPackTasks}`,
    `- Local treatment adapter-complete tasks: ${summary.localTreatmentAdapterComplete}`,
    `- Local source manifest fresh: ${summary.localSourceManifestFresh}`,
    `- Benchmark result records: ${summary.benchmarkResultRecords}`,
    `- Scoped benchmark result records: ${summary.scopedBenchmarkResultRecords}`,
    `- Official result records: ${summary.officialRecords}`,
    `- Official-comparable results: ${summary.officialComparableResults}`,
    `- Local-custom records: ${summary.localCustomRecords}`,
    `- Official evidence ready: ${summary.officialEvidenceReady}`,
    `- Public benchmark ready: ${summary.publicBenchmarkReady}`,
    `- Decision required: ${summary.decisionRequired}`,
    `- Runner choice required: ${summary.runnerChoiceRequired}`,
    `- Ready for runner selection: ${summary.readyForRunnerSelection}`,
    `- Ready for official record command: ${summary.readyForOfficialRecordCommand}`,
    `- Official record runner selected: ${summary.officialRecordPreconditions.runnerSelected}`,
    `- Official record run evidence present: ${summary.officialRecordPreconditions.officialRunEvidencePresent}`,
    `- Official record artifact or URL required: ${summary.officialRecordPreconditions.artifactOrUrlRequired}`,
    `- Official record exact harness command required: ${summary.officialRecordPreconditions.exactHarnessCommandRequired}`,
    `- Does run external benchmark: ${summary.doesRunExternalBenchmark}`,
    `- Chooses public runner: ${summary.choosesPublicRunner}`,
    `- Records official result: ${summary.recordsOfficialResult}`,
    `- Claim boundary: ${summary.claimBoundary}`,
    "",
    "## Candidate Snapshot",
    "",
    "| ID | Fit | Status | Official comparable | Role |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const candidate of report.candidates) {
    lines.push(`| ${candidate.id} | ${candidate.fit} | ${candidate.status} | ${candidate.officialComparable} | ${candidate.role} |`);
  }
  lines.push(
    "",
    "## Official Record Preconditions",
    "",
    "| Check | Ready | Evidence |",
    "| --- | --- | --- |",
    `| Runner selected | ${summary.officialRecordPreconditions.runnerSelected} | selected runner: ${summary.selectedRunner ?? "none"} |`,
    `| Official run evidence present | ${summary.officialRecordPreconditions.officialRunEvidencePresent} | official-comparable results: ${summary.officialComparableResults} |`,
    `| Artifact or URL available before recording | ${!summary.officialRecordPreconditions.artifactOrUrlRequired} | use --url or --artifact only after the official run exists |`,
    `| Exact harness command captured before recording | ${!summary.officialRecordPreconditions.exactHarnessCommandRequired} | keep the exact external harness command with the result record |`,
    "",
    "## Execution Handoff",
    "",
    "1. Choose the first official runner target outside this command.",
    "2. Implement or run the adapter against that runner's official harness contract.",
    "3. Preserve the exact command, result artifact path or URL, task count, pass/fail counts, and runner version.",
    "4. Record the result only after the official run exists and has supporting evidence.",
    "5. Re-run the hard gates before making official benchmark or completion claims.",
    "",
    "## Result Record Template",
    "",
    "```sh",
    report.recordCommandTemplate,
    "```",
    "",
    "- Use `--url` for a remote official result page or artifact URL.",
    "- Use `--artifact` only for a local evidence file path that exists in this workspace.",
    "",
    "## Hard Gates",
    ""
  );
  for (const command of report.verificationCommands) lines.push(`- \`${command}\``);
  lines.push("", "## Findings", "");
  if (!report.findings.length) {
    lines.push("- none");
  } else {
    for (const item of report.findings) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Forbidden Actions", "");
  lines.push("- Do not call the local terminal-style export an official Terminal-Bench result.");
  lines.push("- Do not choose Terminal-Bench, SWE-bench, WebArena, or another public runner inside this handoff command.");
  lines.push("- Do not record `officialComparable=true` without an actual official run artifact or result URL plus the exact harness command.");
  lines.push("- Do not merge local-custom and official-comparable evidence.");
  lines.push("", "## Interpretation", "");
  lines.push("- This handoff does not run an external benchmark and does not choose a public benchmark target.");
  lines.push("- It turns the current benchmark fit and official-verification state into an execution checklist for the next human-approved runner decision.");
  lines.push("- Official benchmark comparability stays blocked until a runner is chosen, a real official run exists, and an official-comparable result is recorded.");
  return `${lines.join("\n")}\n`;
}

function selectCases(manifest, casesOption) {
  const requestedCases = listValue(casesOption);
  const requested = requestedCases.length ? requestedCases : (manifest.cases ?? []).map((item) => item.id);
  const byId = new Map((manifest.cases ?? []).map((item) => [item.id, item]));
  return requested.map((id) => {
    const evalCase = byId.get(id);
    if (!evalCase) throw new Error(`Unknown eval case for benchmark export: ${id}`);
    return evalCase;
  });
}

function selectBenchmarkRunTasks(tasks, tasksOption) {
  const requestedTasks = listValue(tasksOption);
  if (!requestedTasks.length) return tasks;
  const byId = new Map(tasks.map((item) => [item.id, item]));
  return requestedTasks.map((id) => {
    const task = byId.get(id);
    if (!task) throw new Error(`Unknown benchmark task for local run: ${id}`);
    return task;
  });
}

function selectModes(modesOption) {
  const requestedModes = listValue(modesOption);
  const requested = requestedModes.length ? requestedModes : MODES;
  for (const mode of requested) {
    if (!MODES.includes(mode)) throw new Error(`Unknown benchmark export mode: ${mode}`);
  }
  return requested;
}

function listValue(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function firstValue(value) {
  return listValue(value)[0] ?? null;
}

function requiredString(value, message) {
  if (!value || !String(value).trim()) throw new Error(message);
  return String(value).trim();
}

function safeId(value) {
  return String(value).trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "benchmark-result";
}

function booleanValue(value) {
  if (typeof value === "boolean") return value;
  if (value === undefined || value === null || value === "") return false;
  return /^(true|1|yes|y)$/i.test(String(value));
}

function isPlaceholderBenchmarkValue(value) {
  const text = String(value ?? "").trim();
  if (!text || /^<.*>$/.test(text)) return true;
  const normalized = text.toLowerCase().replace(/\s+/g, " ");
  const stripped = normalized.replace(/[`"'*_()[\]{}:;.]+/g, "").trim();
  return ["todo", "tbd", "placeholder", "official-result-url", "local-official-run-artifact", "exact official harness command"].includes(stripped)
    || /^todo\b/.test(normalized)
    || /^tbd\b/.test(normalized);
}

function analyzeBenchmarkArtifactEvidence(filePath) {
  try {
    const buffer = readFileSync(filePath);
    if (!buffer.length) {
      return { ready: false, status: "empty" };
    }
    if (!looksTextLike(buffer)) {
      return { ready: true, status: "binary" };
    }
    const text = buffer.toString("utf8").trim();
    if (isPlaceholderBenchmarkValue(text)) {
      return { ready: false, status: "placeholder" };
    }
    return { ready: true, status: "text" };
  } catch (error) {
    return { ready: false, status: `unreadable: ${error.message}` };
  }
}

function looksTextLike(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  let suspicious = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 7 || (byte > 13 && byte < 32)) suspicious += 1;
  }
  return suspicious / sample.length < 0.1;
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(String(value));
    return ["http:", "https:"].includes(parsed.protocol) && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function reservedBenchmarkUrlReason(value) {
  const parsed = new URL(String(value));
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(host)) {
    return "local host";
  }
  const reservedHosts = ["example.com", "example.org", "example.net"];
  if (reservedHosts.some((reserved) => host === reserved || host.endsWith(`.${reserved}`))) {
    return "example domain";
  }
  if ([".example", ".test", ".invalid", ".localhost"].some((suffix) => host.endsWith(suffix))) {
    return "reserved top-level domain";
  }
  return null;
}

function numberValue(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

const validationScripts = validationScriptNames;

async function loadProjectIfPresent(root) {
  if (!pathExists(path.join(root, "agent.project.yaml"))) return null;
  try {
    return await loadProject(root);
  } catch {
    return null;
  }
}

async function selectedOfficialBenchmarkRunner(root, options = {}) {
  const explicitRunner = firstValue(options.runner ?? options.candidate);
  if (explicitRunner) return explicitRunner;
  const project = await loadProjectIfPresent(root);
  return firstValue(
    project?.evals?.officialBenchmark?.selectedRunner ??
    project?.decisionPolicy?.officialBenchmarkRunner ??
    project?.benchmark?.officialRunner
  );
}

function resolveExportPath(inputRoot, value) {
  if (!value) return inputRoot;
  return path.isAbsolute(value) ? value : path.resolve(inputRoot, value);
}

function toProjectPath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function escapeShell(value) {
  return String(value).replace(/(["\\$`])/g, "\\$1");
}

function defaultBenchmarkOutput(format) {
  return format === TERMINAL_BENCH_FORMAT ? TERMINAL_BENCH_OUTPUT : DEFAULT_OUTPUT;
}

function inspectTerminalBenchTools(options = {}) {
  return {
    docker: dockerToolStatus(firstValue(options.dockerCommand ?? options["docker-command"]) ?? "docker"),
    uv: toolStatus(firstValue(options.uvCommand ?? options["uv-command"]) ?? "uv", ["--version"]),
    harbor: toolStatus(firstValue(options.harborCommand ?? options["harbor-command"]) ?? "harbor", ["--version"]),
    tb: toolStatus(firstValue(options.tbCommand ?? options["tb-command"]) ?? "tb", ["--version"])
  };
}

function dockerToolStatus(command) {
  const cli = toolStatus(command, ["--version"]);
  if (!cli.present) return { ...cli, serverReady: false, serverVersion: null, serverError: cli.error };
  const server = spawnSync(command, ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000
  });
  const serverVersion = firstOutputLine(server.stdout);
  return {
    ...cli,
    serverReady: !server.error && server.status === 0 && Boolean(serverVersion),
    serverVersion: serverVersion ?? null,
    serverError: server.error?.code ?? (server.status === 0 ? null : firstOutputLine(server.stderr) ?? `exit ${server.status}`)
  };
}

function toolStatus(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true
  });
  const output = firstOutputLine(result.stdout) ?? firstOutputLine(result.stderr);
  return {
    command,
    present: !result.error && result.status === 0,
    status: Number.isInteger(result.status) ? result.status : null,
    version: output ?? null,
    error: result.error?.code ?? null
  };
}

function firstOutputLine(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  return text.split(/\r?\n/)[0].trim();
}

function terminalBenchSuggestedCommand({ inputRoot, runner, agent, model, nConcurrent }) {
  const normalizedRunner = runner === "tb" ? "tb" : "harbor";
  return {
    runner: normalizedRunner,
    localTaskPack: inputRoot,
    harborOfficialDataset: `harbor run --dataset terminal-bench@2.0 --agent ${agent} --model ${model} --n-concurrent ${nConcurrent}`,
    terminalBenchCliProbe: "tb run --help",
    note: "Use the local task pack for adapter preflight; use the official Terminal-Bench dataset only when you intentionally run public benchmark tasks."
  };
}

function terminalBenchInstallCommands() {
  return [
    {
      label: "Docker",
      command: "Install Docker Desktop, start it, then run: docker --version"
    },
    {
      label: "uv",
      command: "powershell -ExecutionPolicy ByPass -c \"irm https://astral.sh/uv/install.ps1 | iex\""
    },
    {
      label: "Terminal-Bench CLI",
      command: "uv tool install terminal-bench"
    },
    {
      label: "Harbor",
      command: "Follow the Harbor docs for the current install command, then run: harbor --version"
    }
  ];
}

function benchmarkRunCommand(options) {
  const args = ["node bin/agent-ready.js eval benchmark run"];
  if (options.input) args.push(`--input ${options.input}`);
  if (options.tasks ?? options.task) args.push(`--tasks ${options.tasks ?? options.task}`);
  if (options.out) args.push(`--out ${options.out}`);
  if (options.record) args.push("--record");
  return args.join(" ");
}

function defaultBenchmarkRunId(options) {
  return (options.tasks ?? options.task) ? "local-terminal-style-selection" : "local-terminal-style-latest";
}

function defaultBenchmarkRunOutput(options) {
  return (options.tasks ?? options.task)
    ? ".agent/evals/external/local-runs/local-terminal-style-selection.json"
    : DEFAULT_LOCAL_RUN_OUTPUT;
}

function round(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function errorDiagnostic(code, message, details = {}) {
  return { severity: "error", code, message, ...details };
}

function warn(code, message, details = {}) {
  return { severity: "warning", code, message, ...details };
}

function info(code, message, details = {}) {
  return { severity: "info", code, message, ...details };
}

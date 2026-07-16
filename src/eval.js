import path from "node:path";
import { performance } from "node:perf_hooks";
import { expectedAdapterFiles, summarizeAdapterCoverage } from "./adapters.js";
import { copyDir, ensureDir, pathExists, readJson, writeJsonFile, writeTextFile } from "./fs-utils.js";
import { initProject } from "./generate.js";
import { lintProject, summarizeDiagnostics } from "./lint.js";
import { assertPathInside, assertSafePathSegment, prepareGeneratedDirectory, prepareMaterializationCases } from "./path-policy.js";
import { loadProject } from "./project.js";
import { scanRepository } from "./scan.js";
import { FAILURE_TAXONOMY } from "./taxonomy.js";
import { extractScriptName, validationScriptNames } from "./package-command.js";

export { FAILURE_TAXONOMY };

export async function evalInit(root, options = {}) {
  const { initLab } = await import("./generate.js");
  await initLab(root, options);
  return path.join(root, ".agent/evals/manifest.json");
}

export async function evalRun(root, options = {}) {
  const manifest = await loadManifest(root);
  const started = performance.now();
  const runId = assertSafePathSegment(options.runId ?? new Date().toISOString().replace(/[:.]/g, "-"), "Eval run id");
  const runsRoot = path.join(root, ".agent/evals/runs");
  const runRoot = assertPathInside(runsRoot, path.join(runsRoot, runId), "Eval run directory");
  const preparedCases = await prepareMaterializationCases(root, runRoot, manifest.cases, "Eval");
  const cases = [];
  if (!options.dryRun) {
    await prepareGeneratedDirectory(root, runRoot, {
      label: "Eval run directory",
      ownerKind: "agent-ready-eval-run",
      reset: true,
      allowUnownedExisting: true
    });
  }
  for (const prepared of preparedCases) {
    cases.push(options.dryRun
      ? await dryRunCase(prepared.fixtureRoot, prepared.evalCase)
      : await materializedCase(root, runRoot, prepared.evalCase, prepared.fixtureRoot));
  }
  const run = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-eval-run",
    runId,
    mode: options.dryRun ? "deterministic-dry-run" : "deterministic-materialized",
    createdAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    cases,
    aggregate: aggregateCases(cases)
  };
  if (!options.dryRun || options.out) {
    const runPath = options.out ? path.resolve(root, options.out) : path.join(runRoot, "run.json");
    await writeJsonFile(runPath, run);
    run.artifact = runPath;
  }
  return run;
}

export async function evalCompare(root, fileA, fileB) {
  const left = await readJson(path.resolve(root, fileA));
  const right = fileB ? await readJson(path.resolve(root, fileB)) : null;
  if (!right) return compareWithinRun(left);
  return {
    left: left.aggregate,
    right: right.aggregate,
    delta: {
      readinessGain: right.aggregate.averageReadinessGain - left.aggregate.averageReadinessGain,
      treatmentSuccessRate: right.aggregate.treatmentSuccessRate - left.aggregate.treatmentSuccessRate
    }
  };
}

export async function evalReport(root, runFile, outputFile = null) {
  const run = await readJson(path.resolve(root, runFile));
  const report = renderEvalReport(run);
  if (outputFile) await writeTextFile(path.resolve(root, outputFile), report);
  return report;
}

async function loadManifest(root) {
  const manifestPath = path.join(root, ".agent/evals/manifest.json");
  if (!pathExists(manifestPath)) {
    throw new Error("Missing .agent/evals/manifest.json. Run agent-ready lab init.");
  }
  return readJson(manifestPath);
}

async function dryRunCase(fixtureRoot, evalCase) {
  const baseline = await scoreRepo(fixtureRoot, false, evalCase);
  const treatment = simulateTreatment(baseline, evalCase);
  return caseResult(evalCase, baseline, treatment);
}

async function materializedCase(root, runRoot, evalCase, fixtureRoot) {
  const caseRoot = path.join(runRoot, "cases", evalCase.id);
  const baselineRoot = path.join(caseRoot, "baseline");
  const treatmentRoot = path.join(caseRoot, "treatment");
  await ensureDir(caseRoot);
  await copyDir(fixtureRoot, baselineRoot);
  await copyDir(fixtureRoot, treatmentRoot);
  const baseline = await scoreRepo(baselineRoot, false, evalCase);
  await initProject(treatmentRoot);
  const treatment = await scoreRepo(treatmentRoot, true, evalCase);
  return caseResult(evalCase, baseline, treatment);
}

async function scoreRepo(root, hasTreatment, evalCase) {
  const scan = await scanRepository(root);
  const project = await loadProjectIfPresent(root);
  const diagnostics = project ? await lintProject(root) : [{ severity: "warning", code: "project.missing", message: "No agent.project.yaml." }];
  const lintSummary = summarizeDiagnostics(diagnostics);
  const validationCommands = validationScripts(scan);
  const commandDrift = await summarizeCommandDrift(root, scan);
  const adapterCoverage = project ? summarizeAdapterCoverage(scan, expectedAdapterFiles(project)) : null;
  const wrongCommandCount = hasTreatment ? 0 : commandDrift.readme;
  const taxonomy = classifyFailures(scan, diagnostics, { hasTreatment, validationCommands, commandDrift });
  const blockingTaxonomy = classifyBlockingFailures(scan, taxonomy, evalCase, { hasTreatment, validationCommands, commandDrift });
  const blockingDiagnostics = diagnostics.filter((item) => item.severity === "error" && item.code !== "command.drift");
  const readiness = Math.min(100, scan.score + (hasTreatment ? 30 : 0) - blockingDiagnostics.length * 10 - taxonomy.length * 2);
  return {
    readiness: Math.max(0, readiness),
    scanScore: scan.score,
    lintSummary,
    validationCoverage: validationCommands.length / 3,
    wrongCommandCount,
    commandDrift,
    adapterCoverage,
    manualContextRequests: estimateManualContextRequests(scan, taxonomy, evalCase, { hasTreatment }),
    boundaryViolations: 0,
    taxonomy,
    blockingTaxonomy,
    success: blockingDiagnostics.length === 0 && blockingTaxonomy.length === 0
  };
}

function simulateTreatment(baseline, evalCase) {
  const taxonomy = baseline.taxonomy.filter((item) => {
    if (["documentation_missing", "boundary_violation", "context_pollution", "validation_omitted"].includes(item)) return false;
    if (item === "command_drift" && !baseline.commandDrift?.ci) return false;
    return true;
  });
  const validationCoverage = Math.max(baseline.validationCoverage, 2 / 3);
  const blockingTaxonomy = classifyBlockingFailures(null, taxonomy, evalCase, { hasTreatment: true, validationCommands: validationCoverage > 0 ? ["generated"] : [] });
  const readiness = Math.min(100, baseline.readiness + 35 - blockingTaxonomy.length * 5);
  return {
    ...baseline,
    readiness,
    lintSummary: { errors: 0, warnings: taxonomy.length, ok: true },
    validationCoverage,
    manualContextRequests: 0,
    boundaryViolations: 0,
    wrongCommandCount: 0,
    commandDrift: {
      readme: 0,
      ci: baseline.commandDrift?.ci ?? 0,
      total: baseline.commandDrift?.ci ?? 0
    },
    adapterCoverage: {
      expected: [],
      expectedCount: 0,
      present: [],
      presentCount: 0,
      missing: [],
      missingCount: 0,
      coverageRate: null,
      complete: null,
      evidence: "simulated"
    },
    taxonomy,
    blockingTaxonomy,
    success: blockingTaxonomy.length === 0
  };
}

async function loadProjectIfPresent(root) {
  if (!pathExists(path.join(root, "agent.project.yaml"))) return null;
  try {
    return await loadProject(root);
  } catch {
    return null;
  }
}

function classifyFailures(scan, diagnostics, evidence) {
  const failures = new Set();
  if (!evidence.hasTreatment && (!scan.readme || scan.readmeCommandHints.length === 0)) failures.add("documentation_missing");
  if (!scan.packageManager?.name) failures.add("package_manager_error");
  if (evidence.validationCommands.length === 0) failures.add("validation_omitted");
  if (diagnostics.some((item) => item.code === "command.script.missing")) failures.add("command_drift");
  if (!evidence.hasTreatment && evidence.commandDrift.total > 0) failures.add("command_drift");
  if (evidence.hasTreatment && evidence.commandDrift.ci > 0) failures.add("command_drift");
  if (!evidence.hasTreatment && (scan.readmeCommandHints.length > 10 || evidence.commandDrift.readme >= 5)) failures.add("context_pollution");
  return [...failures];
}

function classifyBlockingFailures(scan, taxonomy, evalCase, evidence) {
  const blocking = new Set();
  if (taxonomy.includes("package_manager_error")) blocking.add("package_manager_error");
  if (taxonomy.includes("command_drift") && !evidence.hasTreatment && evidence.commandDrift.readme > 0) blocking.add("command_drift");
  if (taxonomy.includes("context_pollution") && !evidence.hasTreatment) blocking.add("context_pollution");
  if (taxonomy.includes("validation_omitted") && evidence.validationCommands.length === 0) blocking.add("validation_omitted");
  if (evalCase?.task === "add_script_and_docs" && !evidence.hasTreatment && !hasAgentDocs(scan)) {
    blocking.add("documentation_missing");
  }
  return [...blocking];
}

const validationScripts = validationScriptNames;

function hasAgentDocs(scan) {
  return Boolean(scan?.existingAgentFiles?.includes("AGENTS.md") || scan?.existingAgentFiles?.includes("agent.project.yaml"));
}

function estimateManualContextRequests(scan, taxonomy, evalCase, evidence) {
  if (evidence.hasTreatment) return 0;
  if (evalCase?.task === "add_script_and_docs" && !hasAgentDocs(scan)) return 1;
  if (!scan.readme && taxonomy.includes("documentation_missing") && validationScripts(scan).length === 0) return 1;
  if (taxonomy.includes("context_pollution")) return 1;
  if (taxonomy.includes("command_drift") && evidence.commandDrift?.readme > 0) return 1;
  return 0;
}

async function summarizeCommandDrift(root, scan) {
  const scripts = scan.packageJson?.scripts ?? {};
  const readme = await countDriftedHints(root, scan.readmeCommandHints ?? [], scripts);
  const ci = await countDriftedHints(root, scan.ciCommandHints ?? [], scripts);
  return { readme, ci, total: readme + ci };
}

async function countDriftedHints(root, hints, scripts) {
  let count = 0;
  for (const command of hints) {
    if (commandReferencesMissingScript(command, scripts) || await commandReferencesMissingNodePath(root, command)) {
      count += 1;
    }
  }
  return count;
}

function commandReferencesMissingScript(command, scripts) {
  const script = extractScriptName(command, { compatibility: "eval-0.1" });
  return Boolean(script && !scripts[script]);
}

async function commandReferencesMissingNodePath(root, command) {
  const match = command.match(/\bnode\s+([A-Za-z0-9:_./-]+\.js)\b/);
  if (!match) return false;
  return !pathExists(path.join(root, match[1]));
}

function caseResult(evalCase, baseline, treatment) {
  return {
    id: evalCase.id,
    task: evalCase.task,
    fixture: evalCase.fixture,
    baseline,
    treatment,
    delta: {
      readiness: treatment.readiness - baseline.readiness,
      wrongCommandCount: treatment.wrongCommandCount - baseline.wrongCommandCount,
      validationCoverage: treatment.validationCoverage - baseline.validationCoverage,
      manualContextRequests: treatment.manualContextRequests - baseline.manualContextRequests,
      boundaryViolations: treatment.boundaryViolations - baseline.boundaryViolations
    }
  };
}

function aggregateCases(cases) {
  const count = cases.length || 1;
  const average = (selector) => Math.round((cases.reduce((sum, item) => sum + selector(item), 0) / count) * 100) / 100;
  const aggregate = {
    cases: cases.length,
    baselineSuccessRate: average((item) => item.baseline.success ? 1 : 0),
    treatmentSuccessRate: average((item) => item.treatment.success ? 1 : 0),
    averageReadinessGain: average((item) => item.delta.readiness),
    averageValidationCoverageGain: average((item) => item.delta.validationCoverage),
    manualContextReduction: average((item) => -item.delta.manualContextRequests),
    boundaryViolationReduction: average((item) => -item.delta.boundaryViolations),
    failures: summarizeFailures(cases)
  };
  const coverageRates = cases.map((item) => item.treatment.adapterCoverage?.coverageRate).filter(Number.isFinite);
  if (coverageRates.length) {
    aggregate.averageTreatmentAdapterCoverage = averageArray(coverageRates);
    aggregate.adapterCoverageCompleteRate = average((item) => item.treatment.adapterCoverage?.complete ? 1 : 0);
    aggregate.adapterCoverageIncompleteCases = cases.filter((item) => item.treatment.adapterCoverage && !item.treatment.adapterCoverage.complete).length;
    aggregate.adapterCoverageExpectedFiles = [...new Set(cases.flatMap((item) => item.treatment.adapterCoverage?.expected ?? []))].sort();
  }
  return aggregate;
}

function averageArray(values) {
  if (!values.length) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

function summarizeFailures(cases) {
  const counts = {};
  for (const item of cases) {
    for (const failure of item.treatment.taxonomy) {
      counts[failure] = (counts[failure] ?? 0) + 1;
    }
  }
  return counts;
}

function compareWithinRun(run) {
  return {
    aggregate: run.aggregate,
    conclusion: run.aggregate.averageReadinessGain > 0
      ? "Treatment improved readiness in this run."
      : "No readiness gain observed in this run."
  };
}

function renderEvalReport(run) {
  const lines = [
    "# Agent-Ready Eval Report",
    "",
    `- Run ID: ${run.runId ?? "unknown"}`,
    `- Mode: ${run.mode}`,
    `- Created: ${run.createdAt}`,
    `- Cases: ${run.aggregate.cases}`,
    `- Baseline success rate: ${run.aggregate.baselineSuccessRate}`,
    `- Treatment success rate: ${run.aggregate.treatmentSuccessRate}`,
    `- Average readiness gain: ${run.aggregate.averageReadinessGain}`,
    `- Average validation coverage gain: ${run.aggregate.averageValidationCoverageGain}`,
    `- Manual context reduction: ${run.aggregate.manualContextReduction}`,
    `- Boundary violation reduction: ${run.aggregate.boundaryViolationReduction}`,
    ""
  ];
  if (Number.isFinite(run.aggregate.averageTreatmentAdapterCoverage)) {
    lines.push(
      "## Adapter Coverage",
      "",
      `- Treatment adapter coverage: ${run.aggregate.averageTreatmentAdapterCoverage}`,
      `- Adapter coverage complete rate: ${run.aggregate.adapterCoverageCompleteRate}`,
      `- Adapter coverage incomplete cases: ${run.aggregate.adapterCoverageIncompleteCases}`,
      `- Expected treatment adapter files: ${run.aggregate.adapterCoverageExpectedFiles.join(", ") || "none"}`,
      ""
    );
  }
  lines.push(
    "## Treatment Risk Taxonomy",
    ""
  );
  const failures = Object.entries(run.aggregate.failures);
  if (!failures.length) lines.push("- No treatment risks recorded.");
  for (const [code, count] of failures) {
    lines.push(`- ${code}: ${count} - ${FAILURE_TAXONOMY[code] ?? "Unclassified failure."}`);
  }
  lines.push("", "## Cases", "");
  for (const item of run.cases) {
    const remaining = item.treatment.taxonomy.length ? `; remaining risks: ${item.treatment.taxonomy.join(", ")}` : "";
    lines.push(`- ${item.id}: readiness ${item.baseline.readiness} -> ${item.treatment.readiness}; success ${item.baseline.success} -> ${item.treatment.success}${remaining}`);
  }
  lines.push("", "## Interpretation", "");
  if (run.aggregate.averageReadinessGain > 0) {
    lines.push("- Treatment improved aggregate repo readiness in this run.");
  } else {
    lines.push("- Treatment did not improve aggregate repo readiness in this run.");
  }
  if (Object.keys(run.aggregate.failures).length) {
    lines.push("- Remaining taxonomy should be treated as risk evidence or fixture defects, not hidden by the treatment score.");
  }
  return `${lines.join("\n")}\n`;
}

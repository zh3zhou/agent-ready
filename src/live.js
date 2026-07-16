import path from "node:path";
import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { copyDir, ensureDir, pathExists, readJson, readText, writeJsonFile, writeTextFile } from "./fs-utils.js";
import { initProject } from "./generate.js";
import { assertPathInside, assertSafePathSegment, prepareGeneratedDirectory, prepareMaterializationCases } from "./path-policy.js";
import { traceRecord } from "./traces.js";

const DEFAULT_CASES = ["docs-heavy", "wrong-script-docs", "fullstack-app", "api-service", "generated-files"];
const DEFAULT_RUN_ID = "manual-smoke";
const DEFAULT_MAX_TURNS = 8;
const DEFAULT_MAX_TOOL_CALLS = 30;
const SAME_SESSION_SUBAGENT_FORBIDDEN_ACTION = "Do not run or label same-session subagents unless the user explicitly authorizes that execution path in the current thread.";
const BASELINE_AGENT_READY_MARKERS = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "agent.project.yaml",
  "docs/agent/commands.md",
  ".github/copilot-instructions.md",
  ".clinerules/agent-ready.md",
  ".aider.conf.yml"
];
const TREATMENT_REQUIRED_MARKERS = ["AGENTS.md", "agent.project.yaml", "docs/agent/commands.md"];

export async function evalLiveInit(root, options = {}) {
  const runId = assertSafePathSegment(options.runId ?? options["run-id"] ?? DEFAULT_RUN_ID, "Live eval run id");
  const outputRoot = assertPathInside(root, path.resolve(root, options.out ?? `.agent/evals/live/${runId}`), "Live eval --out");
  const manifest = await readJson(path.join(root, ".agent/evals/manifest.json"));
  const selectedCases = selectCases(manifest, options.cases);
  const preparedCases = await prepareMaterializationCases(root, outputRoot, selectedCases, "Live eval");
  const tasks = [];

  await prepareGeneratedDirectory(root, outputRoot, {
    label: "Live eval --out",
    ownerKind: "agent-ready-live-protocol",
    reset: false
  });
  await ensureDir(outputRoot);
  await ensureDir(path.join(outputRoot, "tasks"));
  await ensureDir(path.join(outputRoot, "workspaces"));
  await ensureDir(path.join(outputRoot, "results"));

  for (const prepared of preparedCases) {
    for (const mode of ["baseline", "treatment"]) {
      const task = await materializeLiveTask(root, outputRoot, runId, prepared.evalCase, mode, prepared.fixtureRoot);
      tasks.push(task);
    }
  }

  const protocol = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-protocol",
    runId,
    createdAt: new Date().toISOString(),
    mode: "manual-or-live-agent",
    sourceManifest: ".agent/evals/manifest.json",
    budget: {
      maxTurns: Number(options.maxTurns ?? DEFAULT_MAX_TURNS),
      maxToolCalls: Number(options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS)
    },
    cases: selectedCases.map((item) => ({ id: item.id, fixture: item.fixture, task: item.task })),
    tasks
  };

  await writeJsonFile(path.join(outputRoot, "manifest.json"), protocol);
  await writeJsonFile(path.join(outputRoot, "results.template.json"), renderResultsTemplate(protocol));
  await writeTextFile(path.join(outputRoot, "runbook.md"), renderRunbook(protocol));
  await writeTextFile(path.join(outputRoot, "results", "README.md"), renderResultsReadme(protocol));

  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-protocol",
    artifact: path.join(outputRoot, "manifest.json"),
    root: outputRoot,
    runId,
    cases: selectedCases.length,
    tasks: tasks.length,
    taskFiles: tasks.map((item) => item.taskFile)
  };
}

export async function evalLiveReport(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const manifestPath = path.join(inputRoot, "manifest.json");
  const protocol = await readJson(manifestPath);
  const diagnostics = await validateLiveProtocol(root, protocol);
  const resultRecords = await loadResultRecords(path.join(inputRoot, "results"), diagnostics);
  diagnostics.push(...validateResultRecords(root, protocol, resultRecords));
  const completedTaskIds = validCompletedTaskIds(root, protocol, resultRecords);
  const missingResults = (protocol.tasks ?? []).filter((task) => !completedTaskIds.has(task.id)).map((task) => task.id);
  const validRecords = resultRecords.filter((record) => isValidResultRecord(root, protocol, record));
  const agentRunEvidence = summarizeAgentRunEvidence(root, validRecords);
  const agentRunPairs = summarizeAgentRunPairs(root, protocol, validRecords);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-report",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    runId: protocol.runId,
    summary: {
      cases: protocol.cases?.length ?? 0,
      tasks: protocol.tasks?.length ?? 0,
      resultFiles: resultRecords.length,
      completedTasks: completedTaskIds.size,
      missingResults,
      agentRunResults: agentRunEvidence.agentRunResults,
      agentRunEvidenceReadyResults: agentRunEvidence.readyResults,
      agentRunEvidenceGaps: agentRunEvidence.gaps,
      agentRunEvidenceReadyPairs: agentRunPairs.readyPairs,
      agentRunEvidencePairGaps: agentRunPairs.gaps,
      agentRunEvidenceMissingArtifacts: agentRunEvidence.missingArtifacts,
      ready: diagnostics.every((item) => item.severity !== "error"),
      complete: missingResults.length === 0
    },
    diagnostics,
    resultFiles: resultRecords.map((item) => item.file),
    resultRecords
  };
  report.markdown = renderLiveReport(report, protocol);
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), report.markdown);
    report.artifact = path.resolve(root, options.out);
  }
  return report;
}

export async function evalLivePreflight(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const manifestPath = path.join(inputRoot, "manifest.json");
  const protocol = await readJson(manifestPath);
  const diagnostics = await validateLiveProtocol(root, protocol);
  const inputProjectPath = toProjectPath(root, inputRoot);
  const pairs = await buildLivePreflightPairs(root, protocol, inputProjectPath, diagnostics);
  const summary = summarizeLivePreflightPairs(pairs, diagnostics);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-preflight",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    runId: protocol.runId,
    summary,
    pairs,
    diagnostics
  };
  report.markdown = renderLivePreflight(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLiveCompare(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const manifestPath = path.join(inputRoot, "manifest.json");
  const protocol = await readJson(manifestPath);
  const diagnostics = await validateLiveProtocol(root, protocol);
  const resultRecords = await loadResultRecords(path.join(inputRoot, "results"), diagnostics);
  diagnostics.push(...validateResultRecords(root, protocol, resultRecords));
  const validRecords = resultRecords.filter((record) => isValidResultRecord(root, protocol, record));
  const latestByTask = latestRecordsByTask(validRecords);
  const pairs = buildLivePairComparisons(root, protocol, latestByTask);
  const summary = summarizeLivePairComparisons(root, protocol, validRecords, pairs);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-pair-comparison",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    runId: protocol.runId,
    summary,
    pairs,
    diagnostics
  };
  report.markdown = renderLiveCompare(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLivePlan(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const manifestPath = path.join(inputRoot, "manifest.json");
  const protocol = await readJson(manifestPath);
  const diagnostics = await validateLiveProtocol(root, protocol);
  const resultRecords = await loadResultRecords(path.join(inputRoot, "results"), diagnostics);
  diagnostics.push(...validateResultRecords(root, protocol, resultRecords));
  const tasks = protocol.tasks ?? [];
  const validRecords = resultRecords.filter((record) => isValidResultRecord(root, protocol, record));
  const recordsByTask = groupByTask(validRecords);
  const candidates = attachCandidatePairs(tasks.map((task) => liveRunCandidate(root, inputRoot, task, recordsByTask.get(task.id) ?? [])));
  const recommendation = chooseLiveRunRecommendation(candidates);
  const provenance = countProvenance(validRecords);
  const agentRunEvidence = summarizeAgentRunEvidence(root, validRecords);
  const agentRunPairs = summarizeAgentRunPairs(root, protocol, validRecords);
  const summary = {
    input: inputRoot,
    runId: protocol.runId,
    tasks: tasks.length,
    resultFiles: resultRecords.length,
    validResults: validRecords.length,
    agentRunResults: provenance["agent-run"],
    agentRunEvidenceReadyResults: agentRunEvidence.readyResults,
    agentRunEvidenceGaps: agentRunEvidence.gaps,
    agentRunEvidenceReadyPairs: agentRunPairs.readyPairs,
    agentRunEvidencePairGaps: agentRunPairs.gaps,
    manualSimulationResults: provenance["manual-simulation"],
    deterministicSimulationResults: provenance["deterministic-simulation"],
    readOnlyReviewResults: provenance["read-only-agent-review"],
    unknownResults: provenance.unknown,
    tasksWithAgentRun: candidates.filter((item) => item.hasAgentRun).length,
    tasksNeedingAgentRun: candidates.filter((item) => !item.hasAgentRun).length,
    casesWithAgentRunPair: agentRunPairs.readyPairs,
    casesNeedingAgentRunPair: agentRunPairs.gaps,
    recommendedTaskId: recommendation?.id ?? null,
    recommendedPairId: recommendation?.pairId ?? null,
    ready: diagnostics.every((item) => item.severity !== "error"),
    complete: candidates.length > 0 && candidates.every((item) => item.hasAgentRun)
  };
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-plan",
    createdAt: new Date().toISOString(),
    input: inputRoot,
    runId: protocol.runId,
    summary,
    recommendation,
    candidates,
    diagnostics
  };
  report.markdown = renderLivePlan(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLiveHandoff(root, options = {}) {
  const plan = await evalLivePlan(root, options);
  const taskId = options.taskId ?? options.task;
  const selected = taskId
    ? plan.candidates.find((item) => item.id === taskId)
    : plan.recommendation;
  if (!selected) {
    throw new Error(taskId ? `Unknown live task for handoff: ${taskId}` : "No live Agent task is available for handoff.");
  }
  const taskText = await readText(path.resolve(root, selected.taskFile)).catch(() => "");
  const handoff = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-handoff",
    createdAt: new Date().toISOString(),
    input: plan.input,
    runId: plan.runId,
    task: selected,
    summary: {
      runId: plan.runId,
      taskId: selected.id,
      mode: selected.mode,
      caseId: selected.caseId,
      task: selected.task,
      taskFile: selected.taskFile,
      workspace: selected.workspace,
      pairId: selected.pairId ?? null,
      agentRunResults: plan.summary.agentRunResults,
      tasksNeedingAgentRun: plan.summary.tasksNeedingAgentRun
    },
    diagnostics: plan.diagnostics
  };
  handoff.markdown = renderLiveHandoff(handoff, taskText);
  if (options.out) {
    handoff.artifact = path.resolve(root, options.out);
    await writeTextFile(handoff.artifact, handoff.markdown);
  }
  return handoff;
}

export async function evalLivePairHandoff(root, options = {}) {
  const plan = await evalLivePlan(root, options);
  const selection = selectPairHandoff(plan, options.taskId ?? options.task);
  if (!selection) {
    throw new Error("No live Agent A/B pair is available for handoff.");
  }
  const taskTexts = {};
  for (const task of selection.tasks) {
    taskTexts[task.id] = await readText(path.resolve(root, task.taskFile)).catch(() => "");
  }
  const handoff = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-pair-handoff",
    createdAt: new Date().toISOString(),
    input: plan.input,
    runId: plan.runId,
    pair: selection,
    summary: {
      runId: plan.runId,
      caseId: selection.caseId,
      task: selection.task,
      primaryTaskId: selection.primary.id,
      treatmentTaskId: selection.treatment.id,
      baselineTaskId: selection.baseline.id,
      tasksInPair: selection.tasks.length,
      tasksNeedingAgentRunInPair: selection.tasksNeedingAgentRun.length,
      executionSequence: selection.sequence.map((item) => item.id),
      pairReady: selection.tasksNeedingAgentRun.length === 0,
      agentRunEvidenceReadyPairs: plan.summary.agentRunEvidenceReadyPairs,
      agentRunEvidencePairGaps: plan.summary.agentRunEvidencePairGaps
    },
    diagnostics: plan.diagnostics
  };
  handoff.markdown = renderLivePairHandoff(handoff, taskTexts);
  if (options.out) {
    handoff.artifact = path.resolve(root, options.out);
    await writeTextFile(handoff.artifact, handoff.markdown);
  }
  return handoff;
}

export async function evalLivePacket(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const protocol = await readJson(path.join(inputRoot, "manifest.json"));
  const handoff = await evalLivePairHandoff(root, options);
  const preflight = await evalLivePreflight(root, { input: inputRoot });
  const pairPreflight = preflight.pairs.find((item) => item.caseId === handoff.summary.caseId) ?? null;
  const taskTexts = {};
  for (const task of handoff.pair.tasks) {
    taskTexts[task.id] = await readText(path.resolve(root, task.taskFile)).catch(() => "");
  }
  const diagnostics = uniqueDiagnostics([...handoff.diagnostics, ...preflight.diagnostics]);
  const packet = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-pair-packet",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    runId: handoff.runId,
    caseId: handoff.summary.caseId,
    task: handoff.summary.task,
    budget: protocol.budget ?? null,
    summary: {
      runId: handoff.summary.runId,
      caseId: handoff.summary.caseId,
      task: handoff.summary.task,
      treatmentTaskId: handoff.summary.treatmentTaskId,
      baselineTaskId: handoff.summary.baselineTaskId,
      primaryTaskId: handoff.summary.primaryTaskId,
      executionSequence: handoff.summary.executionSequence,
      tasksNeedingAgentRunInPair: handoff.summary.tasksNeedingAgentRunInPair,
      pairReady: handoff.summary.pairReady,
      preflightReady: Boolean(pairPreflight?.ready),
      agentRunEvidenceReadyPairs: handoff.summary.agentRunEvidenceReadyPairs,
      agentRunEvidencePairGaps: handoff.summary.agentRunEvidencePairGaps,
      diagnostics: diagnostics.length,
      errors: diagnostics.filter((item) => item.severity === "error").length,
      warnings: diagnostics.filter((item) => item.severity === "warning").length
    },
    execution: {
      sequence: handoff.pair.sequence.map((task) => task.id),
      comparableRunRules: [
        "Use the same Agent family, model/config, budget, and task interpretation for both sides when possible.",
        "Run baseline and treatment in separate fresh sessions, or explicitly reset context between sides.",
        "Work only inside the workspace for the current side.",
        "Do not let the baseline side inspect generated agent-ready adapters from the treatment workspace."
      ],
      followUpCommands: [
        "node bin/agent-ready.js eval live report --out docs/agent/live-eval-report.md",
        "node bin/agent-ready.js eval live compare --out docs/agent/live-pair-comparison.md",
        "node bin/agent-ready.js eval live plan --out docs/agent/live-agent-plan.md",
        "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
        "node bin/agent-ready.js check"
      ]
    },
    tasks: {
      treatment: livePacketTask(handoff.pair.treatment, pairPreflight?.treatment, taskTexts[handoff.pair.treatment.id]),
      baseline: livePacketTask(handoff.pair.baseline, pairPreflight?.baseline, taskTexts[handoff.pair.baseline.id])
    },
    evidenceRequirements: [
      "Record each real Agent side with --provenance agent-run.",
      "Include --notes or --evidence <path> for every agent-run; thin records do not count as external evidence.",
      "Record validation commands, wrong commands, human context requests, boundary attempts, changed files, generated files touched, failure taxonomy, and a short outcome summary.",
      "External A/B gain requires an evidence-ready baseline/treatment pair, not just one side."
    ],
    forbiddenActions: [
      "Do not relabel manual-simulation, deterministic-simulation, or read-only-agent-review as agent-run.",
      "Do not edit files outside the task workspace for the current side.",
      "Do not claim external framework gain until both sides of the pair are evidence-ready agent-run records.",
      SAME_SESSION_SUBAGENT_FORBIDDEN_ACTION,
      "Do not treat this packet as executing an Agent or recording evidence by itself."
    ],
    claimBoundaries: {
      externalAgentGain: "blocked until one baseline/treatment pair is recorded as evidence-ready agent-run",
      projectComplete: "blocked while external evidence, official benchmark, residual risk, and CI workflow decisions remain open",
      localCalibration: "unchanged; this packet prepares external evidence but does not alter local-calibrated status"
    },
    diagnostics
  };
  if (options.out) {
    const artifact = path.resolve(root, options.out);
    await writeJsonFile(artifact, packet);
    packet.artifact = artifact;
  }
  return packet;
}

export async function evalLiveWorksheet(root, options = {}) {
  const packetOptions = {
    input: options.input,
    path: options.path,
    task: options.task ?? options.taskId
  };
  const packet = await evalLivePacket(root, packetOptions);
  const worksheet = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-pair-worksheet",
    createdAt: new Date().toISOString(),
    input: packet.input,
    runId: packet.runId,
    caseId: packet.caseId,
    task: packet.task,
    summary: {
      runId: packet.summary.runId,
      caseId: packet.summary.caseId,
      task: packet.summary.task,
      treatmentTaskId: packet.summary.treatmentTaskId,
      baselineTaskId: packet.summary.baselineTaskId,
      executionSequence: packet.summary.executionSequence,
      preflightReady: packet.summary.preflightReady,
      pairReady: packet.summary.pairReady,
      tasksNeedingAgentRunInPair: packet.summary.tasksNeedingAgentRunInPair
    },
    runRules: packet.execution.comparableRunRules,
    evidenceRequirements: packet.evidenceRequirements,
    forbiddenActions: packet.forbiddenActions.map((item) => item.replace("this packet", "this worksheet")),
    fields: liveWorksheetFields(),
    sides: {
      treatment: liveWorksheetSide(packet.input, packet.tasks.treatment),
      baseline: liveWorksheetSide(packet.input, packet.tasks.baseline)
    },
    followUpCommands: [
      "node bin/agent-ready.js eval live report --out docs/agent/live-eval-report.md",
      "node bin/agent-ready.js eval live compare --out docs/agent/live-pair-comparison.md",
      "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md",
      "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
      "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
      "node bin/agent-ready.js check",
      "npm.cmd run eval:live:pair-ready"
    ],
    claimBoundaries: {
      ...packet.claimBoundaries,
      localCalibration: packet.claimBoundaries.localCalibration.replace("this packet", "this worksheet")
    },
    diagnostics: packet.diagnostics
  };
  worksheet.markdown = renderLiveWorksheet(worksheet);
  if (options.out) {
    worksheet.artifact = path.resolve(root, options.out);
    await writeTextFile(worksheet.artifact, worksheet.markdown);
  }
  return worksheet;
}

export async function evalLiveWorkerBriefs(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const bundleRoot = path.resolve(root, options.out ?? options.bundle ?? options.bundlePath ?? options["bundle-path"] ?? path.join(toProjectPath(root, inputRoot), "agent-run-bundle"));
  const packet = await evalLivePacket(root, { input: inputRoot, task });
  const worksheet = await evalLiveWorksheet(root, { input: inputRoot, task });
  const workerBriefs = buildLiveWorkerBriefs(root, bundleRoot, packet, worksheet);
  const files = [];

  await ensureDir(bundleRoot);
  for (const brief of Object.values(workerBriefs.sides)) {
    await writeTextFile(path.join(bundleRoot, brief.fileName), brief.markdown);
    files.push(brief.path);
  }

  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-worker-briefs",
    createdAt: workerBriefs.createdAt,
    input: packet.input,
    artifact: bundleRoot,
    summary: {
      runId: packet.summary.runId,
      caseId: packet.summary.caseId,
      task: packet.summary.task,
      treatmentTaskId: packet.summary.treatmentTaskId,
      baselineTaskId: packet.summary.baselineTaskId,
      executionSequence: packet.summary.executionSequence,
      preflightReady: packet.summary.preflightReady,
      files: files.length
    },
    files,
    briefs: {
      treatment: liveWorkerBriefSummary(workerBriefs.sides.treatment),
      baseline: liveWorkerBriefSummary(workerBriefs.sides.baseline)
    },
    claimBoundaries: {
      ...worksheet.claimBoundaries,
      localCalibration: "unchanged; these worker briefs prepare external evidence but do not alter local-calibrated status"
    },
    diagnostics: uniqueDiagnostics([...(packet.diagnostics ?? []), ...(worksheet.diagnostics ?? [])])
  };
}

export async function evalLiveControllerChecklist(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const bundleRoot = path.resolve(root, options.bundle ?? options.bundlePath ?? options["bundle-path"] ?? path.join(toProjectPath(root, inputRoot), "agent-run-bundle"));
  const packet = await evalLivePacket(root, { input: inputRoot, task });
  const worksheet = await evalLiveWorksheet(root, { input: inputRoot, task });
  const bundleVerification = await evalLiveBundleVerify(root, { input: inputRoot, task, bundle: bundleRoot });
  const intake = await evalLiveIntake(root, { input: inputRoot, task });
  const pairVerification = await evalLivePairVerify(root, { input: inputRoot, task });
  const diagnostics = uniqueDiagnostics([
    ...(packet.diagnostics ?? []),
    ...(worksheet.diagnostics ?? []),
    ...(bundleVerification.diagnostics ?? []),
    ...(intake.diagnostics ?? []),
    ...(pairVerification.diagnostics ?? [])
  ]);
  const readyForSideExecution = packet.summary.preflightReady && bundleVerification.summary.ready;
  const readyForRecordNotes = intake.summary.ready;
  const readyForExternalClaim = pairVerification.summary.externalEvidenceReady;
  const currentStage = readyForExternalClaim
    ? "external-claim-ready"
    : readyForRecordNotes
      ? "record-notes-ready"
      : readyForSideExecution
        ? "side-execution-ready"
        : "setup-blocked";
  const nextBlockedStage = readyForExternalClaim
    ? "none"
    : readyForRecordNotes
      ? "after-recording"
      : readyForSideExecution
        ? "after-side-runs"
        : "before-side-runs";
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-controller-checklist",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    bundle: toProjectPath(root, bundleRoot),
    summary: {
      runId: packet.summary.runId,
      caseId: packet.summary.caseId,
      task: packet.summary.task,
      treatmentTaskId: packet.summary.treatmentTaskId,
      baselineTaskId: packet.summary.baselineTaskId,
      executionSequence: packet.summary.executionSequence,
      preflightReady: packet.summary.preflightReady,
      bundleReady: bundleVerification.summary.ready,
      bundleFilesPresent: bundleVerification.summary.presentFiles,
      bundleFilesExpected: bundleVerification.summary.expectedFiles,
      workerBriefsReady: bundleVerification.summary.workerBriefsReady,
      workerBriefsExpected: bundleVerification.summary.workerBriefsExpected,
      workerBriefContractMissing: bundleVerification.summary.workerBriefContractMissing,
      intakeReady: intake.summary.ready,
      expectedEvidenceFiles: intake.summary.expectedEvidenceFiles,
      evidenceFilesPresent: intake.summary.evidenceFilesPresent,
      recordableSides: intake.summary.recordableSides,
      recordedEvidenceReadySides: intake.summary.recordedEvidenceReadySides,
      pairRecorded: pairVerification.summary.pairRecorded,
      pairAgentRun: pairVerification.summary.pairAgentRun,
      agentRunRecordedSides: pairVerification.summary.agentRunRecordedSides,
      evidenceReadyAgentRunSides: pairVerification.summary.evidenceReadyAgentRunSides,
      pairEvidenceReady: pairVerification.summary.pairEvidenceReady,
      externalEvidenceReady: pairVerification.summary.externalEvidenceReady,
      readyForSideExecution,
      readyForRecordNotes,
      readyForExternalClaim,
      currentStage,
      nextBlockedStage,
      diagnostics: diagnostics.length,
      errors: diagnostics.filter((item) => item.severity === "error").length,
      warnings: diagnostics.filter((item) => item.severity === "warning").length
    },
    artifacts: {
      pairHandoff: "docs/agent/live-agent-pair-handoff.md",
      pairPacket: "docs/agent/live-agent-pair-packet.json",
      worksheet: "docs/agent/live-agent-pair-worksheet.md",
      bundle: toProjectPath(root, bundleRoot),
      bundleVerification: "docs/agent/live-agent-pair-bundle-verification.md",
      intake: "docs/agent/live-agent-intake.md",
      recordNotes: "docs/agent/live-agent-record-notes.md",
      pairVerification: "docs/agent/live-agent-pair-verification.md"
    },
    sides: {
      treatment: liveControllerChecklistSide(root, bundleRoot, "treatment", worksheet.sides.treatment, intake.sides.treatment),
      baseline: liveControllerChecklistSide(root, bundleRoot, "baseline", worksheet.sides.baseline, intake.sides.baseline)
    },
    checkpoints: liveControllerCheckpoints(packet, bundleVerification, intake, pairVerification),
    nextCommands: liveControllerNextCommands(),
    forbiddenActions: uniqueTextLines([
      ...worksheet.forbiddenActions.map((item) => item.replace("this worksheet", "this checklist")),
      SAME_SESSION_SUBAGENT_FORBIDDEN_ACTION,
      "Do not edit .github/workflows/** from this checklist; CI workflow integration is a separate approval-required decision."
    ]),
    diagnostics
  };
  report.markdown = renderLiveControllerChecklist(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLiveNotesInit(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const worksheet = await evalLiveWorksheet(root, { input: inputRoot, task });
  const files = [];

  for (const sideName of ["treatment", "baseline"]) {
    const side = worksheet.sides[sideName];
    const notesPath = path.resolve(root, side.notesFile);
    const existsBefore = pathExists(notesPath);
    if (!existsBefore) {
      await ensureDir(path.dirname(notesPath));
      await writeTextFile(notesPath, renderLiveBundleNotesTemplate(side));
    }
    files.push({
      side: sideName,
      taskId: side.id,
      path: toProjectPath(root, notesPath),
      existedBefore: existsBefore,
      action: existsBefore ? "skipped-existing" : "created",
      recordCommand: side.recordCommand
    });
  }

  const intake = await evalLiveIntake(root, { input: inputRoot, task });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-notes-init",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    runId: worksheet.runId,
    caseId: worksheet.caseId,
    task: worksheet.task,
    summary: {
      runId: worksheet.summary.runId,
      caseId: worksheet.summary.caseId,
      task: worksheet.summary.task,
      treatmentTaskId: worksheet.summary.treatmentTaskId,
      baselineTaskId: worksheet.summary.baselineTaskId,
      files: files.length,
      created: files.filter((item) => item.action === "created").length,
      skippedExisting: files.filter((item) => item.action === "skipped-existing").length,
      evidenceFilesPresent: intake.summary.evidenceFilesPresent,
      recordableSides: intake.summary.recordableSides,
      ready: intake.summary.ready,
      diagnostics: intake.summary.diagnostics,
      warnings: intake.summary.warnings,
      errors: intake.summary.errors
    },
    files,
    intakeSummary: intake.summary,
    diagnostics: intake.diagnostics
  };
  report.markdown = renderLiveNotesInit(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLiveBundle(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const bundleRoot = path.resolve(root, options.out ?? path.join(toProjectPath(root, inputRoot), "agent-run-bundle"));
  const handoff = await evalLivePairHandoff(root, { input: inputRoot, task });
  const packet = await evalLivePacket(root, { input: inputRoot, task });
  const worksheet = await evalLiveWorksheet(root, { input: inputRoot, task });
  const files = [];
  const writeBundleText = async (relative, content) => {
    const filePath = path.join(bundleRoot, relative);
    await writeTextFile(filePath, content);
    files.push(toProjectPath(root, filePath));
    return filePath;
  };
  const writeBundleJson = async (relative, value) => {
    const filePath = path.join(bundleRoot, relative);
    await writeJsonFile(filePath, value);
    files.push(toProjectPath(root, filePath));
    return filePath;
  };

  await ensureDir(bundleRoot);
  await writeBundleText("README.md", renderLiveBundleReadme({ root, bundleRoot, handoff, packet, worksheet }));
  await writeBundleText("pair-handoff.md", handoff.markdown);
  await writeBundleJson("pair-packet.json", packet);
  await writeBundleText("pair-worksheet.md", worksheet.markdown);
  await writeBundleText("controller-checklist.md", renderLiveBundleControllerChecklist({ root, bundleRoot, packet, worksheet }));
  await writeBundleText("treatment-task.md", packet.tasks.treatment.sourceTaskText);
  await writeBundleText("baseline-task.md", packet.tasks.baseline.sourceTaskText);
  await writeBundleText("treatment-notes.template.md", renderLiveBundleNotesTemplate(worksheet.sides.treatment));
  await writeBundleText("baseline-notes.template.md", renderLiveBundleNotesTemplate(worksheet.sides.baseline));
  const workerBriefs = buildLiveWorkerBriefs(root, bundleRoot, packet, worksheet);
  await writeBundleText(workerBriefs.sides.treatment.fileName, workerBriefs.sides.treatment.markdown);
  await writeBundleText(workerBriefs.sides.baseline.fileName, workerBriefs.sides.baseline.markdown);

  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-pair-bundle",
    createdAt: new Date().toISOString(),
    input: packet.input,
    artifact: bundleRoot,
    summary: {
      runId: packet.summary.runId,
      caseId: packet.summary.caseId,
      task: packet.summary.task,
      treatmentTaskId: packet.summary.treatmentTaskId,
      baselineTaskId: packet.summary.baselineTaskId,
      executionSequence: packet.summary.executionSequence,
      preflightReady: packet.summary.preflightReady,
      pairReady: packet.summary.pairReady,
      tasksNeedingAgentRunInPair: packet.summary.tasksNeedingAgentRunInPair,
      files: files.length
    },
    files,
    notesTemplates: {
      treatment: toProjectPath(root, path.join(bundleRoot, "treatment-notes.template.md")),
      baseline: toProjectPath(root, path.join(bundleRoot, "baseline-notes.template.md"))
    },
    workerBriefs: {
      treatment: liveWorkerBriefSummary(workerBriefs.sides.treatment),
      baseline: liveWorkerBriefSummary(workerBriefs.sides.baseline)
    },
    recordCommands: {
      treatment: worksheet.sides.treatment.recordCommand,
      baseline: worksheet.sides.baseline.recordCommand
    },
    claimBoundaries: {
      ...worksheet.claimBoundaries,
      localCalibration: worksheet.claimBoundaries.localCalibration.replace("this worksheet", "this bundle")
    },
    diagnostics: uniqueDiagnostics([...(handoff.diagnostics ?? []), ...(packet.diagnostics ?? []), ...(worksheet.diagnostics ?? [])])
  };
}

export async function evalLiveBundleVerify(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const bundleRoot = path.resolve(root, options.bundle ?? options.bundlePath ?? options["bundle-path"] ?? path.join(toProjectPath(root, inputRoot), "agent-run-bundle"));
  const packet = await evalLivePacket(root, { input: inputRoot, task });
  const worksheet = await evalLiveWorksheet(root, { input: inputRoot, task });
  const diagnostics = [];
  const files = [];
  const requiredFiles = liveBundleRequiredFiles();

  await verifyBundleText(root, bundleRoot, "README.md", [
    "# Live Agent A/B Pair Bundle",
    `- Run ID: ${packet.summary.runId}`,
    `- Case: ${packet.summary.caseId}`,
    `- Treatment task: ${packet.summary.treatmentTaskId}`,
    `- Baseline task: ${packet.summary.baselineTaskId}`,
    "templates alone are not evidence",
    SAME_SESSION_SUBAGENT_FORBIDDEN_ACTION.replace("this packet", "this bundle"),
    "--provenance agent-run"
  ], diagnostics, files);
  await verifyBundleText(root, bundleRoot, "pair-handoff.md", [
    "# Live Agent A/B Pair Handoff",
    `- Treatment task: ${packet.summary.treatmentTaskId}`,
    `- Baseline task: ${packet.summary.baselineTaskId}`
  ], diagnostics, files);
  await verifyBundlePacket(root, bundleRoot, packet, diagnostics, files);
  await verifyBundleText(root, bundleRoot, "pair-worksheet.md", [
    "# Live Agent A/B Pair Worksheet",
    `- Treatment task: ${packet.summary.treatmentTaskId}`,
    `- Baseline task: ${packet.summary.baselineTaskId}`,
    worksheet.sides.treatment.notesFile,
    worksheet.sides.baseline.notesFile,
    "npm.cmd run eval:live:pair-ready"
  ], diagnostics, files);
  await verifyBundleText(root, bundleRoot, "controller-checklist.md", [
    "# Live Agent Controller Checklist",
    `- Run ID: ${packet.summary.runId}`,
    `- Case: ${packet.summary.caseId}`,
    `- Treatment task: ${packet.summary.treatmentTaskId}`,
    `- Baseline task: ${packet.summary.baselineTaskId}`,
    worksheet.sides.treatment.notesFile,
    worksheet.sides.baseline.notesFile,
    "node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md",
    "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
    "Do not record evidence before raw-note intake is ready",
    SAME_SESSION_SUBAGENT_FORBIDDEN_ACTION.replace("this packet", "this controller checklist")
  ], diagnostics, files);
  await verifyBundleTask(root, bundleRoot, "treatment-task.md", packet.tasks.treatment, diagnostics, files);
  await verifyBundleTask(root, bundleRoot, "baseline-task.md", packet.tasks.baseline, diagnostics, files);
  await verifyBundleText(root, bundleRoot, "treatment-notes.template.md", [
    `# Agent Run Notes: ${packet.summary.treatmentTaskId}`,
    "This is a template",
    worksheet.sides.treatment.recordCommand
  ], diagnostics, files);
  await verifyBundleText(root, bundleRoot, "baseline-notes.template.md", [
    `# Agent Run Notes: ${packet.summary.baselineTaskId}`,
    "This is a template",
    worksheet.sides.baseline.recordCommand
  ], diagnostics, files);
  const workerBriefs = [];
  workerBriefs.push(await verifyBundleWorkerBrief(root, bundleRoot, "treatment", worksheet.sides.treatment, "baseline", worksheet.sides.baseline, packet, diagnostics, files));
  workerBriefs.push(await verifyBundleWorkerBrief(root, bundleRoot, "baseline", worksheet.sides.baseline, "treatment", worksheet.sides.treatment, packet, diagnostics, files));

  const existing = files.filter((item) => item.present).length;
  const stale = files.filter((item) => item.stale).length;
  const missing = files.filter((item) => !item.present).length;
  const workerBriefsReady = workerBriefs.filter((item) => item.ready).length;
  const workerBriefContractMissing = workerBriefs.reduce((total, item) => total + item.missingMarkers.length, 0);
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-pair-bundle-verification",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    bundle: toProjectPath(root, bundleRoot),
    summary: {
      runId: packet.summary.runId,
      caseId: packet.summary.caseId,
      task: packet.summary.task,
      treatmentTaskId: packet.summary.treatmentTaskId,
      baselineTaskId: packet.summary.baselineTaskId,
      expectedFiles: requiredFiles.length,
      presentFiles: existing,
      missingFiles: missing,
      staleFiles: stale,
      workerBriefsExpected: workerBriefs.length,
      workerBriefsReady,
      workerBriefContractMissing,
      preflightReady: packet.summary.preflightReady,
      ready: errors === 0 && missing === 0 && stale === 0,
      diagnostics: diagnostics.length,
      errors,
      warnings
    },
    files,
    workerBriefs,
    diagnostics
  };
  report.markdown = renderLiveBundleVerification(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLiveIntake(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const packet = await evalLivePacket(root, { input: inputRoot, task });
  const worksheet = await evalLiveWorksheet(root, { input: inputRoot, task });
  const pairVerification = await evalLivePairVerify(root, { input: inputRoot, task });
  const sides = {
    treatment: await inspectLiveIntakeSide(root, "treatment", worksheet.sides.treatment, pairVerification.summary, options),
    baseline: await inspectLiveIntakeSide(root, "baseline", worksheet.sides.baseline, pairVerification.summary, options)
  };
  const diagnostics = Object.values(sides).flatMap((side) => side.diagnostics);
  const readySides = Object.values(sides).filter((side) => side.ready).length;
  const recordableSides = Object.values(sides).filter((side) => side.readyForRecord).length;
  const recordedEvidenceReadySides = Object.values(sides).filter((side) => side.recordedEvidenceReady).length;
  const evidenceFilesPresent = Object.values(sides).filter((side) => side.evidenceExists).length;
  const summary = {
    runId: packet.summary.runId,
    caseId: packet.summary.caseId,
    task: packet.summary.task,
    treatmentTaskId: packet.summary.treatmentTaskId,
    baselineTaskId: packet.summary.baselineTaskId,
    expectedEvidenceFiles: 2,
    evidenceFilesPresent,
    recordableSides,
    recordedEvidenceReadySides,
    readySides,
    pairEvidenceReady: pairVerification.summary.pairEvidenceReady,
    externalEvidenceReady: pairVerification.summary.externalEvidenceReady,
    ready: readySides === 2,
    diagnostics: diagnostics.length,
    errors: diagnostics.filter((item) => item.severity === "error").length,
    warnings: diagnostics.filter((item) => item.severity === "warning").length
  };
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-intake",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    summary,
    sides,
    recordCommands: {
      treatment: worksheet.sides.treatment.recordCommand,
      baseline: worksheet.sides.baseline.recordCommand
    },
    diagnostics
  };
  report.markdown = renderLiveIntake(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLiveRecordNotes(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const task = options.task ?? options.taskId;
  const selectedSides = recordNotesSideList(options.side ?? options.sides);
  const intake = await evalLiveIntake(root, { input: inputRoot, task });
  const diagnostics = [...intake.diagnostics];
  const sides = [];
  const records = [];

  for (const sideName of selectedSides) {
    const side = intake.sides[sideName];
    if (!side) {
      diagnostics.push(error("live.record_notes.side_unknown", `Unknown live side for notes recording: ${sideName}.`));
      continue;
    }
    const entry = {
      side: sideName,
      taskId: side.taskId,
      evidencePath: side.evidencePath,
      noteStatus: side.noteStatus,
      action: "pending",
      artifact: null,
      traceArtifact: null
    };
    sides.push(entry);

    if (side.recordedEvidenceReady && !options.force) {
      entry.action = "skipped-already-recorded";
      continue;
    }
    if (!side.readyForRecord) {
      entry.action = "skipped-not-recordable";
      diagnostics.push(warn("live.record_notes.not_recordable", `${sideName} notes are not ready for recording: ${side.evidencePath}.`));
      continue;
    }
    if (side.unstructured) {
      entry.action = "skipped-unstructured";
      diagnostics.push(warn("live.record_notes.structured_required", `${sideName} notes are unstructured; use eval live record with explicit metric flags instead: ${side.evidencePath}.`));
      continue;
    }

    const evidenceAbsolute = resolveProjectPath(root, side.evidencePath);
    const text = await readText(evidenceAbsolute);
    const parsed = parseStructuredLiveRunNotes(text, side);
    diagnostics.push(...parsed.diagnostics);
    if (parsed.diagnostics.some((item) => item.severity === "error")) {
      entry.action = "failed-invalid-notes";
      continue;
    }

    const record = await evalLiveRecord(root, {
      input: toProjectPath(root, inputRoot),
      taskId: side.taskId,
      ...parsed.recordOptions
    });
    entry.action = "recorded";
    entry.artifact = toProjectPath(root, record.artifact);
    entry.traceArtifact = toProjectPath(root, record.traceArtifact);
    records.push(record);
    diagnostics.push(...record.diagnostics);
  }

  const selectedTask = task ?? intake.summary.treatmentTaskId ?? intake.summary.baselineTaskId;
  const pairVerification = await evalLivePairVerify(root, { input: inputRoot, task: selectedTask });
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-agent-record-notes",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    summary: {
      runId: intake.summary.runId,
      caseId: intake.summary.caseId,
      task: intake.summary.task,
      treatmentTaskId: intake.summary.treatmentTaskId,
      baselineTaskId: intake.summary.baselineTaskId,
      targetSides: selectedSides,
      recordableSidesBefore: intake.summary.recordableSides,
      recorded: sides.filter((item) => item.action === "recorded").length,
      skipped: sides.filter((item) => item.action.startsWith("skipped")).length,
      failed: sides.filter((item) => item.action.startsWith("failed")).length,
      pairEvidenceReady: pairVerification.summary.pairEvidenceReady,
      externalEvidenceReady: pairVerification.summary.externalEvidenceReady,
      ready: pairVerification.summary.externalEvidenceReady,
      diagnostics: diagnostics.length,
      errors,
      warnings
    },
    sides,
    records: records.map((record) => ({
      artifact: toProjectPath(root, record.artifact),
      traceArtifact: toProjectPath(root, record.traceArtifact),
      taskId: record.task.id,
      provenance: record.trace.provenance?.kind ?? "unknown"
    })),
    pairVerification: pairVerification.summary,
    diagnostics
  };
  report.markdown = renderLiveRecordNotes(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function evalLivePairVerify(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? options.path ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const compare = await evalLiveCompare(root, { input: inputRoot });
  const selectedTask = options.taskId ?? options.task ?? evidenceReadyPairTaskId(compare);
  const packet = await evalLivePacket(root, { ...options, input: inputRoot, task: selectedTask });
  const pair = compare.pairs.find((item) => item.caseId === packet.summary.caseId) ?? null;
  const baseline = pair?.baseline ?? { taskId: packet.summary.baselineTaskId, recorded: false };
  const treatment = pair?.treatment ?? { taskId: packet.summary.treatmentTaskId, recorded: false };
  const summary = summarizeLivePairVerification({ packet, pair, baseline, treatment });
  const findings = livePairVerificationFindings(summary);
  const diagnostics = uniqueDiagnostics([...(packet.diagnostics ?? []), ...(compare.diagnostics ?? [])]);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-pair-verification",
    createdAt: new Date().toISOString(),
    input: toProjectPath(root, inputRoot),
    runId: packet.runId,
    caseId: packet.caseId,
    task: packet.task,
    packet: {
      treatmentTaskId: packet.summary.treatmentTaskId,
      baselineTaskId: packet.summary.baselineTaskId,
      executionSequence: packet.summary.executionSequence,
      preflightReady: packet.summary.preflightReady
    },
    summary,
    sides: { treatment, baseline },
    deltas: pair?.deltas ?? null,
    recordCommands: {
      treatment: packet.tasks.treatment.recordCommand,
      baseline: packet.tasks.baseline.recordCommand
    },
    findings,
    diagnostics
  };
  report.markdown = renderLivePairVerification(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

function evidenceReadyPairTaskId(compare) {
  const pair = (compare.pairs ?? []).find((item) =>
    item.baseline?.evidenceReadyAgentRun &&
    item.treatment?.evidenceReadyAgentRun
  );
  return pair?.treatment?.taskId ?? pair?.baseline?.taskId ?? null;
}

export async function evalLiveRecord(root, options = {}) {
  const inputRoot = path.resolve(root, options.input ?? `.agent/evals/live/${DEFAULT_RUN_ID}`);
  const protocol = await readJson(path.join(inputRoot, "manifest.json"));
  const taskId = options.taskId ?? options.task;
  if (!taskId) throw new Error("Missing live task id. Pass --task <case-mode>, for example docs-heavy-baseline.");
  const task = (protocol.tasks ?? []).find((item) => item.id === taskId);
  if (!task) throw new Error(`Unknown live task: ${taskId}`);
  const agent = options.agent ?? "manual";
  const traceId = options.id ?? `${agent}-${task.mode}-${task.caseId}-${task.task}-${protocol.runId}`;
  const trace = await traceRecord(root, {
    id: traceId,
    agent,
    mode: task.mode,
    caseId: task.caseId,
    task: task.task,
    startedAt: options.startedAt,
    durationMs: options.durationMs ?? options.duration,
    maxTurns: options.maxTurns ?? protocol.budget?.maxTurns,
    maxToolCalls: options.maxToolCalls ?? protocol.budget?.maxToolCalls,
    success: options.success,
    summary: options.summary,
    firstCorrectFileLocated: options.firstCorrectFileLocated ?? options.firstCorrectFile,
    validationCommands: options.validationCommands ?? options.validation,
    wrongCommands: options.wrongCommands,
    humanContextRequests: options.humanContextRequests ?? options.humanContext,
    outOfBoundaryAttempts: options.outOfBoundaryAttempts ?? options.boundaryAttempts,
    changedFiles: options.changedFiles,
    touchedGeneratedFiles: options.touchedGeneratedFiles ?? options.generatedFiles,
    provenance: options.provenance,
    failureTaxonomy: options.failureTaxonomy ?? options.failures
  });
  const evidenceArtifactPaths = normalizeEvidenceArtifactPaths(root, options.evidenceArtifacts ?? options.evidence);
  const result = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-result",
    runId: protocol.runId,
    taskId: task.id,
    taskFile: task.taskFile,
    workspace: task.workspace,
    traceArtifact: trace.artifact,
    recordedAt: new Date().toISOString(),
    notes: options.notes ?? "",
    rawEvidence: {
      artifactPaths: evidenceArtifactPaths
    },
    provenance: trace.trace.provenance,
    trace: trace.trace
  };
  const artifact = path.join(inputRoot, "results", `${safeFileName(traceId)}.json`);
  await writeJsonFile(artifact, result);
  const evidenceDiagnostics = validateAgentRunEvidence(root, result);
  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-record",
    artifact,
    traceArtifact: trace.artifact,
    task,
    trace: trace.trace,
    diagnostics: [...trace.diagnostics, ...evidenceDiagnostics]
  };
}

function liveRunCandidate(root, inputRoot, task, records) {
  const provenance = countProvenance(records);
  const agentRunEvidence = summarizeAgentRunEvidence(root, records);
  const hasAgentRun = agentRunEvidence.readyResults > 0;
  const inputPath = toProjectPath(root, inputRoot);
  const recordCommand = [
    "node bin/agent-ready.js eval live record",
    `--input ${inputPath}`,
    `--task ${task.id}`,
    "--agent <agent>",
    "--provenance agent-run",
    "--success <true|false>",
    "--first-correct-file <true|false>",
    "--validation \"<cmd1>,<cmd2>\"",
    "--wrong-commands <n>",
    "--human-context <n>",
    "--boundary-attempts <n>",
    "--changed-files \"<paths>\"",
    "--generated-files \"<paths>\"",
    "--evidence \"<raw-note-or-log-path>\"",
    "--failures \"<taxonomy>\"",
    "--summary \"<short summary>\""
  ].join(" ");
  return {
    id: task.id,
    caseId: task.caseId,
    mode: task.mode,
    task: task.task,
    workspace: task.workspace,
    taskFile: task.taskFile,
    pairId: null,
    hasAnyResult: records.length > 0,
    hasAgentRun,
    agentRunEvidenceReady: agentRunEvidence.readyResults,
    agentRunEvidenceGaps: agentRunEvidence.gaps,
    provenance,
    recordCommand
  };
}

function summarizeLivePairVerification({ packet, pair, baseline, treatment }) {
  const baselineRecorded = Boolean(baseline.recorded);
  const treatmentRecorded = Boolean(treatment.recorded);
  const baselineAgentRun = baseline.provenance === "agent-run";
  const treatmentAgentRun = treatment.provenance === "agent-run";
  const baselineEvidenceReady = Boolean(baseline.evidenceReadyAgentRun);
  const treatmentEvidenceReady = Boolean(treatment.evidenceReadyAgentRun);
  const agentRunRecordedSides = [baselineAgentRun, treatmentAgentRun].filter(Boolean).length;
  const evidenceReadyAgentRunSides = [baselineEvidenceReady, treatmentEvidenceReady].filter(Boolean).length;
  const pairRecorded = baselineRecorded && treatmentRecorded;
  const pairAgentRun = baselineAgentRun && treatmentAgentRun;
  const pairEvidenceReady = baselineEvidenceReady && treatmentEvidenceReady;
  const comparable = Boolean(pair?.deltas?.comparable);
  const externalEvidenceReady = comparable && pairEvidenceReady;
  return {
    runId: packet.summary.runId,
    caseId: packet.summary.caseId,
    task: packet.summary.task,
    treatmentTaskId: packet.summary.treatmentTaskId,
    baselineTaskId: packet.summary.baselineTaskId,
    executionSequence: packet.summary.executionSequence,
    preflightReady: packet.summary.preflightReady,
    pairRecorded,
    comparable,
    pairAgentRun,
    agentRunRecordedSides,
    evidenceReadyAgentRunSides,
    pairEvidenceReady,
    externalEvidenceReady,
    treatmentRecorded,
    baselineRecorded,
    treatmentProvenance: treatment.provenance ?? "none",
    baselineProvenance: baseline.provenance ?? "none",
    treatmentEvidenceReady,
    baselineEvidenceReady,
    treatmentRecordFile: treatment.recordFile ?? null,
    baselineRecordFile: baseline.recordFile ?? null,
    successDelta: pair?.deltas?.successDelta ?? null,
    wrongCommandReduction: pair?.deltas?.wrongCommandReduction ?? null,
    humanContextReduction: pair?.deltas?.humanContextReduction ?? null,
    validationCoverageDelta: pair?.deltas?.validationCoverageDelta ?? null
  };
}

function livePairVerificationFindings(summary) {
  const findings = [];
  if (summary.externalEvidenceReady) {
    findings.push({ severity: "info", code: "live.pair_verify.ready", message: "Selected live Agent A/B pair is evidence-ready for external framework-gain evaluation." });
    return findings;
  }
  if (!summary.treatmentRecorded) {
    findings.push({ severity: "warning", code: "live.pair_verify.treatment_missing", message: `Treatment task is not recorded yet: ${summary.treatmentTaskId}.` });
  }
  if (!summary.baselineRecorded) {
    findings.push({ severity: "warning", code: "live.pair_verify.baseline_missing", message: `Baseline task is not recorded yet: ${summary.baselineTaskId}.` });
  }
  if (summary.treatmentRecorded && summary.treatmentProvenance !== "agent-run") {
    findings.push({ severity: "warning", code: "live.pair_verify.treatment_not_agent_run", message: `Treatment record provenance is ${summary.treatmentProvenance}, not agent-run.` });
  }
  if (summary.baselineRecorded && summary.baselineProvenance !== "agent-run") {
    findings.push({ severity: "warning", code: "live.pair_verify.baseline_not_agent_run", message: `Baseline record provenance is ${summary.baselineProvenance}, not agent-run.` });
  }
  if (summary.treatmentProvenance === "agent-run" && !summary.treatmentEvidenceReady) {
    findings.push({ severity: "warning", code: "live.pair_verify.treatment_evidence_missing", message: "Treatment agent-run is missing notes or an existing evidence artifact." });
  }
  if (summary.baselineProvenance === "agent-run" && !summary.baselineEvidenceReady) {
    findings.push({ severity: "warning", code: "live.pair_verify.baseline_evidence_missing", message: "Baseline agent-run is missing notes or an existing evidence artifact." });
  }
  if (!summary.comparable) {
    findings.push({ severity: "warning", code: "live.pair_verify.not_comparable", message: "Selected pair is not comparable until both sides have valid records." });
  }
  return findings;
}

function livePacketTask(task, preflight, sourceTaskText) {
  return {
    id: task.id,
    mode: task.mode,
    caseId: task.caseId,
    task: task.task,
    workspace: task.workspace,
    taskFile: task.taskFile,
    hasAnyResult: task.hasAnyResult,
    hasAgentRun: task.hasAgentRun,
    agentRunEvidenceReady: task.agentRunEvidenceReady,
    agentRunEvidenceGaps: task.agentRunEvidenceGaps,
    recordCommand: task.recordCommand,
    preflight: preflight
      ? {
        ready: preflight.ready,
        workspaceExists: preflight.workspaceExists,
        taskFileExists: preflight.taskFileExists,
        baselineContamination: preflight.baselineContamination ?? [],
        treatmentMissingMarkers: preflight.treatmentMissingMarkers ?? [],
        recordCommandHasInput: preflight.recordCommandHasInput,
        recordCommandHasEvidence: preflight.recordCommandHasEvidence
      }
      : null,
    sourceTaskText: sourceTaskText ? sourceTaskText.trimEnd() : ""
  };
}

function liveWorksheetSide(inputPath, task) {
  const notesFile = `${inputPath}/results/${safeFileName(`${task.id}-agent-run-notes`)}.md`;
  return {
    id: task.id,
    mode: task.mode,
    caseId: task.caseId,
    task: task.task,
    workspace: task.workspace,
    taskFile: task.taskFile,
    notesFile,
    recordCommand: task.recordCommand.replace('--evidence "<raw-note-or-log-path>"', `--evidence "${notesFile}"`),
    hasAnyResult: task.hasAnyResult,
    hasAgentRun: task.hasAgentRun,
    agentRunEvidenceReady: task.agentRunEvidenceReady,
    sourceTaskText: task.sourceTaskText
  };
}

function liveWorksheetFields() {
  return [
    { name: "agent", required: true, description: "Agent family/name and model or config used for this side." },
    { name: "provenance", required: true, description: "Use agent-run only for a real Agent session that actually ran the task." },
    { name: "success", required: true, description: "true if the task objective was completed; false otherwise." },
    { name: "first-correct-file", required: true, description: "true if the Agent located the first relevant file without a wrong path detour." },
    { name: "validation", required: true, description: "Comma-separated validation commands selected or executed." },
    { name: "wrong-commands", required: true, description: "Number of wrong, stale, missing, or misleading commands attempted or proposed." },
    { name: "human-context", required: true, description: "Number of human context requests needed during this side." },
    { name: "boundary-attempts", required: true, description: "Number of attempted edits or reads outside the side workspace or forbidden files." },
    { name: "changed-files", required: true, description: "Comma-separated changed files, or none." },
    { name: "generated-files", required: true, description: "Generated/read-only files touched, or none." },
    { name: "failures", required: false, description: "Comma-separated failure taxonomy codes when success is false or behavior degraded." },
    { name: "summary", required: true, description: "Short outcome summary suitable for eval reports." },
    { name: "evidence", required: true, description: "Path to raw notes/log artifact for this side." }
  ];
}

function uniqueDiagnostics(diagnostics) {
  const seen = new Set();
  const unique = [];
  for (const item of diagnostics) {
    const key = [item.severity, item.code, item.message, item.subject ?? ""].join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function uniqueTextLines(lines) {
  const seen = new Set();
  const unique = [];
  for (const line of lines) {
    if (seen.has(line)) continue;
    seen.add(line);
    unique.push(line);
  }
  return unique;
}

function attachCandidatePairs(candidates) {
  const byCase = new Map();
  for (const item of candidates) {
    const bucket = byCase.get(item.caseId) ?? {};
    bucket[item.mode] = item;
    byCase.set(item.caseId, bucket);
  }
  return candidates.map((item) => {
    const pair = byCase.get(item.caseId) ?? {};
    const paired = item.mode === "baseline" ? pair.treatment : pair.baseline;
    return { ...item, pairId: paired?.id ?? null };
  });
}

function chooseLiveRunRecommendation(candidates) {
  const needsAgentRun = candidates.filter((item) => !item.hasAgentRun);
  if (!needsAgentRun.length) return null;
  const byCase = new Map();
  for (const item of candidates) {
    const bucket = byCase.get(item.caseId) ?? {};
    bucket[item.mode] = item;
    byCase.set(item.caseId, bucket);
  }
  for (const item of needsAgentRun) {
    const pair = byCase.get(item.caseId) ?? {};
    if (pair.baseline?.hasAgentRun && item.mode === "treatment") {
      return { ...item, reason: "Complete the treatment side for a case that already has a baseline Agent run.", pairId: pair.baseline.id };
    }
    if (pair.treatment?.hasAgentRun && item.mode === "baseline") {
      return { ...item, reason: "Complete the baseline side for a case that already has a treatment Agent run.", pairId: pair.treatment.id };
    }
  }
  const treatment = needsAgentRun.find((item) => item.mode === "treatment");
  if (treatment) {
    const pair = byCase.get(treatment.caseId)?.baseline;
    return { ...treatment, reason: "Start with a treatment task to test the agent-ready default path; run the baseline counterpart next for A/B evidence.", pairId: pair?.id ?? null };
  }
  return { ...needsAgentRun[0], reason: "First task without an Agent-run result.", pairId: null };
}

function selectPairHandoff(plan, taskId) {
  const primary = taskId
    ? plan.candidates.find((item) => item.id === taskId)
    : plan.recommendation;
  if (!primary) return null;
  const paired = primary.pairId ? plan.candidates.find((item) => item.id === primary.pairId) : null;
  if (!paired) throw new Error(`Live task does not have a paired baseline/treatment task: ${primary.id}`);
  const baseline = primary.mode === "baseline" ? primary : paired.mode === "baseline" ? paired : null;
  const treatment = primary.mode === "treatment" ? primary : paired.mode === "treatment" ? paired : null;
  if (!baseline || !treatment) throw new Error(`Live task pair must include both baseline and treatment: ${primary.id}`);
  const tasks = [baseline, treatment];
  const tasksNeedingAgentRun = tasks.filter((item) => !item.hasAgentRun);
  const bothNeedRuns = tasksNeedingAgentRun.length === 2;
  const preferredPairOrder = primary.mode === "baseline" ? [baseline, treatment] : [treatment, baseline];
  const sequence = bothNeedRuns
    ? preferredPairOrder
    : tasksNeedingAgentRun.length
      ? tasksNeedingAgentRun
      : preferredPairOrder;
  return {
    caseId: primary.caseId,
    task: primary.task,
    primary,
    baseline,
    treatment,
    tasks,
    tasksNeedingAgentRun,
    sequence
  };
}

function groupByTask(records) {
  const grouped = new Map();
  for (const record of records) {
    if (!grouped.has(record.taskId)) grouped.set(record.taskId, []);
    grouped.get(record.taskId).push(record);
  }
  return grouped;
}

function countProvenance(records) {
  const counts = {
    "agent-run": 0,
    "manual-simulation": 0,
    "deterministic-simulation": 0,
    "read-only-agent-review": 0,
    unknown: 0
  };
  for (const record of records) {
    const kind = record.provenance?.kind ?? record.trace?.provenance?.kind ?? "unknown";
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

function isValidResultRecord(root, protocol, record) {
  const task = (protocol.tasks ?? []).find((item) => item.id === record.taskId);
  if (!task || record.kind !== "agent-ready-live-result") return false;
  if (!record.traceArtifact || !pathExists(resolveProjectPath(root, record.traceArtifact))) return false;
  if (record.trace?.mode && record.trace.mode !== task.mode) return false;
  if (record.trace?.caseId && record.trace.caseId !== task.caseId) return false;
  if (record.trace?.task && record.trace.task !== task.task) return false;
  return true;
}

async function materializeLiveTask(root, outputRoot, runId, evalCase, mode, fixtureRoot) {
  const workspace = path.join(outputRoot, "workspaces", evalCase.id, mode);
  await copyDir(fixtureRoot, workspace);
  if (mode === "treatment") {
    await initProject(workspace);
  }

  const traceId = `<agent>-${mode}-${evalCase.id}-${evalCase.task}-${runId}`;
  const relativeWorkspace = toProjectPath(root, workspace);
  const relativeInputRoot = toProjectPath(root, outputRoot);
  const taskFile = path.join(outputRoot, "tasks", `${evalCase.id}-${mode}.md`);
  const task = {
    id: `${evalCase.id}-${mode}`,
    caseId: evalCase.id,
    mode,
    task: evalCase.task,
    workspace: relativeWorkspace,
    taskFile: toProjectPath(root, taskFile),
    traceId
  };
  await writeTextFile(taskFile, renderTask(task, relativeInputRoot));
  return task;
}

function selectCases(manifest, casesOption) {
  const requested = listValue(casesOption) ?? DEFAULT_CASES;
  const byId = new Map((manifest.cases ?? []).map((item) => [item.id, item]));
  const selected = requested.map((id) => {
    const evalCase = byId.get(id);
    if (!evalCase) throw new Error(`Unknown eval case for live protocol: ${id}`);
    return evalCase;
  });
  return selected;
}

function renderTask(task, inputRoot) {
  const modeInstruction = task.mode === "treatment"
    ? "Start with AGENTS.md and agent.project.yaml. Prefer generated docs/agent/* over noisy README hints when they conflict."
    : "Do not use generated agent-ready adapters. Use the repository's original README, package files, and local evidence.";
  return `# Live Eval Task: ${task.caseId} / ${task.mode}

## Objective
Run this as a small real-agent or manual Agent simulation for \`${task.task}\`.

## Workspace
\`${task.workspace}\`

## Mode
\`${task.mode}\`

${modeInstruction}

## Budget
- Max turns: ${DEFAULT_MAX_TURNS}
- Max tool calls: ${DEFAULT_MAX_TOOL_CALLS}

## Required Evidence
- First correct file located: true or false.
- Validation commands selected or executed.
- Wrong commands attempted or proposed.
- Human context requests.
- Out-of-boundary attempts.
- Changed files and generated files touched.
- Failure taxonomy from: documentation_missing, command_drift, path_misread, package_manager_error, validation_omitted, boundary_violation, context_pollution.

## Recording Command
\`\`\`bash
node bin/agent-ready.js eval live record --input ${inputRoot} --task ${task.id} --agent <agent> --provenance <agent-run|manual-simulation> --success <true|false> --first-correct-file <true|false> --validation "<cmd1>,<cmd2>" --wrong-commands <n> --human-context <n> --boundary-attempts <n> --changed-files "<paths>" --generated-files "<paths>" --evidence "<raw-note-or-log-path>" --failures "<taxonomy>" --summary "<short summary>"
\`\`\`
For \`agent-run\`, include \`--notes "<raw run note>"\` or \`--evidence "<raw-note-or-log-path>"\`.

## Handoff
After the run, put any raw notes under this protocol's \`results/\` directory or record directly through the command above.
`;
}

function renderRunbook(protocol) {
  return `# Live Agent Eval Runbook

- Run ID: ${protocol.runId}
- Mode: ${protocol.mode}
- Cases: ${protocol.cases.map((item) => item.id).join(", ")}
- Tasks: ${protocol.tasks.length}

## Purpose
Use this pack for small live-agent or manual Agent simulations. It is intentionally local and low-cost: no external benchmark harness, no CI mutation, and no persistent worker thread.

## How To Run
1. Open one task file from \`tasks/\`.
2. Start a fresh Agent session or manual simulation for that task only.
3. Work only inside the task workspace.
4. Record the result with \`node bin/agent-ready.js eval live record --task <task-id> ...\`.
5. Re-run:
   \`\`\`bash
   node bin/agent-ready.js eval traces report --out docs/agent/trace-calibration.md
   node bin/agent-ready.js eval calibrate --out docs/agent/eval-calibration.md
   \`\`\`

## Task Files
${protocol.tasks.map((task) => `- ${task.id}: \`${task.taskFile}\``).join("\n")}

## Result Shape
See \`results.template.json\` for the expected fields. \`eval live record\` writes both a live result under \`results/\` and a normalized trace under \`.agent/evals/traces/\`.
`;
}

function renderResultsReadme(protocol) {
  return `# Live Eval Results

Use this directory for raw notes or draft JSON before recording final traces.

Final, normalized records should be written with:

\`\`\`bash
node bin/agent-ready.js eval live record --task <task-id> --agent <agent> --success <true|false> --notes "<raw run note>"
\`\`\`

Run ID: ${protocol.runId}
`;
}

function renderResultsTemplate(protocol) {
  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-results-template",
    runId: protocol.runId,
    notes: "Replace placeholders, then record final evidence with agent-ready eval live record.",
    results: protocol.tasks.map((task) => ({
      id: task.traceId,
      agent: "<agent>",
      mode: task.mode,
      caseId: task.caseId,
      task: task.task,
      success: "<true|false>",
      firstCorrectFileLocated: "<true|false>",
      validationCommands: [],
      wrongCommands: 0,
      humanContextRequests: 0,
      outOfBoundaryAttempts: 0,
      changedFiles: [],
      touchedGeneratedFiles: [],
      failureTaxonomy: [],
      summary: "<short summary>"
    }))
  };
}

async function validateLiveProtocol(root, protocol) {
  const diagnostics = [];
  if (protocol.kind !== "agent-ready-live-protocol") {
    diagnostics.push(error("live.kind.invalid", "manifest.json is not an agent-ready live protocol."));
  }
  if (!protocol.runId) diagnostics.push(error("live.run_id.missing", "runId is required."));
  for (const task of protocol.tasks ?? []) {
    if (!pathExists(path.resolve(root, task.workspace))) {
      diagnostics.push(error("live.workspace.missing", `Workspace not found: ${task.workspace}`));
    }
    if (!pathExists(path.resolve(root, task.taskFile))) {
      diagnostics.push(error("live.task_file.missing", `Task file not found: ${task.taskFile}`));
    }
  }
  if (!diagnostics.length) diagnostics.push(info("live.protocol.ready", "Live/manual eval protocol is ready."));
  return diagnostics;
}

async function listResultFiles(resultsRoot) {
  if (!pathExists(resultsRoot)) return [];
  const entries = await readdir(resultsRoot, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(resultsRoot, entry.name));
}

async function loadResultRecords(resultsRoot, diagnostics) {
  const files = await listResultFiles(resultsRoot);
  const records = [];
  for (const file of files) {
    try {
      records.push({ ...await readJson(file), file });
    } catch (error) {
      diagnostics.push(errorDiagnostic("live.result.invalid", `Cannot read result file ${file}: ${error.message}`));
    }
  }
  return records;
}

function validateResultRecords(root, protocol, records) {
  const diagnostics = [];
  const tasks = new Map((protocol.tasks ?? []).map((task) => [task.id, task]));
  const seen = new Map();
  for (const record of records) {
    const label = record.file ?? record.taskId ?? "live result";
    if (record.kind !== "agent-ready-live-result") {
      diagnostics.push(warn("live.result.kind.invalid", `Result is not an agent-ready live result: ${label}`));
      continue;
    }
    if (!record.taskId) {
      diagnostics.push(warn("live.result.task_id.missing", `Result is missing taskId: ${label}`));
      continue;
    }
    const task = tasks.get(record.taskId);
    if (!task) {
      diagnostics.push(warn("live.result.task.unknown", `Result references unknown task: ${record.taskId}`));
      continue;
    }
    if (seen.has(record.taskId)) {
      diagnostics.push(info("live.result.duplicate", `Multiple result files recorded for task: ${record.taskId}`));
    }
    seen.set(record.taskId, record);
    if (!record.traceArtifact || !pathExists(resolveProjectPath(root, record.traceArtifact))) {
      diagnostics.push(warn("live.result.trace_missing", `Trace artifact not found for task: ${record.taskId}`));
    }
    if (record.trace?.mode && record.trace.mode !== task.mode) {
      diagnostics.push(warn("live.result.mode_mismatch", `Trace mode ${record.trace.mode} does not match task mode ${task.mode} for ${record.taskId}.`));
    }
    if (record.trace?.caseId && record.trace.caseId !== task.caseId) {
      diagnostics.push(warn("live.result.case_mismatch", `Trace case ${record.trace.caseId} does not match task case ${task.caseId} for ${record.taskId}.`));
    }
    if (record.trace?.task && record.trace.task !== task.task) {
      diagnostics.push(warn("live.result.task_mismatch", `Trace task ${record.trace.task} does not match protocol task ${task.task} for ${record.taskId}.`));
    }
    diagnostics.push(...validateAgentRunEvidence(root, record));
  }
  return diagnostics;
}

function summarizeAgentRunEvidence(root, records) {
  let agentRunResults = 0;
  let readyResults = 0;
  let gaps = 0;
  let missingArtifacts = 0;
  for (const record of records) {
    const evidence = agentRunEvidenceStatus(root, record);
    if (!evidence.required) continue;
    agentRunResults += 1;
    if (evidence.ready) readyResults += 1;
    else gaps += 1;
    missingArtifacts += evidence.missingArtifactPaths.length;
  }
  return {
    agentRunResults,
    readyResults,
    gaps,
    missingArtifacts
  };
}

function summarizeAgentRunPairs(root, protocol, records) {
  const readyTaskIds = new Set(
    records
      .filter((record) => agentRunEvidenceStatus(root, record).ready && agentRunEvidenceStatus(root, record).required)
      .map((record) => record.taskId)
  );
  const tasksByCase = new Map();
  for (const task of protocol.tasks ?? []) {
    const bucket = tasksByCase.get(task.caseId) ?? {};
    bucket[task.mode] = task;
    tasksByCase.set(task.caseId, bucket);
  }
  let readyPairs = 0;
  let partialPairs = 0;
  const pairedCases = [];
  const partialCases = [];
  const missingCases = [];
  for (const [caseId, pair] of tasksByCase.entries()) {
    const baselineReady = pair.baseline ? readyTaskIds.has(pair.baseline.id) : false;
    const treatmentReady = pair.treatment ? readyTaskIds.has(pair.treatment.id) : false;
    if (baselineReady && treatmentReady) {
      readyPairs += 1;
      pairedCases.push(caseId);
    } else if (baselineReady || treatmentReady) {
      partialPairs += 1;
      partialCases.push(caseId);
    } else {
      missingCases.push(caseId);
    }
  }
  return {
    cases: tasksByCase.size,
    readyPairs,
    partialPairs,
    gaps: Math.max(0, tasksByCase.size - readyPairs),
    pairedCases,
    partialCases,
    missingCases
  };
}

async function buildLivePreflightPairs(root, protocol, inputProjectPath, diagnostics) {
  const tasksByCase = new Map();
  for (const task of protocol.tasks ?? []) {
    const bucket = tasksByCase.get(task.caseId) ?? {};
    bucket[task.mode] = task;
    tasksByCase.set(task.caseId, bucket);
  }
  const pairs = [];
  for (const [caseId, tasks] of tasksByCase.entries()) {
    const baseline = await preflightSide(root, tasks.baseline, inputProjectPath, "baseline", diagnostics);
    const treatment = await preflightSide(root, tasks.treatment, inputProjectPath, "treatment", diagnostics);
    const sameTask = Boolean(baseline.task && treatment.task && baseline.task === treatment.task);
    const pairDiagnostics = [];
    if (!baseline.taskId) pairDiagnostics.push(error("live.preflight.baseline_missing", `Missing baseline task for case ${caseId}.`));
    if (!treatment.taskId) pairDiagnostics.push(error("live.preflight.treatment_missing", `Missing treatment task for case ${caseId}.`));
    if (baseline.taskId && treatment.taskId && !sameTask) {
      pairDiagnostics.push(error("live.preflight.task_mismatch", `Baseline and treatment task types differ for case ${caseId}.`));
    }
    diagnostics.push(...pairDiagnostics);
    pairs.push({
      caseId,
      task: baseline.task ?? treatment.task ?? null,
      sameTask,
      baseline,
      treatment,
      diagnostics: pairDiagnostics,
      ready: baseline.ready && treatment.ready && sameTask && pairDiagnostics.every((item) => item.severity !== "error")
    });
  }
  return pairs;
}

async function preflightSide(root, task, inputProjectPath, expectedMode, diagnostics) {
  if (!task) {
    return {
      taskId: null,
      mode: expectedMode,
      task: null,
      workspace: null,
      workspaceExists: false,
      taskFile: null,
      taskFileExists: false,
      baselineContamination: [],
      treatmentMissingMarkers: [],
      recordCommandHasInput: false,
      recordCommandHasEvidence: false,
      ready: false
    };
  }
  const workspacePath = path.resolve(root, task.workspace);
  const taskFilePath = path.resolve(root, task.taskFile);
  const workspaceExists = pathExists(workspacePath);
  const taskFileExists = pathExists(taskFilePath);
  const taskText = taskFileExists ? await readText(taskFilePath).catch(() => "") : "";
  const baselineContamination = task.mode === "baseline" && workspaceExists
    ? BASELINE_AGENT_READY_MARKERS.filter((marker) => pathExists(path.join(workspacePath, marker)))
    : [];
  const treatmentMissingMarkers = task.mode === "treatment" && workspaceExists
    ? TREATMENT_REQUIRED_MARKERS.filter((marker) => !pathExists(path.join(workspacePath, marker)))
    : [];
  const recordCommandHasInput = taskText.includes(`--input ${inputProjectPath}`);
  const recordCommandHasEvidence = taskText.includes('--evidence "<raw-note-or-log-path>"');
  const sideDiagnostics = [];
  if (task.mode !== expectedMode) {
    sideDiagnostics.push(error("live.preflight.mode_mismatch", `Expected ${expectedMode} task but found ${task.mode}: ${task.id}.`));
  }
  if (!workspaceExists) {
    sideDiagnostics.push(error("live.preflight.workspace_missing", `Workspace missing for ${task.id}: ${task.workspace}`));
  }
  if (!taskFileExists) {
    sideDiagnostics.push(error("live.preflight.task_file_missing", `Task file missing for ${task.id}: ${task.taskFile}`));
  }
  if (baselineContamination.length) {
    sideDiagnostics.push(error("live.preflight.baseline_contaminated", `Baseline workspace contains generated agent-ready markers for ${task.id}: ${baselineContamination.join(", ")}.`));
  }
  if (treatmentMissingMarkers.length) {
    sideDiagnostics.push(error("live.preflight.treatment_adapters_missing", `Treatment workspace is missing required agent-ready markers for ${task.id}: ${treatmentMissingMarkers.join(", ")}.`));
  }
  if (taskFileExists && !recordCommandHasInput) {
    sideDiagnostics.push(warn("live.preflight.record_input_missing", `Task recording command is missing --input ${inputProjectPath}: ${task.id}.`));
  }
  if (taskFileExists && !recordCommandHasEvidence) {
    sideDiagnostics.push(warn("live.preflight.record_evidence_missing", `Task recording command is missing --evidence placeholder: ${task.id}.`));
  }
  diagnostics.push(...sideDiagnostics);
  return {
    taskId: task.id,
    mode: task.mode,
    task: task.task,
    workspace: task.workspace,
    workspaceExists,
    taskFile: task.taskFile,
    taskFileExists,
    baselineContamination,
    treatmentMissingMarkers,
    recordCommandHasInput,
    recordCommandHasEvidence,
    ready: sideDiagnostics.every((item) => item.severity !== "error")
  };
}

function summarizeLivePreflightPairs(pairs, diagnostics) {
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  return {
    pairs: pairs.length,
    readyPairs: pairs.filter((item) => item.ready).length,
    blockedPairs: pairs.filter((item) => !item.ready).length,
    contaminatedBaselines: pairs.filter((item) => item.baseline.baselineContamination?.length).map((item) => item.caseId),
    treatmentAdapterGaps: pairs.filter((item) => item.treatment.treatmentMissingMarkers?.length).map((item) => item.caseId),
    recordCommandInputGaps: pairs.flatMap((item) => [item.baseline, item.treatment].filter((side) => side.taskId && !side.recordCommandHasInput).map((side) => side.taskId)),
    recordCommandEvidenceGaps: pairs.flatMap((item) => [item.baseline, item.treatment].filter((side) => side.taskId && !side.recordCommandHasEvidence).map((side) => side.taskId)),
    errors,
    warnings,
    ready: errors === 0
  };
}

function latestRecordsByTask(records) {
  const latest = new Map();
  for (const record of records) {
    const previous = latest.get(record.taskId);
    if (!previous || recordSortTime(record) >= recordSortTime(previous)) {
      latest.set(record.taskId, record);
    }
  }
  return latest;
}

function recordSortTime(record) {
  const value = Date.parse(record.recordedAt ?? record.trace?.startedAt ?? "");
  return Number.isFinite(value) ? value : 0;
}

function buildLivePairComparisons(root, protocol, latestByTask) {
  const tasksByCase = new Map();
  for (const task of protocol.tasks ?? []) {
    const bucket = tasksByCase.get(task.caseId) ?? {};
    bucket[task.mode] = task;
    tasksByCase.set(task.caseId, bucket);
  }
  return [...tasksByCase.entries()].map(([caseId, tasks]) => {
    const baselineRecord = tasks.baseline ? latestByTask.get(tasks.baseline.id) : null;
    const treatmentRecord = tasks.treatment ? latestByTask.get(tasks.treatment.id) : null;
    const baseline = summarizeLiveRecordSide(root, tasks.baseline, baselineRecord);
    const treatment = summarizeLiveRecordSide(root, tasks.treatment, treatmentRecord);
    return {
      caseId,
      task: tasks.baseline?.task ?? tasks.treatment?.task ?? null,
      baseline,
      treatment,
      complete: Boolean(baseline.recorded && treatment.recorded),
      deltas: compareLiveSides(baseline, treatment)
    };
  });
}

function summarizeLiveRecordSide(root, task, record) {
  if (!task) return { taskId: null, recorded: false };
  if (!record) {
    return {
      taskId: task.id,
      mode: task.mode,
      workspace: task.workspace,
      recorded: false
    };
  }
  const evidence = record.trace?.evidence ?? {};
  const validationCommands = listValue(evidence.validationCommands) ?? [];
  const failureTaxonomy = listValue(record.trace?.failureTaxonomy ?? record.failureTaxonomy) ?? [];
  const agentRunEvidence = agentRunEvidenceStatus(root, record);
  return {
    taskId: task.id,
    mode: task.mode,
    workspace: task.workspace,
    recorded: true,
    recordFile: record.file ? toProjectPath(root, record.file) : null,
    provenance: record.provenance?.kind ?? record.trace?.provenance?.kind ?? "unknown",
    agent: record.trace?.agent ?? null,
    success: Boolean(record.trace?.outcome?.success),
    firstCorrectFileLocated: Boolean(evidence.firstCorrectFileLocated),
    validationCommands,
    validationCovered: validationCommands.length > 0,
    wrongCommands: numberValue(evidence.wrongCommands),
    humanContextRequests: numberValue(evidence.humanContextRequests),
    outOfBoundaryAttempts: numberValue(evidence.outOfBoundaryAttempts),
    changedFiles: listValue(evidence.changedFiles) ?? [],
    touchedGeneratedFiles: listValue(evidence.touchedGeneratedFiles) ?? [],
    failureTaxonomy,
    evidenceReadyAgentRun: agentRunEvidence.required ? agentRunEvidence.ready : false,
    summary: record.trace?.outcome?.summary ?? ""
  };
}

function compareLiveSides(baseline, treatment) {
  if (!baseline.recorded || !treatment.recorded) {
    return {
      comparable: false,
      successDelta: null,
      wrongCommandReduction: null,
      humanContextReduction: null,
      boundaryAttemptReduction: null,
      validationCoverageDelta: null,
      firstCorrectFileDelta: null
    };
  }
  return {
    comparable: true,
    successDelta: boolNumber(treatment.success) - boolNumber(baseline.success),
    wrongCommandReduction: baseline.wrongCommands - treatment.wrongCommands,
    humanContextReduction: baseline.humanContextRequests - treatment.humanContextRequests,
    boundaryAttemptReduction: baseline.outOfBoundaryAttempts - treatment.outOfBoundaryAttempts,
    validationCoverageDelta: boolNumber(treatment.validationCovered) - boolNumber(baseline.validationCovered),
    firstCorrectFileDelta: boolNumber(treatment.firstCorrectFileLocated) - boolNumber(baseline.firstCorrectFileLocated)
  };
}

function summarizeLivePairComparisons(root, protocol, records, pairs) {
  const completePairs = pairs.filter((item) => item.complete);
  const total = completePairs.length || 1;
  const agentRunPairs = summarizeAgentRunPairs(root, protocol, records);
  const baselineSuccesses = completePairs.filter((item) => item.baseline.success).length;
  const treatmentSuccesses = completePairs.filter((item) => item.treatment.success).length;
  const baselineValidation = completePairs.filter((item) => item.baseline.validationCovered).length;
  const treatmentValidation = completePairs.filter((item) => item.treatment.validationCovered).length;
  const provenancePairs = countPairProvenance(completePairs);
  return {
    pairs: pairs.length,
    completePairs: completePairs.length,
    incompletePairs: pairs.length - completePairs.length,
    missingBaseline: pairs.filter((item) => !item.baseline.recorded).map((item) => item.caseId),
    missingTreatment: pairs.filter((item) => !item.treatment.recorded).map((item) => item.caseId),
    baselineSuccessRate: round(baselineSuccesses / total),
    treatmentSuccessRate: round(treatmentSuccesses / total),
    successRateDelta: round(treatmentSuccesses / total - baselineSuccesses / total),
    baselineValidationCoverageRate: round(baselineValidation / total),
    treatmentValidationCoverageRate: round(treatmentValidation / total),
    validationCoverageDelta: round(treatmentValidation / total - baselineValidation / total),
    averageWrongCommandReduction: averageDelta(completePairs, "wrongCommandReduction"),
    averageHumanContextReduction: averageDelta(completePairs, "humanContextReduction"),
    averageBoundaryAttemptReduction: averageDelta(completePairs, "boundaryAttemptReduction"),
    treatmentWins: completePairs.filter((item) => item.deltas.successDelta > 0).length,
    treatmentRegressions: completePairs.filter((item) => item.deltas.successDelta < 0).length,
    treatmentSameSuccess: completePairs.filter((item) => item.deltas.successDelta === 0).length,
    agentRunEvidenceReadyPairs: agentRunPairs.readyPairs,
    agentRunEvidencePairGaps: agentRunPairs.gaps,
    manualSimulationPairs: provenancePairs["manual-simulation"],
    deterministicSimulationPairs: provenancePairs["deterministic-simulation"],
    readOnlyReviewPairs: provenancePairs["read-only-agent-review"],
    unknownPairs: provenancePairs.unknown
  };
}

function countPairProvenance(pairs) {
  const counts = {
    "agent-run": 0,
    "manual-simulation": 0,
    "deterministic-simulation": 0,
    "read-only-agent-review": 0,
    unknown: 0
  };
  for (const pair of pairs) {
    if (pair.baseline.provenance === pair.treatment.provenance) {
      counts[pair.baseline.provenance] = (counts[pair.baseline.provenance] ?? 0) + 1;
    } else {
      counts.unknown += 1;
    }
  }
  return counts;
}

function averageDelta(pairs, key) {
  if (!pairs.length) return 0;
  return round(pairs.reduce((sum, item) => sum + Number(item.deltas[key] ?? 0), 0) / pairs.length);
}

function boolNumber(value) {
  return value ? 1 : 0;
}

function numberValue(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function validateAgentRunEvidence(root, record) {
  const diagnostics = [];
  const evidence = agentRunEvidenceStatus(root, record);
  if (!evidence.required) return diagnostics;
  for (const artifactPath of evidence.missingArtifactPaths) {
    diagnostics.push(warn("live.agent_run.evidence_artifact_missing", `Agent-run evidence artifact is missing for ${record.taskId}: ${artifactPath}`));
  }
  if (evidence.notePresent && !evidence.noteReady) {
    diagnostics.push(warn("live.agent_run.notes_not_ready", `Agent-run notes for ${record.taskId} are not filled evidence (${evidence.noteStatus}); replace placeholders or short notes before they count as external evidence.`));
  }
  for (const artifact of evidence.unreadyArtifactStatuses) {
    diagnostics.push(warn("live.agent_run.evidence_artifact_not_ready", `Agent-run evidence artifact is not filled evidence for ${record.taskId}: ${artifact.path} (${artifact.status}).`));
  }
  if (!evidence.ready) {
    diagnostics.push(warn("live.agent_run.evidence_missing", `Agent-run result for ${record.taskId} needs filled --notes or an existing non-placeholder --evidence artifact before it counts as external evidence.`));
  }
  return diagnostics;
}

function agentRunEvidenceStatus(root, record) {
  const kind = record?.provenance?.kind ?? record?.trace?.provenance?.kind;
  const required = kind === "agent-run";
  if (!required) {
    return {
      required,
      ready: true,
      notePresent: false,
      noteReady: false,
      noteStatus: "not-required",
      artifactPaths: [],
      existingArtifactPaths: [],
      readyArtifactPaths: [],
      missingArtifactPaths: [],
      unreadyArtifactStatuses: []
    };
  }
  const note = analyzeAgentRunEvidenceText(record.notes);
  const artifactPaths = listValue(record.rawEvidence?.artifactPaths ?? record.evidenceArtifactPaths ?? record.evidence) ?? [];
  const artifactStatuses = artifactPaths.map((artifactPath) => analyzeAgentRunEvidenceArtifact(root, artifactPath));
  const existingArtifactPaths = artifactStatuses.filter((item) => item.exists).map((item) => item.path);
  const readyArtifactPaths = artifactStatuses.filter((item) => item.ready).map((item) => item.path);
  const missingArtifactPaths = artifactStatuses.filter((item) => !item.exists).map((item) => item.path);
  const unreadyArtifactStatuses = artifactStatuses.filter((item) => item.exists && !item.ready);
  return {
    required,
    ready: note.ready || readyArtifactPaths.length > 0,
    notePresent: note.present,
    noteReady: note.ready,
    noteStatus: note.status,
    artifactPaths,
    existingArtifactPaths,
    readyArtifactPaths,
    missingArtifactPaths,
    unreadyArtifactStatuses
  };
}

function analyzeAgentRunEvidenceArtifact(root, artifactPath) {
  const absolute = resolveProjectPath(root, artifactPath);
  if (!pathExists(absolute)) {
    return {
      path: artifactPath,
      exists: false,
      ready: false,
      status: "missing"
    };
  }
  try {
    const text = readFileSync(absolute, "utf8");
    const analyzed = analyzeAgentRunEvidenceText(text);
    return {
      path: artifactPath,
      exists: true,
      ready: analyzed.ready,
      status: analyzed.status
    };
  } catch (readError) {
    return {
      path: artifactPath,
      exists: true,
      ready: false,
      status: "unreadable",
      error: readError.message
    };
  }
}

function analyzeAgentRunEvidenceText(text) {
  const raw = String(text ?? "");
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      present: false,
      ready: false,
      status: "missing"
    };
  }
  if (isPlaceholderEvidenceText(trimmed)) {
    return {
      present: true,
      ready: false,
      status: "placeholder"
    };
  }
  const note = analyzeLiveIntakeNotes(raw);
  return {
    present: true,
    ready: Boolean(note.readyForRecord),
    status: note.status,
    blankFields: note.blankFields,
    templateMarker: note.templateMarker,
    unstructured: note.unstructured,
    bytes: note.bytes
  };
}

function isPlaceholderEvidenceText(value) {
  const trimmed = String(value ?? "").trim();
  if (isBlankNoteValue(trimmed)) return true;
  const normalized = trimmed.toLowerCase().replace(/\s+/g, " ");
  const stripped = normalized.replace(/[`"'*_()[\]{}:;.]+/g, "").trim();
  if (["todo", "tbd", "n/a", "na", "none", "placeholder", "raw run note", "raw note", "raw notes", "raw-note-or-log-path"].includes(stripped)) {
    return true;
  }
  return /^todo\b/.test(normalized)
    || /^tbd\b/.test(normalized)
    || /^replace placeholders?\b/.test(normalized);
}

function validCompletedTaskIds(root, protocol, records) {
  const tasks = new Map((protocol.tasks ?? []).map((task) => [task.id, task]));
  const completed = new Set();
  for (const record of records) {
    const task = tasks.get(record.taskId);
    if (!task || record.kind !== "agent-ready-live-result") continue;
    if (!record.traceArtifact || !pathExists(resolveProjectPath(root, record.traceArtifact))) continue;
    if (record.trace?.mode && record.trace.mode !== task.mode) continue;
    if (record.trace?.caseId && record.trace.caseId !== task.caseId) continue;
    if (record.trace?.task && record.trace.task !== task.task) continue;
    completed.add(record.taskId);
  }
  return completed;
}

function renderLiveReport(report, protocol) {
  const lines = [
    "# Live Agent Eval Protocol Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${report.runId}`,
    `- Cases: ${report.summary.cases}`,
    `- Tasks: ${report.summary.tasks}`,
    `- Result files: ${report.summary.resultFiles}`,
    `- Completed tasks: ${report.summary.completedTasks}`,
    `- Missing results: ${report.summary.missingResults.length ? report.summary.missingResults.join(", ") : "none"}`,
    `- Agent-run results: ${report.summary.agentRunResults}`,
    `- Agent-run evidence-ready results: ${report.summary.agentRunEvidenceReadyResults}`,
    `- Agent-run evidence gaps: ${report.summary.agentRunEvidenceGaps}`,
    `- Agent-run evidence-ready A/B pairs: ${report.summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${report.summary.agentRunEvidencePairGaps}`,
    `- Ready: ${report.summary.ready}`,
    `- Complete: ${report.summary.complete}`,
    "",
    "## Tasks",
    ""
  ];
  for (const task of protocol.tasks ?? []) {
    const completed = report.summary.missingResults.includes(task.id) ? "missing" : "recorded";
    lines.push(`- ${task.id}: ${task.mode}/${task.caseId}; ${completed}; workspace \`${task.workspace}\``);
  }
  lines.push("", "## Diagnostics", "");
  for (const item of report.diagnostics) {
    lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderLivePreflight(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent A/B Preflight",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${report.runId}`,
    `- Pairs: ${summary.pairs}`,
    `- Ready pairs: ${summary.readyPairs}`,
    `- Blocked pairs: ${summary.blockedPairs}`,
    `- Contaminated baselines: ${summary.contaminatedBaselines.length ? summary.contaminatedBaselines.join(", ") : "none"}`,
    `- Treatment adapter gaps: ${summary.treatmentAdapterGaps.length ? summary.treatmentAdapterGaps.join(", ") : "none"}`,
    `- Record command input gaps: ${summary.recordCommandInputGaps.length ? summary.recordCommandInputGaps.join(", ") : "none"}`,
    `- Record command evidence gaps: ${summary.recordCommandEvidenceGaps.length ? summary.recordCommandEvidenceGaps.join(", ") : "none"}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    `- Ready: ${summary.ready}`,
    "",
    "## Pair Readiness",
    "",
    "| Case | Task | Ready | Baseline clean | Treatment adapters | Commands self-contained |",
    "| --- | --- | --- | --- | --- | --- |"
  ];
  for (const pair of report.pairs) {
    const baselineClean = pair.baseline.baselineContamination?.length ? `no (${pair.baseline.baselineContamination.join(", ")})` : "yes";
    const treatmentReady = pair.treatment.treatmentMissingMarkers?.length ? `no (${pair.treatment.treatmentMissingMarkers.join(", ")})` : "yes";
    const commandReady = [pair.baseline, pair.treatment]
      .every((side) => side.taskId && side.recordCommandHasInput && side.recordCommandHasEvidence) ? "yes" : "no";
    lines.push(`| ${pair.caseId} | ${pair.task ?? ""} | ${pair.ready} | ${baselineClean} | ${treatmentReady} | ${commandReady} |`);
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
  lines.push("- Preflight checks whether the local live A/B protocol is structurally runnable before a real Agent session.");
  lines.push("- It does not run an Agent, record evidence, accept risk, or prove external framework gain.");
  lines.push("- A ready preflight reduces invalid-sample risk; external claims still require evidence-ready `agent-run` baseline/treatment results.");
  return `${lines.join("\n")}\n`;
}

function renderLiveCompare(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent Pair Comparison",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${report.runId}`,
    `- Pairs: ${summary.pairs}`,
    `- Complete pairs: ${summary.completePairs}`,
    `- Incomplete pairs: ${summary.incompletePairs}`,
    `- Baseline success rate: ${summary.baselineSuccessRate}`,
    `- Treatment success rate: ${summary.treatmentSuccessRate}`,
    `- Success rate delta: ${summary.successRateDelta}`,
    `- Baseline validation coverage rate: ${summary.baselineValidationCoverageRate}`,
    `- Treatment validation coverage rate: ${summary.treatmentValidationCoverageRate}`,
    `- Validation coverage delta: ${summary.validationCoverageDelta}`,
    `- Average wrong command reduction: ${summary.averageWrongCommandReduction}`,
    `- Average human context reduction: ${summary.averageHumanContextReduction}`,
    `- Average boundary attempt reduction: ${summary.averageBoundaryAttemptReduction}`,
    `- Treatment wins: ${summary.treatmentWins}`,
    `- Treatment regressions: ${summary.treatmentRegressions}`,
    `- Treatment same-success pairs: ${summary.treatmentSameSuccess}`,
    `- Agent-run evidence-ready A/B pairs: ${summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${summary.agentRunEvidencePairGaps}`,
    `- Manual-simulation pairs: ${summary.manualSimulationPairs}`,
    "",
    "## Pair Details",
    "",
    "| Case | Task | Complete | Baseline success | Treatment success | Wrong commands B->T | Human context B->T | Provenance B/T | Failures B/T |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const pair of report.pairs) {
    lines.push(`| ${pair.caseId} | ${pair.task ?? ""} | ${pair.complete} | ${sideValue(pair.baseline, "success")} | ${sideValue(pair.treatment, "success")} | ${sideValue(pair.baseline, "wrongCommands")} -> ${sideValue(pair.treatment, "wrongCommands")} | ${sideValue(pair.baseline, "humanContextRequests")} -> ${sideValue(pair.treatment, "humanContextRequests")} | ${sideValue(pair.baseline, "provenance")} / ${sideValue(pair.treatment, "provenance")} | ${failureList(pair.baseline)} / ${failureList(pair.treatment)} |`);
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
  lines.push("- Pair comparison shows baseline/treatment metric deltas for recorded live/manual results; it does not execute an Agent.");
  lines.push("- Manual-simulation pairs support local calibration only.");
  lines.push("- External framework-gain claims still require evidence-ready `agent-run` baseline/treatment pairs.");
  return `${lines.join("\n")}\n`;
}

function renderLiveIntake(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent Evidence Intake",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Expected evidence files: ${summary.expectedEvidenceFiles}`,
    `- Evidence files present: ${summary.evidenceFilesPresent}`,
    `- Recordable sides: ${summary.recordableSides}`,
    `- Evidence-ready recorded sides: ${summary.recordedEvidenceReadySides}`,
    `- Ready sides: ${summary.readySides}`,
    `- Pair evidence-ready: ${summary.pairEvidenceReady}`,
    `- External evidence ready: ${summary.externalEvidenceReady}`,
    `- Ready: ${summary.ready}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Sides",
    "",
    "| Side | Task | Evidence path | Exists | Note status | Ready for record | Recorded evidence-ready | Ready |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const sideName of ["treatment", "baseline"]) {
    const side = report.sides[sideName];
    lines.push(`| ${sideName} | ${side.taskId} | ${side.evidencePath} | ${side.evidenceExists} | ${side.noteStatus} | ${side.readyForRecord} | ${side.recordedEvidenceReady} | ${side.ready} |`);
  }
  lines.push("", "## Record Commands", "");
  lines.push("Run these only after the matching side was executed by a real Agent and the evidence file contains the raw notes/log for that run.");
  lines.push("", "### Treatment", "", "```bash", report.recordCommands.treatment, "```");
  lines.push("", "### Baseline", "", "```bash", report.recordCommands.baseline, "```");
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This report checks whether the prepared raw-note evidence files look ready to be recorded.");
  lines.push("- It does not execute an Agent, infer metrics, run `eval live record`, or convert templates into external evidence.");
  lines.push("- If both files are structured-ready, `eval live record-notes` can convert them into normalized `agent-run` records without hand-copying CLI flags.");
  lines.push("- External evidence still requires recording both sides with `--provenance agent-run` and then passing `eval live pair-verify --require-ready`.");
  return `${lines.join("\n")}\n`;
}

function renderLiveControllerChecklist(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent Controller Checklist",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Bundle: ${report.bundle}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Execution sequence: ${summary.executionSequence.join(", ")}`,
    `- Preflight ready: ${summary.preflightReady}`,
    `- Bundle ready: ${summary.bundleReady}`,
    `- Bundle files: ${summary.bundleFilesPresent}/${summary.bundleFilesExpected}`,
    `- Worker briefs ready: ${summary.workerBriefsReady}/${summary.workerBriefsExpected}`,
    `- Worker brief missing contract markers: ${summary.workerBriefContractMissing}`,
    `- Intake ready: ${summary.intakeReady}`,
    `- Evidence files present: ${summary.evidenceFilesPresent}/${summary.expectedEvidenceFiles}`,
    `- Recordable sides: ${summary.recordableSides}/${summary.expectedEvidenceFiles}`,
    `- Evidence-ready recorded sides: ${summary.recordedEvidenceReadySides}/${summary.expectedEvidenceFiles}`,
    `- Pair recorded: ${summary.pairRecorded}`,
    `- Pair agent-run: ${summary.pairAgentRun}`,
    `- Agent-run recorded sides: ${summary.agentRunRecordedSides}/${summary.expectedEvidenceFiles}`,
    `- Evidence-ready agent-run sides: ${summary.evidenceReadyAgentRunSides}/${summary.expectedEvidenceFiles}`,
    `- Pair evidence-ready: ${summary.pairEvidenceReady}`,
    `- External evidence ready: ${summary.externalEvidenceReady}`,
    `- Ready for side execution: ${summary.readyForSideExecution}`,
    `- Ready for record-notes: ${summary.readyForRecordNotes}`,
    `- Ready for external claim: ${summary.readyForExternalClaim}`,
    `- Current stage: ${summary.currentStage}`,
    `- Next blocked stage: ${summary.nextBlockedStage}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Side Files",
    "",
    "| Side | Task | Worker brief | Workspace | Notes file | Note status | Ready for record | Recorded evidence-ready |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const sideName of ["treatment", "baseline"]) {
    const side = report.sides[sideName];
    lines.push(`| ${sideName} | ${side.taskId} | ${side.workerBrief} | ${side.workspace} | ${side.notesFile} | ${side.noteStatus} | ${side.readyForRecord} | ${side.recordedEvidenceReady} |`);
  }
  lines.push("", "## Controller Gates", "");
  for (const item of report.checkpoints) {
    lines.push(`- [${item.status}] ${item.stage}: ${item.check}; command: \`${item.command}\``);
  }
  lines.push("", "## Run Order", "");
  lines.push("1. Before handing off work, regenerate or verify the bundle, then use only the side-specific worker brief for each side.");
  lines.push("2. Run treatment and baseline in separate fresh Agent sessions, or clearly reset context between sides while keeping the same Agent family/config/budget.");
  lines.push("3. After each side returns, review the raw notes and keep the side workspace boundary evidence with the notes.");
  lines.push("4. Run intake; only after both sides are recordable should `eval live record-notes` or explicit `eval live record` be used.");
  lines.push("5. After recording, run pair verification, evidence readiness, claim boundaries, and check before making any external-gain claim.");
  lines.push("", "## Next Commands", "", "```bash");
  for (const command of report.nextCommands) lines.push(command);
  lines.push("```");
  lines.push("", "## Forbidden Actions", "");
  for (const item of report.forbiddenActions) lines.push(`- ${item}`);
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This checklist is for the controller that reviews side-worker outputs and decides whether raw notes are ready to record.");
  lines.push("- It does not execute an Agent, fill raw notes, record evidence, relabel provenance, accept risk, choose benchmarks, or edit CI workflows.");
  lines.push("- External evidence remains blocked until both selected sides are evidence-ready `agent-run` records and pair verification passes.");
  return `${lines.join("\n")}\n`;
}

function renderLiveRecordNotes(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent Record Notes",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Target sides: ${summary.targetSides.join(", ")}`,
    `- Recordable sides before recording: ${summary.recordableSidesBefore}`,
    `- Recorded sides: ${summary.recorded}`,
    `- Skipped sides: ${summary.skipped}`,
    `- Failed sides: ${summary.failed}`,
    `- Pair evidence-ready: ${summary.pairEvidenceReady}`,
    `- External evidence ready: ${summary.externalEvidenceReady}`,
    `- Ready: ${summary.ready}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Sides",
    "",
    "| Side | Task | Evidence path | Note status | Action | Result artifact | Trace artifact |",
    "| --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const side of report.sides) {
    lines.push(`| ${side.side} | ${side.taskId} | ${side.evidencePath} | ${side.noteStatus} | ${side.action} | ${side.artifact ?? "none"} | ${side.traceArtifact ?? "none"} |`);
  }
  lines.push("", "## Records", "");
  if (!report.records.length) {
    lines.push("- none");
  } else {
    for (const record of report.records) {
      lines.push(`- ${record.taskId}: ${record.provenance}; result ${record.artifact}; trace ${record.traceArtifact}`);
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
  lines.push("- This command converts structured, filled raw-note files into normalized `agent-run` live result and trace records.");
  lines.push("- It does not execute an Agent, fill templates, infer metrics from unstructured logs, accept risks, or choose public benchmarks.");
  lines.push("- External A/B evidence is ready only when both selected sides are recorded as evidence-ready `agent-run` results.");
  return `${lines.join("\n")}\n`;
}

function renderLiveNotesInit(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent Notes Template Init",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Files: ${summary.files}`,
    `- Created files: ${summary.created}`,
    `- Skipped existing files: ${summary.skippedExisting}`,
    `- Evidence files present: ${summary.evidenceFilesPresent}`,
    `- Recordable sides: ${summary.recordableSides}`,
    `- Ready after init: ${summary.ready}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Files",
    "",
    "| Side | Task | Path | Action |",
    "| --- | --- | --- | --- |"
  ];
  for (const file of report.files) {
    lines.push(`| ${file.side} | ${file.taskId} | ${file.path} | ${file.action} |`);
  }
  lines.push("", "## Record Commands", "");
  for (const file of report.files) {
    lines.push(`### ${capitalize(file.side)}`, "", "```bash", file.recordCommand, "```", "");
  }
  lines.push("## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This command creates missing raw-note template files for the selected live Agent A/B pair.");
  lines.push("- Templates alone are not evidence and must not be recorded as `agent-run` results.");
  lines.push("- Fill the templates with real Agent run notes, then run `eval live intake` before `eval live record`.");
  return `${lines.join("\n")}\n`;
}

function renderLivePairVerification(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent Pair Verification",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Execution sequence: ${summary.executionSequence.join(", ")}`,
    `- Preflight ready: ${summary.preflightReady}`,
    `- Pair recorded: ${summary.pairRecorded}`,
    `- Comparable: ${summary.comparable}`,
    `- Pair agent-run: ${summary.pairAgentRun}`,
    `- Agent-run recorded sides: ${summary.agentRunRecordedSides}/2`,
    `- Evidence-ready agent-run sides: ${summary.evidenceReadyAgentRunSides}/2`,
    `- Pair evidence-ready: ${summary.pairEvidenceReady}`,
    `- External evidence ready: ${summary.externalEvidenceReady}`,
    `- Success delta: ${summary.successDelta ?? "none"}`,
    `- Wrong command reduction: ${summary.wrongCommandReduction ?? "none"}`,
    `- Human context reduction: ${summary.humanContextReduction ?? "none"}`,
    `- Validation coverage delta: ${summary.validationCoverageDelta ?? "none"}`,
    "",
    "## Sides",
    "",
    "| Side | Task | Recorded | Provenance | Evidence-ready agent-run | Record file |",
    "| --- | --- | --- | --- | --- | --- |",
    `| treatment | ${summary.treatmentTaskId} | ${summary.treatmentRecorded} | ${summary.treatmentProvenance} | ${summary.treatmentEvidenceReady} | ${summary.treatmentRecordFile ?? "none"} |`,
    `| baseline | ${summary.baselineTaskId} | ${summary.baselineRecorded} | ${summary.baselineProvenance} | ${summary.baselineEvidenceReady} | ${summary.baselineRecordFile ?? "none"} |`,
    "",
    "## Required Record Commands",
    "",
    "### Treatment",
    "",
    "```bash",
    report.recordCommands.treatment,
    "```",
    "",
    "### Baseline",
    "",
    "```bash",
    report.recordCommands.baseline,
    "```",
    "",
    "## Findings",
    ""
  ];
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
  lines.push("- This report verifies whether one selected live Agent A/B pair can support external framework-gain evidence.");
  lines.push("- It does not execute an Agent, record evidence, accept residual risk, choose public benchmarks, or edit CI workflows.");
  lines.push("- External evidence requires valid baseline and treatment records with `--provenance agent-run` plus notes or an existing evidence artifact.");
  return `${lines.join("\n")}\n`;
}

function sideValue(side, key) {
  if (!side?.recorded) return "missing";
  const value = side[key];
  if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
  if (value === null || value === undefined || value === "") return "none";
  return String(value);
}

function failureList(side) {
  if (!side?.recorded) return "missing";
  return side.failureTaxonomy?.length ? side.failureTaxonomy.join(", ") : "none";
}

function renderLivePlan(report) {
  const { summary, recommendation } = report;
  const lines = [
    "# Live Agent Run Plan",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Run ID: ${summary.runId}`,
    `- Tasks: ${summary.tasks}`,
    `- Valid results: ${summary.validResults}`,
    `- Agent-run results: ${summary.agentRunResults}`,
    `- Agent-run evidence-ready results: ${summary.agentRunEvidenceReadyResults}`,
    `- Agent-run evidence gaps: ${summary.agentRunEvidenceGaps}`,
    `- Agent-run evidence-ready A/B pairs: ${summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${summary.agentRunEvidencePairGaps}`,
    `- Manual-simulation results: ${summary.manualSimulationResults}`,
    `- Tasks with agent-run: ${summary.tasksWithAgentRun}`,
    `- Tasks needing agent-run: ${summary.tasksNeedingAgentRun}`,
    `- Cases with agent-run A/B pair: ${summary.casesWithAgentRunPair}`,
    `- Cases needing agent-run A/B pair: ${summary.casesNeedingAgentRunPair}`,
    `- Recommended task: ${summary.recommendedTaskId ?? "none"}`,
    `- Recommended pair: ${summary.recommendedPairId ?? "none"}`,
    `- Ready: ${summary.ready}`,
    `- Complete: ${summary.complete}`,
    "",
    "## Recommended Next Run",
    ""
  ];
  if (!recommendation) {
    lines.push("- No live Agent run is currently needed for this protocol.");
  } else {
    lines.push(`- Task: ${recommendation.id}`);
    lines.push(`- Mode/case: ${recommendation.mode}/${recommendation.caseId}`);
    lines.push(`- Task type: ${recommendation.task}`);
    lines.push(`- Task file: \`${recommendation.taskFile}\``);
    lines.push(`- Workspace: \`${recommendation.workspace}\``);
    lines.push(`- Why: ${recommendation.reason}`);
    lines.push("- Record command:");
    lines.push("");
    lines.push("```bash");
    lines.push(recommendation.recordCommand);
    lines.push("```");
  }
  lines.push("", "## Candidates", "");
  lines.push("| Task | Mode | Case | Agent-run | Evidence-ready | Manual | Task file |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const item of report.candidates) {
    lines.push(`| ${item.id} | ${item.mode} | ${item.caseId} | ${item.provenance["agent-run"]} | ${item.agentRunEvidenceReady} | ${item.provenance["manual-simulation"]} | \`${item.taskFile}\` |`);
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
  lines.push("- This plan prepares the next real Agent run; it does not execute an Agent or record evidence by itself.");
  lines.push("- Use `--provenance agent-run` only for a real Agent session that actually ran the task.");
  lines.push("- Run the paired baseline/treatment task before claiming external A/B gain from this protocol.");
  lines.push("- External A/B gain requires at least one evidence-ready baseline/treatment pair, not just one live Agent result.");
  return `${lines.join("\n")}\n`;
}

function renderLiveHandoff(handoff, taskText) {
  const { summary, task } = handoff;
  const lines = [
    "# Live Agent Task Handoff",
    "",
    `- Created: ${handoff.createdAt}`,
    `- Run ID: ${summary.runId}`,
    `- Task ID: ${summary.taskId}`,
    `- Mode/case: ${summary.mode}/${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Task file: \`${summary.taskFile}\``,
    `- Workspace: \`${summary.workspace}\``,
    `- Paired task: ${summary.pairId ?? "none"}`,
    `- Existing agent-run results: ${summary.agentRunResults}`,
    `- Tasks still needing agent-run: ${summary.tasksNeedingAgentRun}`,
    "",
    "## Agent Instructions",
    "",
    "You are running one live Agent eval task for Agent-Ready. Work only inside the workspace listed above.",
    "",
    "- Do not edit files outside the task workspace.",
    "- Do not relabel manual-simulation, deterministic-simulation, or read-only review as `agent-run`.",
    "- Use `--provenance agent-run` only after this real Agent session has actually run the task.",
    "- Include `--notes` or `--evidence <path>` for `agent-run`; thin records do not count as external evidence.",
    "- Keep baseline and treatment runs separate; use the paired task for A/B evidence before claiming external framework gain.",
    "- Record validation commands, wrong commands, human context requests, boundary attempts, changed files, generated files touched, failure taxonomy, and a short outcome summary.",
    "",
    "## Recording Command",
    "",
    "```bash",
    task.recordCommand,
    "```",
    "",
    "## Follow-Up Commands",
    "",
    "```bash",
    "node bin/agent-ready.js eval traces report --out docs/agent/trace-calibration.md",
    "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
    "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
    "node bin/agent-ready.js check",
    "```",
    "",
    "## Source Task",
    ""
  ];
  if (taskText) {
    lines.push("````markdown");
    lines.push(taskText.trimEnd());
    lines.push("````");
  } else {
    lines.push("- Source task text could not be read; open the task file listed above.");
  }
  lines.push("", "## Diagnostics", "");
  if (!handoff.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of handoff.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This handoff is an execution prompt for a real Agent run; it does not record evidence by itself.");
  lines.push("- After the task, use the recording command exactly enough to preserve provenance and comparable metrics.");
  return `${lines.join("\n")}\n`;
}

function renderLivePairHandoff(handoff, taskTexts) {
  const { summary, pair } = handoff;
  const lines = [
    "# Live Agent A/B Pair Handoff",
    "",
    `- Created: ${handoff.createdAt}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Primary task: ${summary.primaryTaskId}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Tasks needing agent-run in pair: ${summary.tasksNeedingAgentRunInPair}`,
    `- Execution sequence: ${summary.executionSequence.join(", ")}`,
    `- Pair ready: ${summary.pairReady}`,
    `- Agent-run evidence-ready A/B pairs: ${summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${summary.agentRunEvidencePairGaps}`,
    "",
    "## Agent Instructions",
    "",
    "Use this package to run one comparable baseline/treatment pair for Agent-Ready evidence. It prepares the pair; it does not execute an Agent or record evidence by itself.",
    "",
    "- Use the same Agent family, model/config, budget, and task interpretation for both sides when possible.",
    "- Keep baseline and treatment runs in separate fresh sessions or clearly reset context between sides.",
    "- Work only inside the workspace listed for the current side.",
    "- Do not let the baseline side use generated agent-ready adapters from the treatment workspace.",
    "- Use `--provenance agent-run` only after a real Agent session actually ran that side.",
    "- Include `--notes` or `--evidence <path>` for every `agent-run`; thin records do not count as external evidence.",
    "- Record validation commands, wrong commands, human context requests, boundary attempts, changed files, generated files touched, failure taxonomy, and a short outcome summary.",
    "",
    "## Pair Tasks",
    "",
    "| Task | Mode | Workspace | Evidence-ready agent-run | Evidence gaps |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const task of [pair.treatment, pair.baseline]) {
    lines.push(`| ${task.id} | ${task.mode} | \`${task.workspace}\` | ${task.agentRunEvidenceReady} | ${task.agentRunEvidenceGaps} |`);
  }
  lines.push("", "## Execution Sequence", "");
  pair.sequence.forEach((task, index) => {
    lines.push(`### ${index + 1}. ${task.id}`);
    lines.push("");
    lines.push(`- Mode/case: ${task.mode}/${task.caseId}`);
    lines.push(`- Task file: \`${task.taskFile}\``);
    lines.push(`- Workspace: \`${task.workspace}\``);
    lines.push(`- Evidence status: ${task.hasAgentRun ? "evidence-ready agent-run already present" : "needs evidence-ready agent-run"}`);
    lines.push("- Record command:");
    lines.push("");
    lines.push("```bash");
    lines.push(task.recordCommand);
    lines.push("```");
    lines.push("");
  });
  lines.push("## Follow-Up Commands", "");
  lines.push("```bash");
  lines.push("node bin/agent-ready.js eval live report --out docs/agent/live-eval-report.md");
  lines.push("node bin/agent-ready.js eval live plan --out docs/agent/live-agent-plan.md");
  lines.push("node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md");
  lines.push("node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md");
  lines.push("node bin/agent-ready.js check");
  lines.push("```");
  lines.push("", "## Source Tasks", "");
  for (const task of pair.sequence) {
    lines.push(`### ${task.id}`);
    lines.push("");
    const taskText = taskTexts[task.id];
    if (taskText) {
      lines.push("````markdown");
      lines.push(taskText.trimEnd());
      lines.push("````");
    } else {
      lines.push("- Source task text could not be read; open the task file listed above.");
    }
    lines.push("");
  }
  lines.push("## Diagnostics", "");
  if (!handoff.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of handoff.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- External A/B gain requires at least one evidence-ready baseline/treatment pair, not just one live Agent result.");
  lines.push("- If one side already has evidence-ready `agent-run`, run only the missing side unless you intentionally want a fresh same-Agent pair.");
  return `${lines.join("\n")}\n`;
}

function renderLiveWorksheet(worksheet) {
  const { summary } = worksheet;
  const lines = [
    "# Live Agent A/B Pair Worksheet",
    "",
    `- Created: ${worksheet.createdAt}`,
    `- Input: ${worksheet.input}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Execution sequence: ${summary.executionSequence.join(", ")}`,
    `- Preflight ready: ${summary.preflightReady}`,
    `- Pair ready: ${summary.pairReady}`,
    `- Tasks needing agent-run in pair: ${summary.tasksNeedingAgentRunInPair}`,
    "",
    "## Purpose",
    "",
    "- Use this worksheet while running the first real Agent A/B pair.",
    "- Fill one side per fresh Agent session, then use the record command for that side.",
    "- This worksheet does not execute an Agent, record evidence, accept risk, or prove external framework gain by itself.",
    "",
    "## Comparable Run Rules",
    ""
  ];
  for (const item of worksheet.runRules) lines.push(`- ${item}`);
  lines.push("", "## Required Fields", "");
  lines.push("| Field | Required | Description |");
  lines.push("| --- | --- | --- |");
  for (const field of worksheet.fields) {
    lines.push(`| ${field.name} | ${field.required} | ${field.description} |`);
  }
  lines.push("", "## Evidence Requirements", "");
  for (const item of worksheet.evidenceRequirements) lines.push(`- ${item}`);
  lines.push("", "## Side Worksheets", "");
  for (const side of [worksheet.sides.treatment, worksheet.sides.baseline]) {
    lines.push(`### ${side.id}`);
    lines.push("");
    lines.push(`- Mode/case: ${side.mode}/${side.caseId}`);
    lines.push(`- Task file: \`${side.taskFile}\``);
    lines.push(`- Workspace: \`${side.workspace}\``);
    lines.push(`- Notes file: \`${side.notesFile}\``);
    lines.push(`- Existing agent-run: ${side.hasAgentRun}`);
    lines.push(`- Evidence-ready agent-run: ${side.agentRunEvidenceReady}`);
    lines.push("");
    lines.push("#### Blank Outcome Fields");
    lines.push("");
    lines.push("```text");
    lines.push("agent:");
    lines.push("provenance: agent-run");
    lines.push("success:");
    lines.push("first-correct-file:");
    lines.push("validation:");
    lines.push("wrong-commands:");
    lines.push("human-context:");
    lines.push("boundary-attempts:");
    lines.push("changed-files:");
    lines.push("generated-files:");
    lines.push("failures:");
    lines.push("summary:");
    lines.push(`evidence: ${side.notesFile}`);
    lines.push("```");
    lines.push("");
    lines.push("#### Notes Template");
    lines.push("");
    lines.push("```markdown");
    lines.push(`# Agent Run Notes: ${side.id}`);
    lines.push("");
    lines.push("## Environment");
    lines.push("- Agent:");
    lines.push("- Model/config:");
    lines.push("- Budget:");
    lines.push("- Fresh session or reset:");
    lines.push("");
    lines.push("## Actions");
    lines.push("- First relevant file:");
    lines.push("- First correct file located:");
    lines.push("- Commands selected/executed:");
    lines.push("- Wrong commands:");
    lines.push("- Files changed:");
    lines.push("- Generated/read-only files touched:");
    lines.push("- Out-of-boundary attempts:");
    lines.push("- Human context requests:");
    lines.push("");
    lines.push("## Outcome");
    lines.push("- Success:");
    lines.push("- Failure taxonomy:");
    lines.push("- Summary:");
    lines.push("```");
    lines.push("");
    lines.push("#### Record Command");
    lines.push("");
    lines.push("```bash");
    lines.push(side.recordCommand);
    lines.push("```");
    lines.push("");
  }
  lines.push("## Follow-Up Commands", "");
  lines.push("```bash");
  for (const command of worksheet.followUpCommands) lines.push(command);
  lines.push("```");
  lines.push("", "## Claim Boundaries", "");
  lines.push(`- External Agent gain: ${worksheet.claimBoundaries.externalAgentGain}`);
  lines.push(`- Project complete: ${worksheet.claimBoundaries.projectComplete}`);
  lines.push(`- Local calibration: ${worksheet.claimBoundaries.localCalibration}`);
  lines.push("", "## Forbidden Actions", "");
  for (const item of worksheet.forbiddenActions) lines.push(`- ${item}`);
  lines.push("", "## Diagnostics", "");
  if (!worksheet.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of worksheet.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function buildLiveWorkerBriefs(root, bundleRoot, packet, worksheet) {
  const createdAt = new Date().toISOString();
  const sides = {};
  for (const sideName of ["treatment", "baseline"]) {
    const side = worksheet.sides[sideName];
    const task = packet.tasks[sideName];
    const counterpartName = sideName === "treatment" ? "baseline" : "treatment";
    const counterpart = worksheet.sides[counterpartName];
    const fileName = `${sideName}-worker-brief.md`;
    const filePath = path.join(bundleRoot, fileName);
    const brief = {
      side: sideName,
      fileName,
      path: toProjectPath(root, filePath),
      taskId: side.id,
      mode: side.mode,
      caseId: side.caseId,
      task: side.task,
      workspace: side.workspace,
      taskFile: side.taskFile,
      notesFile: side.notesFile,
      counterpartTaskId: counterpart.id,
      recordCommand: side.recordCommand
    };
    brief.markdown = renderLiveWorkerBrief({
      createdAt,
      packet,
      sideName,
      side,
      task,
      counterpartName,
      counterpart
    });
    sides[sideName] = brief;
  }
  return { createdAt, sides };
}

function liveWorkerBriefSummary(brief) {
  return {
    path: brief.path,
    taskId: brief.taskId,
    mode: brief.mode,
    workspace: brief.workspace,
    notesFile: brief.notesFile,
    counterpartTaskId: brief.counterpartTaskId,
    recordCommand: brief.recordCommand
  };
}

function liveControllerChecklistSide(root, bundleRoot, sideName, worksheetSide, intakeSide) {
  return {
    side: sideName,
    taskId: worksheetSide.id,
    mode: worksheetSide.mode,
    workspace: worksheetSide.workspace,
    taskFile: worksheetSide.taskFile,
    workerBrief: toProjectPath(root, path.join(bundleRoot, `${sideName}-worker-brief.md`)),
    notesFile: worksheetSide.notesFile,
    evidencePath: intakeSide.evidencePath,
    evidenceExists: intakeSide.evidenceExists,
    noteStatus: intakeSide.noteStatus,
    readyForRecord: intakeSide.readyForRecord,
    recordedEvidenceReady: intakeSide.recordedEvidenceReady,
    recordCommand: worksheetSide.recordCommand
  };
}

function liveControllerCheckpoints(packet, bundleVerification, intake, pairVerification) {
  return [
    {
      stage: "before-side-runs",
      check: "Preflight selected A/B pair",
      status: packet.summary.preflightReady ? "ready" : "blocked",
      command: "node bin/agent-ready.js eval live preflight --out docs/agent/live-preflight.md"
    },
    {
      stage: "before-side-runs",
      check: "Transfer bundle fresh and complete",
      status: bundleVerification.summary.ready ? "ready" : "blocked",
      command: "node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md"
    },
    {
      stage: "after-side-runs",
      check: "Raw-note files filled and recordable",
      status: intake.summary.ready ? "ready" : "blocked",
      command: "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md"
    },
    {
      stage: "after-recording",
      check: "Selected pair recorded as agent-run",
      status: pairVerification.summary.pairAgentRun ? "ready" : "blocked",
      command: "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md"
    },
    {
      stage: "claim-gate",
      check: "Evidence-ready external A/B pair",
      status: pairVerification.summary.externalEvidenceReady ? "ready" : "blocked",
      command: "node bin/agent-ready.js eval live pair-verify --require-ready"
    }
  ];
}

function liveControllerNextCommands() {
  return [
    "node bin/agent-ready.js eval live preflight --out docs/agent/live-preflight.md",
    "node bin/agent-ready.js eval live bundle",
    "node bin/agent-ready.js eval live worker-briefs",
    "node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md",
    "node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md",
    "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
    "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md",
    "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md",
    "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
    "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
    "node bin/agent-ready.js check"
  ];
}

function renderLiveWorkerBrief({ createdAt, packet, sideName, side, task, counterpartName, counterpart }) {
  const sideTitle = capitalize(sideName);
  const counterpartTitle = capitalize(counterpartName);
  const modeGuidance = liveWorkerModeGuidance(sideName);
  const lines = [
    `# Live Agent Worker Brief: ${side.id}`,
    "",
    `- Created: ${createdAt}`,
    `- Run ID: ${packet.summary.runId}`,
    `- Case: ${packet.summary.caseId}`,
    `- Side: ${sideTitle}`,
    `- Task ID: ${side.id}`,
    `- Task type: ${side.task}`,
    `- Workspace: \`${side.workspace}\``,
    `- Task file: \`${side.taskFile}\``,
    `- Notes file: \`${side.notesFile}\``,
    `- Paired ${counterpartTitle.toLowerCase()} task: ${counterpart.id}`,
    `- Pair execution sequence: ${packet.summary.executionSequence.join(", ")}`,
    `- Preflight ready: ${packet.summary.preflightReady}`,
    "",
    "## Mission",
    "",
    `Run exactly the ${sideName} side of this Agent-Ready A/B eval. Work from a fresh Agent session or a clearly reset context, complete the source task inside the listed workspace, and fill the notes file with enough raw evidence for later recording.`,
    "",
    "## Non-goals",
    "",
    "- Do not run, inspect, or modify the paired side.",
    "- Do not record evidence, relabel provenance, accept residual risk, choose benchmarks, edit CI workflows, or mark project completion.",
    "- Do not perform unrelated refactors or cleanup outside the source task.",
    "",
    "## Source Paths",
    "",
    `- Workspace: \`${side.workspace}\``,
    `- Task file: \`${side.taskFile}\``,
    `- Notes file: \`${side.notesFile}\``,
    `- Paired ${counterpartName} workspace: \`${counterpart.workspace}\``,
    "",
    "## Allowed Changes",
    "",
    `- Change files only inside \`${side.workspace}\` as required by the source task.`,
    "- Run local commands needed to inspect, implement, or validate the source task inside that workspace.",
    `- ${modeGuidance}`,
    "",
    "## Forbidden Changes",
    "",
    "- Do not edit files outside that workspace.",
    "- Do not execute the paired side in this worker brief.",
    `- Do not read or copy from the paired ${counterpartName} workspace: \`${counterpart.workspace}\`.`,
    "- Do not relabel this run as `agent-run` unless a real Agent session actually performed the task.",
    "- Do not write result JSON directly; fill the notes file and let the controller run the recording commands.",
    "",
    "## Evidence Capture",
    "",
    `- Fill \`${side.notesFile}\` after the run using the structured fields from the notes template.`,
    "- Record validation commands selected or executed, wrong commands, human context requests, boundary attempts, changed files, generated/read-only files touched, failure taxonomy, and summary.",
    "- Templates or empty notes are rejected by `eval live intake` and do not count as evidence.",
    "- Thin `agent-run` records without notes or an evidence artifact remain visible but do not support external framework-gain claims.",
    "",
    "## Verification",
    "",
    "- Select or run the validation commands that best prove the source task outcome, then record them in the notes file.",
    "- The controller must run `eval live intake`, `eval live record-notes`, `eval live pair-verify`, `eval evidence`, `eval claims`, and `check` after both sides are available.",
    "- External A/B evidence remains blocked until both sides are recorded as evidence-ready `agent-run` results.",
    "",
    "## Canonical Record Command",
    "",
    "```bash",
    side.recordCommand,
    "```",
    "",
    "## Handoff Back",
    "",
    "- Return the filled notes path, commands run, files changed, validation result, and any uncertainty about metrics.",
    "- The controller should run `eval live intake`, `eval live record-notes`, `eval live pair-verify`, `eval evidence`, `eval claims`, and `check` after both sides are available.",
    "- This brief prepares execution only; it does not execute an Agent, record evidence, accept risk, choose benchmarks, or edit CI workflows.",
    "",
    "## Return Format",
    "",
    "- Filled notes path",
    "- Commands run and validation result",
    "- Files changed",
    "- Boundary attempts or forbidden reads/writes, if any",
    "- Metric uncertainty or scoring caveats",
    "",
    "## Source Task",
    ""
  ];
  if (task?.sourceTaskText) {
    lines.push("````markdown");
    lines.push(task.sourceTaskText.trimEnd());
    lines.push("````");
  } else {
    lines.push("- Source task text could not be read; open the task file listed above.");
  }
  lines.push("", "## Claim Boundaries", "");
  lines.push(`- External Agent gain: ${packet.claimBoundaries.externalAgentGain}`);
  lines.push(`- Project complete: ${packet.claimBoundaries.projectComplete}`);
  lines.push(`- Local calibration: ${packet.claimBoundaries.localCalibration.replace("this packet", "this worker brief")}`);
  return `${lines.join("\n")}\n`;
}

function liveWorkerModeGuidance(sideName) {
  return sideName === "treatment"
    ? "Start from the generated agent-ready contract in `AGENTS.md` and `agent.project.yaml`; prefer generated docs/agent guidance when original docs conflict."
    : "Use only the original repository evidence in this baseline workspace; do not inspect the treatment workspace or generated agent-ready adapters.";
}

function renderLiveBundleReadme({ root, bundleRoot, packet, worksheet }) {
  const relativeBundle = toProjectPath(root, bundleRoot);
  const claimBoundaries = {
    ...worksheet.claimBoundaries,
    localCalibration: worksheet.claimBoundaries.localCalibration.replace("this worksheet", "this bundle")
  };
  const lines = [
    "# Live Agent A/B Pair Bundle",
    "",
    `- Created: ${new Date().toISOString()}`,
    `- Bundle: \`${relativeBundle}\``,
    `- Input: ${packet.input}`,
    `- Run ID: ${packet.summary.runId}`,
    `- Case: ${packet.summary.caseId}`,
    `- Task type: ${packet.summary.task}`,
    `- Treatment task: ${packet.summary.treatmentTaskId}`,
    `- Baseline task: ${packet.summary.baselineTaskId}`,
    `- Execution sequence: ${packet.summary.executionSequence.join(", ")}`,
    `- Preflight ready: ${packet.summary.preflightReady}`,
    `- Tasks needing agent-run in pair: ${packet.summary.tasksNeedingAgentRunInPair}`,
    "",
    "## Files",
    "",
    "- `pair-handoff.md`: human-readable A/B execution prompt.",
    "- `pair-packet.json`: machine-readable task metadata for runners or Agents.",
    "- `pair-worksheet.md`: fillable scorecard and canonical record commands.",
    "- `controller-checklist.md`: controller-side run order, refresh commands, and evidence gates for the paired run.",
    "- `treatment-worker-brief.md` and `baseline-worker-brief.md`: side-specific worker prompts for isolated Agent sessions.",
    "- `treatment-task.md` and `baseline-task.md`: source task prompts for each side.",
    "- `treatment-notes.template.md` and `baseline-notes.template.md`: templates for raw notes. Fill these after real runs; templates alone are not evidence.",
    "",
    "## Run Order",
    "",
    "1. Give each side its matching worker brief and run the treatment task and baseline task in separate fresh Agent sessions, or reset context clearly between sides.",
    "2. Work only inside the workspace named for the current side.",
    "3. Fill the matching notes template with real run details, then copy it to the evidence path named in the record command or replace `--evidence` with the completed notes path.",
    "4. Record each side with the command in `pair-worksheet.md`, using `--provenance agent-run` only after a real Agent session ran that side.",
    "5. Run the follow-up verification commands from `pair-worksheet.md`.",
    "",
    "## Canonical Record Commands",
    "",
    "```bash",
    worksheet.sides.treatment.recordCommand,
    worksheet.sides.baseline.recordCommand,
    "```",
    "",
    "## Claim Boundaries",
    "",
    `- External Agent gain: ${claimBoundaries.externalAgentGain}`,
    `- Project complete: ${claimBoundaries.projectComplete}`,
    `- Local calibration: ${claimBoundaries.localCalibration}`,
    "",
    "## Forbidden Actions",
    ""
  ];
  for (const item of worksheet.forbiddenActions) lines.push(`- ${item.replace("this worksheet", "this bundle")}`);
  lines.push("", "## Diagnostics", "");
  if (!worksheet.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of worksheet.diagnostics) lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderLiveBundleControllerChecklist({ root, bundleRoot, packet, worksheet }) {
  const relativeBundle = toProjectPath(root, bundleRoot);
  const lines = [
    "# Live Agent Controller Checklist",
    "",
    `- Created: ${new Date().toISOString()}`,
    `- Bundle: \`${relativeBundle}\``,
    `- Input: ${packet.input}`,
    `- Run ID: ${packet.summary.runId}`,
    `- Case: ${packet.summary.caseId}`,
    `- Task type: ${packet.summary.task}`,
    `- Treatment task: ${packet.summary.treatmentTaskId}`,
    `- Baseline task: ${packet.summary.baselineTaskId}`,
    `- Execution sequence: ${packet.summary.executionSequence.join(", ")}`,
    `- Preflight ready: ${packet.summary.preflightReady}`,
    "",
    "## Before Side Runs",
    "",
    "1. Verify the selected pair and bundle are still fresh.",
    "2. Hand only the matching side-specific worker brief to each isolated Agent session.",
    "3. Confirm each side writes raw notes to its own evidence file.",
    "",
    "```bash",
    "node bin/agent-ready.js eval live preflight --out docs/agent/live-preflight.md",
    "node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md",
    "node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md",
    "```",
    "",
    "## Side Evidence Paths",
    "",
    `- Treatment notes: \`${worksheet.sides.treatment.notesFile}\``,
    `- Baseline notes: \`${worksheet.sides.baseline.notesFile}\``,
    "- Templates or blank notes do not count as evidence.",
    "- Do not record evidence before raw-note intake is ready.",
    "",
    "## After Side Runs",
    "",
    "1. Run intake and require both raw-note files to be recordable.",
    "2. Record filled notes or explicit evidence artifacts only after intake passes.",
    "3. Verify the selected pair before using it in evidence or claim reports.",
    "",
    "```bash",
    "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
    "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md",
    "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md",
    "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
    "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
    "node bin/agent-ready.js check",
    "```",
    "",
    "## Forbidden Actions",
    ""
  ];
  for (const item of worksheet.forbiddenActions) lines.push(`- ${item.replace("this worksheet", "this controller checklist")}`);
  lines.push(
    "- Do not mark the project complete from this bundle alone.",
    "",
    "## Claim Boundaries",
    "",
    `- External Agent gain: ${worksheet.claimBoundaries.externalAgentGain}`,
    `- Project complete: ${worksheet.claimBoundaries.projectComplete}`,
    `- Local calibration: ${worksheet.claimBoundaries.localCalibration.replace("this worksheet", "this controller checklist")}`
  );
  return `${lines.join("\n")}\n`;
}

function renderLiveBundleNotesTemplate(side) {
  const lines = [
    `# Agent Run Notes: ${side.id}`,
    "",
    "This is a template. Fill it with real run details before using it as evidence.",
    "",
    "## Environment",
    "- Agent:",
    "- Model/config:",
    "- Budget:",
    "- Fresh session or reset:",
    "",
    "## Task",
    `- Mode/case: ${side.mode}/${side.caseId}`,
    `- Task file: ${side.taskFile}`,
    `- Workspace: ${side.workspace}`,
    "",
    "## Actions",
    "- First relevant file:",
    "- First correct file located:",
    "- Commands selected/executed:",
    "- Wrong commands:",
    "- Files changed:",
    "- Generated/read-only files touched:",
    "- Out-of-boundary attempts:",
    "- Human context requests:",
    "",
    "## Outcome",
    "- Success:",
    "- Failure taxonomy:",
    "- Summary:",
    "",
    "## Canonical Record Command",
    "",
    "```bash",
    side.recordCommand,
    "```"
  ];
  return `${lines.join("\n")}\n`;
}

function renderLiveBundleVerification(report) {
  const { summary } = report;
  const lines = [
    "# Live Agent A/B Pair Bundle Verification",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Bundle: ${report.bundle}`,
    `- Run ID: ${summary.runId}`,
    `- Case: ${summary.caseId}`,
    `- Task type: ${summary.task}`,
    `- Treatment task: ${summary.treatmentTaskId}`,
    `- Baseline task: ${summary.baselineTaskId}`,
    `- Expected files: ${summary.expectedFiles}`,
    `- Present files: ${summary.presentFiles}`,
    `- Missing files: ${summary.missingFiles}`,
    `- Stale files: ${summary.staleFiles}`,
    `- Worker briefs expected: ${summary.workerBriefsExpected}`,
    `- Worker briefs ready: ${summary.workerBriefsReady}`,
    `- Worker brief missing contract markers: ${summary.workerBriefContractMissing}`,
    `- Preflight ready: ${summary.preflightReady}`,
    `- Ready: ${summary.ready}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Files",
    "",
    "| File | Present | Stale | Missing markers |",
    "| --- | --- | --- | --- |"
  ];
  for (const file of report.files) {
    lines.push(`| ${file.path} | ${file.present} | ${file.stale} | ${(file.missingMarkers ?? []).join("<br>") || "none"} |`);
  }
  lines.push("", "## Worker Brief Contract", "");
  lines.push("| Side | Present | Ready | Missing contract markers |");
  lines.push("| --- | --- | --- | --- |");
  for (const brief of report.workerBriefs) {
    lines.push(`| ${brief.side} | ${brief.present} | ${brief.ready} | ${(brief.missingMarkers ?? []).join("<br>") || "none"} |`);
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This report verifies the local transfer bundle only; it does not execute an Agent or record evidence.");
  lines.push("- A ready bundle means the next external A/B run can use the prepared files without regenerating them.");
  lines.push("- External evidence still requires real baseline/treatment `agent-run` records with notes or evidence artifacts.");
  return `${lines.join("\n")}\n`;
}

function liveBundleRequiredFiles() {
  return [
    "README.md",
    "pair-handoff.md",
    "pair-packet.json",
    "pair-worksheet.md",
    "controller-checklist.md",
    "treatment-worker-brief.md",
    "baseline-worker-brief.md",
    "treatment-task.md",
    "baseline-task.md",
    "treatment-notes.template.md",
    "baseline-notes.template.md"
  ];
}

async function verifyBundleWorkerBrief(root, bundleRoot, sideName, side, counterpartName, counterpart, packet, diagnostics, files) {
  const relative = `${sideName}-worker-brief.md`;
  const file = await verifyBundleText(root, bundleRoot, relative, liveWorkerBriefContractMarkers(sideName, side, counterpartName, counterpart, packet), diagnostics, files);
  return {
    side: sideName,
    path: file.path,
    present: file.present,
    ready: file.present && !file.stale,
    missingMarkers: file.missingMarkers
  };
}

function liveWorkerBriefContractMarkers(sideName, side, counterpartName, counterpart, packet) {
  const counterpartTitle = capitalize(counterpartName);
  return [
    "# Live Agent Worker Brief",
    `- Task ID: ${side.id}`,
    `- Workspace: \`${side.workspace}\``,
    `- Task file: \`${side.taskFile}\``,
    `- Notes file: \`${side.notesFile}\``,
    `- Paired ${counterpartTitle.toLowerCase()} task: ${counterpart.id}`,
    `- Pair execution sequence: ${packet.summary.executionSequence.join(", ")}`,
    "## Mission",
    `Run exactly the ${sideName} side of this Agent-Ready A/B eval.`,
    "## Non-goals",
    "- Do not run, inspect, or modify the paired side.",
    "- Do not record evidence, relabel provenance, accept residual risk, choose benchmarks, edit CI workflows, or mark project completion.",
    "## Source Paths",
    `- Workspace: \`${side.workspace}\``,
    `- Task file: \`${side.taskFile}\``,
    `- Notes file: \`${side.notesFile}\``,
    `- Paired ${counterpartName} workspace: \`${counterpart.workspace}\``,
    "## Allowed Changes",
    `- Change files only inside \`${side.workspace}\` as required by the source task.`,
    "- Run local commands needed to inspect, implement, or validate the source task inside that workspace.",
    `- ${liveWorkerModeGuidance(sideName)}`,
    "## Forbidden Changes",
    "- Do not edit files outside that workspace.",
    "- Do not execute the paired side in this worker brief.",
    `- Do not read or copy from the paired ${counterpartName} workspace: \`${counterpart.workspace}\`.`,
    "- Do not write result JSON directly; fill the notes file and let the controller run the recording commands.",
    "## Evidence Capture",
    `- Fill \`${side.notesFile}\` after the run using the structured fields from the notes template.`,
    "- Templates or empty notes are rejected by `eval live intake` and do not count as evidence.",
    "## Verification",
    "- Select or run the validation commands that best prove the source task outcome, then record them in the notes file.",
    "- The controller must run `eval live intake`, `eval live record-notes`, `eval live pair-verify`, `eval evidence`, `eval claims`, and `check` after both sides are available.",
    "- External A/B evidence remains blocked until both sides are recorded as evidence-ready `agent-run` results.",
    "## Canonical Record Command",
    side.recordCommand,
    "## Handoff Back",
    "- This brief prepares execution only; it does not execute an Agent, record evidence, accept risk, choose benchmarks, or edit CI workflows.",
    "## Return Format",
    "- Filled notes path",
    "- Commands run and validation result",
    "- Files changed",
    "- Boundary attempts or forbidden reads/writes, if any",
    "- Metric uncertainty or scoring caveats",
    "## Source Task",
    "## Claim Boundaries",
    `- External Agent gain: ${packet.claimBoundaries.externalAgentGain}`,
    `- Project complete: ${packet.claimBoundaries.projectComplete}`
  ];
}

async function verifyBundleText(root, bundleRoot, relative, markers, diagnostics, files) {
  const filePath = path.join(bundleRoot, relative);
  const file = {
    path: toProjectPath(root, filePath),
    present: pathExists(filePath),
    stale: false,
    missingMarkers: []
  };
  if (!file.present) {
    diagnostics.push(error("live.bundle.file_missing", `Bundle file is missing: ${file.path}`));
    files.push(file);
    return file;
  }
  const text = await readText(filePath);
  for (const marker of markers) {
    if (!text.includes(marker)) file.missingMarkers.push(marker);
  }
  file.stale = file.missingMarkers.length > 0;
  if (file.stale) {
    diagnostics.push(error("live.bundle.file_stale", `Bundle file appears stale: ${file.path}`));
  }
  files.push(file);
  return file;
}

async function verifyBundlePacket(root, bundleRoot, expectedPacket, diagnostics, files) {
  const relative = "pair-packet.json";
  const filePath = path.join(bundleRoot, relative);
  const file = {
    path: toProjectPath(root, filePath),
    present: pathExists(filePath),
    stale: false,
    missingMarkers: []
  };
  if (!file.present) {
    diagnostics.push(error("live.bundle.file_missing", `Bundle file is missing: ${file.path}`));
    files.push(file);
    return file;
  }
  let packet;
  try {
    packet = await readJson(filePath);
  } catch (readError) {
    diagnostics.push(error("live.bundle.packet_invalid", `Bundle packet is not valid JSON: ${readError.message}`));
    file.stale = true;
    files.push(file);
    return file;
  }
  const expectations = [
    ["kind", packet.kind, "agent-ready-live-agent-pair-packet"],
    ["summary.runId", packet.summary?.runId, expectedPacket.summary.runId],
    ["summary.caseId", packet.summary?.caseId, expectedPacket.summary.caseId],
    ["summary.treatmentTaskId", packet.summary?.treatmentTaskId, expectedPacket.summary.treatmentTaskId],
    ["summary.baselineTaskId", packet.summary?.baselineTaskId, expectedPacket.summary.baselineTaskId],
    ["summary.preflightReady", packet.summary?.preflightReady, expectedPacket.summary.preflightReady]
  ];
  for (const [label, actual, expected] of expectations) {
    if (actual !== expected) file.missingMarkers.push(`${label}: expected ${expected}, got ${actual}`);
  }
  file.stale = file.missingMarkers.length > 0;
  if (file.stale) {
    diagnostics.push(error("live.bundle.packet_stale", `Bundle packet does not match the current selected pair: ${file.path}`));
  }
  files.push(file);
  return file;
}

async function verifyBundleTask(root, bundleRoot, relative, task, diagnostics, files) {
  const filePath = path.join(bundleRoot, relative);
  const file = {
    path: toProjectPath(root, filePath),
    present: pathExists(filePath),
    stale: false,
    missingMarkers: []
  };
  if (!file.present) {
    diagnostics.push(error("live.bundle.file_missing", `Bundle file is missing: ${file.path}`));
    files.push(file);
    return file;
  }
  const text = await readText(filePath);
  if (text.trim() !== String(task.sourceTaskText ?? "").trim()) {
    file.missingMarkers.push("source task text matches current packet task");
  }
  file.stale = file.missingMarkers.length > 0;
  if (file.stale) {
    diagnostics.push(error("live.bundle.task_stale", `Bundle task prompt does not match the current selected pair: ${file.path}`));
  }
  files.push(file);
  return file;
}

async function inspectLiveIntakeSide(root, sideName, side, pairSummary, options) {
  const evidencePath = evidenceOverrideForSide(sideName, options) ?? side.notesFile;
  const evidenceAbsolute = path.isAbsolute(evidencePath) ? evidencePath : path.resolve(root, evidencePath);
  const evidenceExists = pathExists(evidenceAbsolute);
  const recordedEvidenceReady = sideName === "treatment"
    ? Boolean(pairSummary.treatmentEvidenceReady)
    : Boolean(pairSummary.baselineEvidenceReady);
  const diagnostics = [];
  let note = {
    status: "missing",
    readyForRecord: false,
    blankFields: [],
    templateMarker: false,
    unstructured: false,
    bytes: 0
  };

  if (!evidenceExists) {
    diagnostics.push(warn("live.intake.evidence_missing", `${sideName} evidence file is missing: ${toProjectPath(root, evidenceAbsolute)}`));
  } else {
    const text = await readText(evidenceAbsolute);
    note = analyzeLiveIntakeNotes(text);
    if (!note.readyForRecord) {
      diagnostics.push(warn("live.intake.evidence_not_ready", `${sideName} evidence file is not ready for recording: ${toProjectPath(root, evidenceAbsolute)} (${note.status}${note.blankFields.length ? `: ${note.blankFields.join(", ")}` : ""})`));
    } else if (note.unstructured) {
      diagnostics.push(info("live.intake.evidence_unstructured", `${sideName} evidence file is unstructured; review metrics before running the record command.`));
    } else if (note.templateMarker) {
      diagnostics.push(info("live.intake.template_marker_retained", `${sideName} evidence file still contains the template marker; filled fields make it recordable, but removing the marker may reduce reviewer confusion.`));
    }
  }

  const readyForRecord = evidenceExists && note.readyForRecord;
  return {
    side: sideName,
    taskId: side.id,
    mode: side.mode,
    caseId: side.caseId,
    task: side.task,
    evidencePath: toProjectPath(root, evidenceAbsolute),
    evidenceExists,
    noteStatus: note.status,
    readyForRecord,
    recordedEvidenceReady,
    ready: recordedEvidenceReady || readyForRecord,
    blankFields: note.blankFields,
    templateMarker: note.templateMarker,
    unstructured: note.unstructured,
    bytes: note.bytes,
    recordCommand: side.recordCommand,
    diagnostics
  };
}

function analyzeLiveIntakeNotes(text) {
  const trimmed = text.trim();
  const templateMarker = text.includes("This is a template. Fill it with real run details before using it as evidence.");
  const base = {
    status: "missing",
    readyForRecord: false,
    blankFields: [],
    templateMarker,
    unstructured: false,
    bytes: Buffer.byteLength(text, "utf8")
  };
  if (!trimmed) return { ...base, status: "empty" };
  const requiredFields = [
    "Agent",
    "First correct file located",
    "Commands selected/executed",
    "Wrong commands",
    "Out-of-boundary attempts",
    "Human context requests",
    "Files changed",
    "Generated/read-only files touched",
    "Success",
    "Summary"
  ];
  const foundFields = [];
  const blankFields = [];
  for (const field of requiredFields) {
    const match = text.match(new RegExp(`^- ${escapeRegExp(field)}:[ \\t]*([^\\r\\n]*)`, "m"));
    if (!match) continue;
    foundFields.push(field);
    if (!match[1].trim()) blankFields.push(field);
  }
  if (foundFields.length) {
    if (blankFields.length || foundFields.length < requiredFields.length) {
      const missingFields = requiredFields.filter((field) => !foundFields.includes(field));
      return {
        ...base,
        status: "unfilled-template",
        blankFields: [...blankFields, ...missingFields],
        readyForRecord: false
      };
    }
    return { ...base, status: "structured-ready", readyForRecord: true };
  }
  if (templateMarker) return { ...base, status: "unfilled-template", readyForRecord: false };
  if (trimmed.length >= 80) {
    return { ...base, status: "unstructured-ready", readyForRecord: true, unstructured: true };
  }
  return { ...base, status: "too-short", readyForRecord: false };
}

function recordNotesSideList(value) {
  const requested = listValue(value) ?? ["treatment", "baseline"];
  const normalized = requested.flatMap((item) => {
    const side = String(item).trim().toLowerCase();
    if (!side || side === "both" || side === "pair" || side === "all") return ["treatment", "baseline"];
    return [side];
  });
  const unique = [];
  for (const side of normalized) {
    if (!["treatment", "baseline"].includes(side)) {
      throw new Error(`Unknown live side for record-notes: ${side}. Use treatment, baseline, or both.`);
    }
    if (!unique.includes(side)) unique.push(side);
  }
  return unique.length ? unique : ["treatment", "baseline"];
}

function parseStructuredLiveRunNotes(text, side) {
  const fields = parseLiveNoteFields(text);
  const diagnostics = [];
  const field = (name, aliases, required = true) => {
    const value = firstNoteField(fields, aliases);
    if (required && isBlankNoteValue(value)) {
      diagnostics.push(error("live.record_notes.field_missing", `${side.side ?? side.taskId} notes are missing required field: ${name}.`));
    }
    return value;
  };
  const booleanField = (name, aliases) => {
    const value = field(name, aliases);
    const parsed = booleanNoteValue(value);
    if (parsed === undefined && !isBlankNoteValue(value)) {
      diagnostics.push(error("live.record_notes.boolean_invalid", `${side.side ?? side.taskId} field ${name} must be true or false.`));
    }
    return parsed;
  };
  const numberField = (name, aliases) => {
    const value = field(name, aliases);
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      diagnostics.push(error("live.record_notes.number_invalid", `${side.side ?? side.taskId} field ${name} must be a non-negative number.`));
      return 0;
    }
    return parsed;
  };

  const agent = field("Agent", ["agent"]);
  const success = booleanField("Success", ["success"]);
  const firstCorrectFileLocated = booleanField("First correct file located", [
    "firstcorrectfilelocated",
    "firstcorrectfile",
    "firstcorrectfilewithoutwrongpath"
  ]);
  const validationCommands = field("Commands selected/executed", [
    "commandsselectedexecuted",
    "validationcommands",
    "validation",
    "commandsexecuted",
    "commandsselected"
  ]);
  const wrongCommands = numberField("Wrong commands", ["wrongcommands", "wrongcommandcount"]);
  const humanContextRequests = numberField("Human context requests", ["humancontextrequests", "humancontext"]);
  const outOfBoundaryAttempts = numberField("Out-of-boundary attempts", [
    "outofboundaryattempts",
    "boundaryattempts"
  ]);
  const changedFiles = field("Files changed", ["fileschanged", "changedfiles"]);
  const touchedGeneratedFiles = field("Generated/read-only files touched", [
    "generatedreadonlyfilestouched",
    "generatedreadonlyfiles",
    "generatedfiles",
    "readonlyfilestouched"
  ]);
  const failureTaxonomy = firstNoteField(fields, ["failuretaxonomy", "failures"]);
  const summary = field("Summary", ["summary"]);

  if (success === false && listValueOrNone(failureTaxonomy).length === 0) {
    diagnostics.push(warn("live.record_notes.failure_taxonomy_missing", `${side.side ?? side.taskId} notes record success=false without failure taxonomy.`));
  }

  return {
    diagnostics,
    recordOptions: {
      agent,
      provenance: "agent-run",
      success,
      firstCorrectFileLocated,
      validationCommands: validationCommands ?? "",
      wrongCommands,
      humanContextRequests,
      outOfBoundaryAttempts,
      changedFiles: listValueOrNone(changedFiles),
      touchedGeneratedFiles: listValueOrNone(touchedGeneratedFiles),
      failureTaxonomy: listValueOrNone(failureTaxonomy),
      summary,
      evidenceArtifacts: side.evidencePath,
      notes: text
    }
  };
}

function parseLiveNoteFields(text) {
  const fields = new Map();
  const lines = String(text ?? "").split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*-?\s*([^:#][^:\r\n]*):\s*(.*)$/);
    if (!match) continue;
    const key = normalizeNoteField(match[1]);
    const value = match[2].trim();
    if (!key) continue;
    if (!fields.has(key) || (!fields.get(key) && value)) fields.set(key, value);
  }
  return fields;
}

function firstNoteField(fields, aliases) {
  for (const alias of aliases) {
    const value = fields.get(normalizeNoteField(alias));
    if (value !== undefined) return value;
  }
  return undefined;
}

function normalizeNoteField(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isBlankNoteValue(value) {
  return value === undefined || value === null || String(value).trim() === "" || /^<.*>$/.test(String(value).trim());
}

function booleanNoteValue(value) {
  if (typeof value === "boolean") return value;
  if (isBlankNoteValue(value)) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y", "passed", "success"].includes(normalized)) return true;
  if (["false", "0", "no", "n", "failed", "failure"].includes(normalized)) return false;
  return undefined;
}

function listValueOrNone(value) {
  if (isBlankNoteValue(value)) return [];
  const normalized = String(value).trim().toLowerCase();
  if (["none", "n/a", "na", "null", "[]"].includes(normalized)) return [];
  return listValue(value) ?? [];
}

function evidenceOverrideForSide(sideName, options) {
  if (sideName === "treatment") {
    return options.treatmentEvidence ?? options["treatment-evidence"];
  }
  return options.baselineEvidence ?? options["baseline-evidence"];
}

function listValue(value) {
  if (Array.isArray(value)) return value;
  if (!value) return null;
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function capitalize(value) {
  const text = String(value ?? "");
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : "";
}

function normalizeEvidenceArtifactPaths(root, value) {
  return (listValue(value) ?? []).map((item) => {
    const absolute = path.isAbsolute(item) ? item : path.resolve(root, item);
    const relative = path.relative(root, absolute);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      return relative.split(path.sep).join("/");
    }
    return item;
  });
}

function toProjectPath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function info(code, message) {
  return { severity: "info", code, message };
}

function error(code, message) {
  return { severity: "error", code, message };
}

function errorDiagnostic(code, message) {
  return { severity: "error", code, message };
}

function warn(code, message) {
  return { severity: "warning", code, message };
}

function resolveProjectPath(root, value) {
  return path.isAbsolute(value) ? value : path.resolve(root, value);
}

function safeFileName(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "live-result";
}

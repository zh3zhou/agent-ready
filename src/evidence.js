import path from "node:path";
import { evalBenchmarkLocalRunReport, evalBenchmarkOfficialVerify, evalBenchmarkReport, evalBenchmarkResultsReport } from "./benchmark.js";
import { decisionQueue } from "./decisions.js";
import { pathExists, readJson, writeTextFile } from "./fs-utils.js";
import { evalLiveIntake, evalLivePairVerify, evalLiveReport } from "./live.js";
import { taskCoverage } from "./task-coverage.js";
import { traceCoverage, traceReport } from "./traces.js";
import { buildReadinessSnapshot } from "./readiness.js";

const DEFAULT_RUN = ".agent/evals/runs/latest-materialized/run.json";
const DEFAULT_LIVE_INPUT = ".agent/evals/live/manual-smoke";
const DEFAULT_BENCHMARK_INPUT = ".agent/evals/external/terminal-style";
const DEFAULT_BENCHMARK_LOCAL_RUN_INPUT = ".agent/evals/external/local-runs/local-terminal-style-latest.json";
const DEFAULT_BENCHMARK_RESULTS_INPUT = ".agent/evals/external/results";

export async function evidenceReadiness(root, options = {}) {
  const diagnostics = [];
  const inputOptions = withoutOut(options);
  const materialized = await readMaterializedRun(root, inputOptions, diagnostics);
  const traces = await readTraceEvidence(root, inputOptions, diagnostics);
  const tasks = await readTaskEvidence(root, inputOptions, diagnostics);
  const live = await readLiveEvidence(root, inputOptions, diagnostics);
  const benchmark = await readBenchmarkEvidence(root, inputOptions, diagnostics);
  const decisions = await readDecisionEvidence(root, inputOptions, diagnostics);

  const summary = summarizeEvidence({ materialized, traces, tasks, live, benchmark, decisions });
  const findings = evidenceFindings(summary);
  const readiness = buildReadinessSnapshot({
    product: options.product ?? {
      contractValid: false,
      adaptersCurrent: false,
      validationPlanValid: false,
      doctorBlockingFindings: 1
    },
    lab: {
      enabled: pathExists(path.join(root, ".agent/evals/manifest.json")),
      local: summary.localEvidenceReady,
      live: summary.externalEvidenceReady,
      officialBenchmark: summary.publicBenchmarkReady,
      externalCalibration: summary.externalCalibrationReady,
      freshness: summary.benchmarkSourceManifestFresh && diagnostics.every((item) => item.severity !== "error"),
      auditComplete: false
    },
    ci: options.ci ?? { localStrict: false, remoteWorkflow: false, remoteReady: false },
    decisions: {
      open: summary.humanDecisions,
      approvalRequired: summary.approvalRequired
    },
    diagnostics: [...diagnostics, ...findings],
    sources: {
      materialized: materialized.runPath ?? DEFAULT_RUN,
      live: live.input ?? DEFAULT_LIVE_INPUT,
      benchmark: benchmark.input ?? DEFAULT_BENCHMARK_INPUT
    }
  });
  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-evidence-readiness",
    createdAt: new Date().toISOString(),
    summary,
    readiness,
    diagnostics,
    findings
  };
  report.markdown = renderEvidenceReadiness(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

function withoutOut(options) {
  const { out, ...rest } = options;
  return rest;
}

async function readMaterializedRun(root, options, diagnostics) {
  const runPath = path.resolve(root, options.run ?? DEFAULT_RUN);
  if (!pathExists(runPath)) {
    diagnostics.push(warn("evidence.materialized.missing", "Latest materialized eval run is missing.", { runPath }));
    return { present: false, runPath };
  }
  try {
    const run = await readJson(runPath);
    return {
      present: true,
      runPath,
      runId: run.runId,
      mode: run.mode,
      cases: run.aggregate?.cases ?? 0,
      baselineSuccessRate: run.aggregate?.baselineSuccessRate ?? 0,
      treatmentSuccessRate: run.aggregate?.treatmentSuccessRate ?? 0,
      averageReadinessGain: run.aggregate?.averageReadinessGain ?? 0,
      treatmentRisks: Object.values(run.aggregate?.failures ?? {}).reduce((sum, value) => sum + Number(value ?? 0), 0)
    };
  } catch (error) {
    diagnostics.push(errorDiagnostic("evidence.materialized.invalid", `Cannot read materialized eval run: ${error.message}`, { runPath }));
    return { present: false, runPath };
  }
}

async function readTraceEvidence(root, options, diagnostics) {
  try {
    const report = await traceReport(root, { input: options.traceInput ?? options.input });
    const coverage = await traceCoverage(root, { input: options.traceInput ?? options.input });
    const traceProvenance = countByProvenance(report.traces.map((trace) => provenanceKindForTrace(trace)));
    return {
      report,
      coverage,
      traces: report.aggregate.traces,
      manualTraces: traceProvenance["manual-simulation"],
      deterministicTraces: traceProvenance["deterministic-simulation"],
      agentRunTraces: traceProvenance["agent-run"],
      readOnlyReviewTraces: traceProvenance["read-only-agent-review"],
      unknownTraces: traceProvenance.unknown,
      casesWithBothModes: coverage.summary.casesWithBothModes,
      manifestCases: coverage.summary.manifestCases,
      bothModesCoverageRate: coverage.summary.bothModesCoverageRate
    };
  } catch (error) {
    diagnostics.push(warn("evidence.traces.unavailable", `Cannot read trace evidence: ${error.message}`));
    return { traces: 0, manualTraces: 0, deterministicTraces: 0, agentRunTraces: 0, readOnlyReviewTraces: 0, unknownTraces: 0, casesWithBothModes: 0, manifestCases: 0, bothModesCoverageRate: 0 };
  }
}

async function readTaskEvidence(root, options, diagnostics) {
  try {
    const report = await taskCoverage(root, {
      traceInput: options.traceInput,
      liveInput: options.liveInput ?? options.live
    });
    return {
      report,
      expectedTasks: report.summary.expectedTasks,
      manifestTasksCovered: report.summary.manifestTasksCovered,
      traceTasksWithBothModes: report.summary.traceTasksWithBothModes,
      liveTasksWithBothModes: report.summary.liveTasksWithBothModes,
      traceDiagnostics: report.summary.traceDiagnostics ?? 0,
      traceDiagnosticErrors: report.summary.traceDiagnosticErrors ?? 0,
      traceDiagnosticWarnings: report.summary.traceDiagnosticWarnings ?? 0,
      liveDiagnostics: report.summary.liveDiagnostics ?? 0,
      liveDiagnosticErrors: report.summary.liveDiagnosticErrors ?? 0,
      liveDiagnosticWarnings: report.summary.liveDiagnosticWarnings ?? 0
    };
  } catch (error) {
    diagnostics.push(warn("evidence.tasks.unavailable", `Cannot read task coverage evidence: ${error.message}`));
    return { expectedTasks: 0, manifestTasksCovered: 0, traceTasksWithBothModes: 0, liveTasksWithBothModes: 0, traceDiagnostics: 0, traceDiagnosticErrors: 0, traceDiagnosticWarnings: 0, liveDiagnostics: 0, liveDiagnosticErrors: 0, liveDiagnosticWarnings: 0 };
  }
}

async function readLiveEvidence(root, options, diagnostics) {
  const input = path.resolve(root, options.liveInput ?? options.live ?? DEFAULT_LIVE_INPUT);
  if (!pathExists(path.join(input, "manifest.json"))) {
    diagnostics.push(warn("evidence.live.missing", "Live/manual eval protocol is missing.", { input }));
    return { input, tasks: 0, completedTasks: 0, manualResults: 0, agentRunResults: 0, readOnlyReviewResults: 0, unknownResults: 0, externalResults: 0, complete: false };
  }
  try {
    const report = await evalLiveReport(root, { input });
    const intake = await readLiveIntakeEvidence(root, input, diagnostics);
    const selectedPair = await readLiveSelectedPairEvidence(root, input, diagnostics);
    const records = report.resultRecords ?? [];
    const liveProvenance = countByProvenance(records.map((record) => provenanceKindForLiveResult(record)));
    const manualResults = liveProvenance["manual-simulation"] + liveProvenance["deterministic-simulation"];
    const agentRunResults = liveProvenance["agent-run"];
    const agentRunEvidenceReadyResults = report.summary.agentRunEvidenceReadyResults ?? agentRunResults;
    const agentRunEvidenceGaps = report.summary.agentRunEvidenceGaps ?? Math.max(0, agentRunResults - agentRunEvidenceReadyResults);
    const agentRunEvidenceReadyPairs = report.summary.agentRunEvidenceReadyPairs ?? 0;
    const agentRunEvidencePairGaps = report.summary.agentRunEvidencePairGaps ?? 0;
    return {
      report,
      input,
      tasks: report.summary.tasks,
      completedTasks: report.summary.completedTasks,
      manualResults,
      agentRunResults,
      agentRunEvidenceReadyResults,
      agentRunEvidenceGaps,
      agentRunEvidenceReadyPairs,
      agentRunEvidencePairGaps,
      rawNoteExpectedFiles: intake.summary?.expectedEvidenceFiles ?? 0,
      rawNoteFilesPresent: intake.summary?.evidenceFilesPresent ?? 0,
      rawNoteRecordableSides: intake.summary?.recordableSides ?? 0,
      rawNoteRecordedEvidenceReadySides: intake.summary?.recordedEvidenceReadySides ?? 0,
      rawNoteReady: Boolean(intake.summary?.ready),
      rawNoteDiagnostics: intake.summary?.diagnostics ?? 0,
      rawNoteWarnings: intake.summary?.warnings ?? 0,
      rawNoteErrors: intake.summary?.errors ?? 0,
      selectedPairRecorded: Boolean(selectedPair.summary?.pairRecorded),
      selectedPairComparable: Boolean(selectedPair.summary?.comparable),
      selectedPairAgentRun: Boolean(selectedPair.summary?.pairAgentRun),
      selectedPairAgentRunRecordedSides: selectedPair.summary?.agentRunRecordedSides ?? 0,
      selectedPairEvidenceReadyAgentRunSides: selectedPair.summary?.evidenceReadyAgentRunSides ?? 0,
      selectedPairEvidenceReady: Boolean(selectedPair.summary?.pairEvidenceReady),
      selectedPairExternalEvidenceReady: Boolean(selectedPair.summary?.externalEvidenceReady),
      readOnlyReviewResults: liveProvenance["read-only-agent-review"],
      unknownResults: liveProvenance.unknown,
      externalResults: agentRunEvidenceReadyResults,
      externalPairs: agentRunEvidenceReadyPairs,
      complete: report.summary.complete
    };
  } catch (error) {
    diagnostics.push(warn("evidence.live.unavailable", `Cannot read live/manual evidence: ${error.message}`, { input }));
    return { input, tasks: 0, completedTasks: 0, manualResults: 0, agentRunResults: 0, rawNoteExpectedFiles: 0, rawNoteFilesPresent: 0, rawNoteRecordableSides: 0, rawNoteRecordedEvidenceReadySides: 0, rawNoteReady: false, rawNoteDiagnostics: 0, rawNoteWarnings: 0, rawNoteErrors: 0, selectedPairRecorded: false, selectedPairComparable: false, selectedPairAgentRun: false, selectedPairAgentRunRecordedSides: 0, selectedPairEvidenceReadyAgentRunSides: 0, selectedPairEvidenceReady: false, selectedPairExternalEvidenceReady: false, readOnlyReviewResults: 0, unknownResults: 0, externalResults: 0, complete: false };
  }
}

async function readLiveIntakeEvidence(root, input, diagnostics) {
  try {
    return await evalLiveIntake(root, { input });
  } catch (error) {
    diagnostics.push(warn("evidence.live_intake.unavailable", `Cannot read live Agent raw-note intake evidence: ${error.message}`, { input }));
    return {
      summary: {
        expectedEvidenceFiles: 0,
        evidenceFilesPresent: 0,
        recordableSides: 0,
        recordedEvidenceReadySides: 0,
        ready: false,
        diagnostics: 0,
        warnings: 0,
        errors: 0
      }
    };
  }
}

async function readLiveSelectedPairEvidence(root, input, diagnostics) {
  try {
    return await evalLivePairVerify(root, { input });
  } catch (error) {
    diagnostics.push(warn("evidence.live_pair.unavailable", `Cannot read selected live Agent A/B pair verification: ${error.message}`, { input }));
    return {
      summary: {
        pairRecorded: false,
        comparable: false,
        pairAgentRun: false,
        agentRunRecordedSides: 0,
        evidenceReadyAgentRunSides: 0,
        pairEvidenceReady: false,
        externalEvidenceReady: false
      }
    };
  }
}

async function readBenchmarkEvidence(root, options, diagnostics) {
  const input = path.resolve(root, options.benchmarkInput ?? options.benchmark ?? DEFAULT_BENCHMARK_INPUT);
  const results = await readBenchmarkResultsEvidence(root, options, diagnostics);
  if (!pathExists(path.join(input, "manifest.json"))) {
    diagnostics.push(warn("evidence.benchmark.missing", "Terminal-style benchmark export is missing.", { input }));
    return { input, tasks: 0, complete: false, sourceManifestFresh: false, ...results };
  }
  try {
    const report = await evalBenchmarkReport(root, { input, requireAllCases: true });
    const localRun = await evalBenchmarkLocalRunReport(root, {
      input,
      runInput: options.benchmarkLocalRunInput ?? options["benchmark-local-run-input"] ?? DEFAULT_BENCHMARK_LOCAL_RUN_INPUT,
      resultsInput: options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_BENCHMARK_RESULTS_INPUT
    });
    return {
      report,
      localRun,
      input,
      tasks: report.summary.tasks,
      complete: report.summary.complete,
      sourceManifestFresh: report.summary.sourceManifestFresh,
      localRunComplete: localRun.summary.complete,
      localRunTasks: localRun.summary.tasks,
      localRunPassed: localRun.summary.passed,
      localRunRecorded: localRun.summary.recorded,
      localRunDiagnostics: localRun.diagnostics.length,
      ...results
    };
  } catch (error) {
    diagnostics.push(warn("evidence.benchmark.unavailable", `Cannot read benchmark export evidence: ${error.message}`, { input }));
    return { input, tasks: 0, complete: false, sourceManifestFresh: false, ...results };
  }
}

async function readBenchmarkResultsEvidence(root, options, diagnostics) {
  const input = path.resolve(root, options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_BENCHMARK_RESULTS_INPUT);
  try {
    const report = await evalBenchmarkResultsReport(root, { input });
    const official = await readBenchmarkOfficialEvidence(root, options, input, diagnostics);
    return {
      resultsReport: report,
      resultRecords: report.summary.records,
      officialResults: report.summary.officialResults,
      officialComparableResults: report.summary.officialComparableResults,
      resultDiagnostics: report.diagnostics.length,
      resultsComplete: report.summary.complete,
      ...official
    };
  } catch (error) {
    diagnostics.push(warn("evidence.benchmark_results.unavailable", `Cannot read benchmark result registry: ${error.message}`, { input }));
    return {
      resultsReport: null,
      resultRecords: 0,
      officialResults: 0,
      officialComparableResults: 0,
      selectedRunner: null,
      firstOfficialCandidateForDiscussion: null,
      officialRecords: 0,
      officialNotComparable: 0,
      localCustomRecords: 0,
      resultDiagnostics: 0,
      resultsComplete: false
    };
  }
}

async function readBenchmarkOfficialEvidence(root, options, resultsInput, diagnostics) {
  try {
    const report = await evalBenchmarkOfficialVerify(root, {
      input: options.benchmarkInput ?? options.benchmark ?? DEFAULT_BENCHMARK_INPUT,
      resultsInput,
      runner: options.runner ?? options.candidate
    });
    return {
      officialReport: report,
      selectedRunner: report.summary.selectedRunner,
      firstOfficialCandidateForDiscussion: report.summary.firstOfficialCandidateForDiscussion,
      officialRecords: report.summary.officialRecords,
      officialNotComparable: report.summary.officialNotComparable,
      localCustomRecords: report.summary.localCustomRecords
    };
  } catch (error) {
    diagnostics.push(warn("evidence.benchmark_official.unavailable", `Cannot read official benchmark verification: ${error.message}`, { resultsInput }));
    return {
      officialReport: null,
      selectedRunner: null,
      firstOfficialCandidateForDiscussion: null,
      officialRecords: 0,
      officialNotComparable: 0,
      localCustomRecords: 0
    };
  }
}

async function readDecisionEvidence(root, options, diagnostics) {
  try {
    const report = await decisionQueue(root, options);
    return {
      report,
      items: report.summary.items,
      needsHumanDecision: report.summary.needsHumanDecision,
      approvalRequired: report.summary.approvalRequired,
      externalEvidenceNeeded: report.summary.externalEvidenceNeeded
    };
  } catch (error) {
    diagnostics.push(warn("evidence.decisions.unavailable", `Cannot read decision queue: ${error.message}`));
    return { items: 0, needsHumanDecision: 0, approvalRequired: 0, externalEvidenceNeeded: 0 };
  }
}

function summarizeEvidence({ materialized, traces, tasks, live, benchmark, decisions }) {
  const taskCoverageClean = (tasks.traceDiagnosticErrors ?? 0) === 0 &&
    (tasks.liveDiagnosticErrors ?? 0) === 0;
  const localEvidenceReady = Boolean(
    materialized.present &&
    materialized.cases > 0 &&
    traces.manifestCases > 0 &&
    traces.casesWithBothModes === traces.manifestCases &&
    tasks.expectedTasks > 0 &&
    tasks.manifestTasksCovered === tasks.expectedTasks &&
    tasks.traceTasksWithBothModes === tasks.expectedTasks &&
    tasks.liveTasksWithBothModes === tasks.expectedTasks &&
    taskCoverageClean &&
    live.complete &&
    benchmark.complete &&
    benchmark.sourceManifestFresh &&
    benchmark.localRunComplete
  );
  const externalEvidenceReady = live.externalPairs > 0;
  const publicBenchmarkReady = benchmark.officialResults > 0;
  const externalCalibrationReady = externalEvidenceReady && publicBenchmarkReady;
  return {
    evidenceLevel: externalCalibrationReady
      ? "external-calibrated"
      : localEvidenceReady
        ? "local-calibrated"
        : "local-draft",
    localEvidenceReady,
    externalEvidenceReady,
    publicBenchmarkReady,
    externalCalibrationReady,
    materializedRunPresent: Boolean(materialized.present),
    materializedCases: materialized.cases ?? 0,
    treatmentSuccessRate: materialized.treatmentSuccessRate ?? 0,
    treatmentRisks: materialized.treatmentRisks ?? 0,
    traceSamples: traces.traces ?? 0,
    traceManualSamples: traces.manualTraces ?? 0,
    traceDeterministicSamples: traces.deterministicTraces ?? 0,
    traceAgentRunSamples: traces.agentRunTraces ?? 0,
    traceReadOnlyReviewSamples: traces.readOnlyReviewTraces ?? 0,
    traceUnknownSamples: traces.unknownTraces ?? 0,
    traceNonManualSamples: traces.agentRunTraces ?? 0,
    traceCasesWithBothModes: traces.casesWithBothModes ?? 0,
    traceManifestCases: traces.manifestCases ?? 0,
    taskTypesExpected: tasks.expectedTasks ?? 0,
    taskTypesWithTraceAB: tasks.traceTasksWithBothModes ?? 0,
    taskTypesWithLiveAB: tasks.liveTasksWithBothModes ?? 0,
    taskCoverageTraceDiagnostics: tasks.traceDiagnostics ?? 0,
    taskCoverageTraceDiagnosticErrors: tasks.traceDiagnosticErrors ?? 0,
    taskCoverageTraceDiagnosticWarnings: tasks.traceDiagnosticWarnings ?? 0,
    taskCoverageLiveDiagnostics: tasks.liveDiagnostics ?? 0,
    taskCoverageLiveDiagnosticErrors: tasks.liveDiagnosticErrors ?? 0,
    taskCoverageLiveDiagnosticWarnings: tasks.liveDiagnosticWarnings ?? 0,
    liveTasks: live.tasks ?? 0,
    liveCompletedTasks: live.completedTasks ?? 0,
    liveManualResults: live.manualResults ?? 0,
    liveAgentRunResults: live.agentRunResults ?? 0,
    liveAgentRunEvidenceReadyResults: live.agentRunEvidenceReadyResults ?? 0,
    liveAgentRunEvidenceGaps: live.agentRunEvidenceGaps ?? 0,
    liveAgentRunEvidenceReadyPairs: live.agentRunEvidenceReadyPairs ?? 0,
    liveAgentRunEvidencePairGaps: live.agentRunEvidencePairGaps ?? 0,
    liveRawNoteExpectedFiles: live.rawNoteExpectedFiles ?? 0,
    liveRawNoteFilesPresent: live.rawNoteFilesPresent ?? 0,
    liveRawNoteRecordableSides: live.rawNoteRecordableSides ?? 0,
    liveRawNoteRecordedEvidenceReadySides: live.rawNoteRecordedEvidenceReadySides ?? 0,
    liveRawNoteReady: Boolean(live.rawNoteReady),
    liveRawNoteDiagnostics: live.rawNoteDiagnostics ?? 0,
    liveRawNoteWarnings: live.rawNoteWarnings ?? 0,
    liveRawNoteErrors: live.rawNoteErrors ?? 0,
    liveSelectedPairRecorded: Boolean(live.selectedPairRecorded),
    liveSelectedPairComparable: Boolean(live.selectedPairComparable),
    liveSelectedPairAgentRun: Boolean(live.selectedPairAgentRun),
    liveSelectedPairAgentRunRecordedSides: live.selectedPairAgentRunRecordedSides ?? 0,
    liveSelectedPairEvidenceReadyAgentRunSides: live.selectedPairEvidenceReadyAgentRunSides ?? 0,
    liveSelectedPairEvidenceReady: Boolean(live.selectedPairEvidenceReady),
    liveSelectedPairExternalEvidenceReady: Boolean(live.selectedPairExternalEvidenceReady),
    liveReadOnlyReviewResults: live.readOnlyReviewResults ?? 0,
    liveUnknownResults: live.unknownResults ?? 0,
    liveExternalResults: live.externalResults ?? 0,
    liveExternalPairs: live.externalPairs ?? 0,
    benchmarkTasks: benchmark.tasks ?? 0,
    benchmarkComplete: Boolean(benchmark.complete),
    benchmarkSourceManifestFresh: Boolean(benchmark.sourceManifestFresh),
    benchmarkLocalRunComplete: Boolean(benchmark.localRunComplete),
    benchmarkLocalRunTasks: benchmark.localRunTasks ?? 0,
    benchmarkLocalRunPassed: benchmark.localRunPassed ?? 0,
    benchmarkLocalRunRecorded: Boolean(benchmark.localRunRecorded),
    benchmarkLocalRunDiagnostics: benchmark.localRunDiagnostics ?? 0,
    benchmarkResultRecords: benchmark.resultRecords ?? 0,
    benchmarkResultDiagnostics: benchmark.resultDiagnostics ?? 0,
    benchmarkResultsComplete: Boolean(benchmark.resultsComplete),
    officialBenchmarkSelectedRunner: benchmark.selectedRunner ?? null,
    officialBenchmarkFirstCandidateForDiscussion: benchmark.firstOfficialCandidateForDiscussion ?? null,
    officialBenchmarkRecords: benchmark.officialRecords ?? 0,
    officialBenchmarkResults: benchmark.officialResults ?? 0,
    officialBenchmarkComparableResults: benchmark.officialComparableResults ?? 0,
    officialBenchmarkNonComparableRecords: benchmark.officialNotComparable ?? 0,
    benchmarkLocalCustomRecords: benchmark.localCustomRecords ?? 0,
    decisionItems: decisions.items ?? 0,
    humanDecisions: decisions.needsHumanDecision ?? 0,
    approvalRequired: decisions.approvalRequired ?? 0,
    externalEvidenceNeeded: decisions.externalEvidenceNeeded ?? 0
  };
}

function evidenceFindings(summary) {
  const findings = [];
  if (!summary.localEvidenceReady) {
    findings.push(errorDiagnostic("evidence.local.incomplete", "Local deterministic, trace, live/manual, and benchmark evidence is not complete."));
  } else {
    findings.push(info("evidence.local.ready", "Local deterministic and simulation-backed evidence is ready for first-pass framework-gain claims."));
  }
  if (!summary.externalEvidenceReady) {
    findings.push(warn("evidence.live_external_pair.missing", "No baseline/treatment live pair is backed by evidence-ready real Agent runs yet."));
  }
  if (summary.taskCoverageTraceDiagnosticErrors > 0 || summary.taskCoverageLiveDiagnosticErrors > 0) {
    findings.push(errorDiagnostic("evidence.task_coverage.diagnostics_error", "Task coverage evidence has warning/error diagnostics and cannot support local-ready evidence until fixed."));
  } else if (summary.taskCoverageTraceDiagnosticWarnings > 0 || summary.taskCoverageLiveDiagnosticWarnings > 0) {
    findings.push(warn("evidence.task_coverage.diagnostics_warning", "Task coverage evidence has warning diagnostics; fix them before treating local evidence as ready."));
  }
  if (summary.liveAgentRunEvidenceGaps > 0) {
    findings.push(warn("evidence.live_agent_run.thin", `${summary.liveAgentRunEvidenceGaps} agent-run result(s) lack raw notes or evidence artifacts and do not count as external evidence.`));
  }
  if (summary.liveRawNoteExpectedFiles > 0 && !summary.liveRawNoteReady) {
    findings.push(warn("evidence.live_raw_notes.not_recordable", `Prepared live Agent raw-note files are not recordable yet: ${summary.liveRawNoteRecordableSides}/${summary.liveRawNoteExpectedFiles} sides recordable.`));
  }
  if (summary.liveSelectedPairRecorded && !summary.liveSelectedPairAgentRun) {
    findings.push(warn("evidence.live_selected_pair.not_agent_run", `Selected live A/B pair is recorded, but only ${summary.liveSelectedPairAgentRunRecordedSides}/2 side(s) are agent-run records.`));
  }
  if (!summary.publicBenchmarkReady) {
    findings.push(warn("evidence.public_benchmark.missing", "No official external benchmark runner result is recorded yet."));
  }
  if (!summary.benchmarkLocalRunComplete) {
    findings.push(warn("evidence.benchmark_local_run.incomplete", "Local terminal-style benchmark run evidence is missing, stale, or incomplete."));
  }
  if (summary.humanDecisions > 0) {
    findings.push(info("evidence.decisions.pending", `${summary.humanDecisions} human decision items remain in the decision queue.`));
  }
  return findings;
}

function renderEvidenceReadiness(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Evidence Readiness",
    "",
    `- Created: ${report.createdAt}`,
    `- Evidence level: ${summary.evidenceLevel}`,
    `- Local evidence ready: ${summary.localEvidenceReady}`,
    `- External evidence ready: ${summary.externalEvidenceReady}`,
    `- Public benchmark ready: ${summary.publicBenchmarkReady}`,
    `- External calibration ready: ${summary.externalCalibrationReady}`,
    `- Materialized cases: ${summary.materializedCases}`,
    `- Treatment success rate: ${summary.treatmentSuccessRate}`,
    `- Treatment risks: ${summary.treatmentRisks}`,
    `- Trace samples: ${summary.traceSamples}`,
    `- Trace agent-run samples: ${summary.traceAgentRunSamples}`,
    `- Trace manual samples: ${summary.traceManualSamples}`,
    `- Trace deterministic samples: ${summary.traceDeterministicSamples}`,
    `- Trace read-only review samples: ${summary.traceReadOnlyReviewSamples}`,
    `- Trace unknown-provenance samples: ${summary.traceUnknownSamples}`,
    `- Trace cases with both modes: ${summary.traceCasesWithBothModes}`,
    `- Task types with trace A/B: ${summary.taskTypesWithTraceAB}`,
    `- Task types with live/manual A/B: ${summary.taskTypesWithLiveAB}`,
    `- Task coverage trace diagnostics: ${summary.taskCoverageTraceDiagnostics} (${summary.taskCoverageTraceDiagnosticErrors} errors, ${summary.taskCoverageTraceDiagnosticWarnings} warnings)`,
    `- Task coverage live diagnostics: ${summary.taskCoverageLiveDiagnostics} (${summary.taskCoverageLiveDiagnosticErrors} errors, ${summary.taskCoverageLiveDiagnosticWarnings} warnings)`,
    `- Live completed tasks: ${summary.liveCompletedTasks}`,
    `- Live manual results: ${summary.liveManualResults}`,
    `- Live agent-run results: ${summary.liveAgentRunResults}`,
    `- Live agent-run evidence-ready results: ${summary.liveAgentRunEvidenceReadyResults}`,
    `- Live agent-run evidence gaps: ${summary.liveAgentRunEvidenceGaps}`,
    `- Live agent-run evidence-ready A/B pairs: ${summary.liveAgentRunEvidenceReadyPairs}`,
    `- Live agent-run A/B pair gaps: ${summary.liveAgentRunEvidencePairGaps}`,
    `- Live raw-note expected files: ${summary.liveRawNoteExpectedFiles}`,
    `- Live raw-note files present: ${summary.liveRawNoteFilesPresent}`,
    `- Live raw-note recordable sides: ${summary.liveRawNoteRecordableSides}`,
    `- Live raw-note recorded evidence-ready sides: ${summary.liveRawNoteRecordedEvidenceReadySides}`,
    `- Live raw-note ready for record-notes: ${summary.liveRawNoteReady}`,
    `- Live raw-note diagnostics: ${summary.liveRawNoteDiagnostics}`,
    `- Live raw-note warnings: ${summary.liveRawNoteWarnings}`,
    `- Live raw-note errors: ${summary.liveRawNoteErrors}`,
    `- Live selected pair recorded: ${summary.liveSelectedPairRecorded}`,
    `- Live selected pair comparable: ${summary.liveSelectedPairComparable}`,
    `- Live selected pair agent-run: ${summary.liveSelectedPairAgentRun}`,
    `- Live selected pair agent-run recorded sides: ${summary.liveSelectedPairAgentRunRecordedSides}/2`,
    `- Live selected pair evidence-ready agent-run sides: ${summary.liveSelectedPairEvidenceReadyAgentRunSides}/2`,
    `- Live selected pair evidence-ready: ${summary.liveSelectedPairEvidenceReady}`,
    `- Live selected pair external evidence ready: ${summary.liveSelectedPairExternalEvidenceReady}`,
    `- Live read-only review results: ${summary.liveReadOnlyReviewResults}`,
    `- Live unknown-provenance results: ${summary.liveUnknownResults}`,
    `- Live external results: ${summary.liveExternalResults}`,
    `- Live external A/B pairs: ${summary.liveExternalPairs}`,
    `- Benchmark tasks: ${summary.benchmarkTasks}`,
    `- Benchmark complete: ${summary.benchmarkComplete}`,
    `- Benchmark source manifest fresh: ${summary.benchmarkSourceManifestFresh}`,
    `- Benchmark local run complete: ${summary.benchmarkLocalRunComplete}`,
    `- Benchmark local run tasks: ${summary.benchmarkLocalRunTasks}`,
    `- Benchmark local run passed: ${summary.benchmarkLocalRunPassed}`,
    `- Benchmark local run recorded: ${summary.benchmarkLocalRunRecorded}`,
    `- Benchmark local run diagnostics: ${summary.benchmarkLocalRunDiagnostics}`,
    `- Benchmark result records: ${summary.benchmarkResultRecords}`,
    `- Benchmark result diagnostics: ${summary.benchmarkResultDiagnostics}`,
    `- Benchmark results complete: ${summary.benchmarkResultsComplete}`,
    `- Official benchmark selected runner: ${summary.officialBenchmarkSelectedRunner ?? "none"}`,
    `- Official benchmark first candidate for discussion: ${summary.officialBenchmarkFirstCandidateForDiscussion ?? "none"}`,
    `- Official benchmark result records: ${summary.officialBenchmarkRecords}`,
    `- Official benchmark results: ${summary.officialBenchmarkResults}`,
    `- Official benchmark comparable results: ${summary.officialBenchmarkComparableResults}`,
    `- Official benchmark non-comparable records: ${summary.officialBenchmarkNonComparableRecords}`,
    `- Benchmark local-custom records: ${summary.benchmarkLocalCustomRecords}`,
    `- Decision items: ${summary.decisionItems}`,
    `- Human decisions: ${summary.humanDecisions}`,
    `- Approval required decisions: ${summary.approvalRequired}`,
    `- External evidence decisions: ${summary.externalEvidenceNeeded}`,
    "",
    "## Findings",
    ""
  ];
  for (const item of report.findings) {
    lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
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
  lines.push("- local-calibrated means the local deterministic, fixture, trace, live/manual, benchmark export, and local benchmark run evidence is structurally complete.");
  lines.push("- external-calibrated additionally requires at least one evidence-ready live-Agent baseline/treatment pair and at least one official external benchmark result.");
  lines.push("- This report does not accept risk, choose a public benchmark target, or edit CI workflows.");
  return `${lines.join("\n")}\n`;
}

function countByProvenance(kinds) {
  const counts = {
    "agent-run": 0,
    "manual-simulation": 0,
    "deterministic-simulation": 0,
    "read-only-agent-review": 0,
    unknown: 0
  };
  for (const kind of kinds) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

function provenanceKindForLiveResult(record) {
  return normalizeProvenanceKind(record?.provenance?.kind ?? record?.trace?.provenance?.kind, {
    agent: record?.trace?.agent,
    notes: record?.notes,
    summary: record?.trace?.outcome?.summary
  });
}

function provenanceKindForTrace(trace) {
  return normalizeProvenanceKind(trace?.provenance?.kind, {
    agent: trace?.agent,
    summary: trace?.outcome?.summary
  });
}

function normalizeProvenanceKind(value, fallback = {}) {
  if (["agent-run", "manual-simulation", "deterministic-simulation", "read-only-agent-review", "unknown"].includes(value)) return value;
  const text = `${fallback.agent ?? ""} ${fallback.notes ?? ""} ${fallback.summary ?? ""}`;
  if (/manual/i.test(text) || /manual simulation|no external Agent invoked|Commands were selected, not executed/i.test(text)) {
    return "manual-simulation";
  }
  return "unknown";
}

function info(code, message, details = {}) {
  return { severity: "info", code, message, details };
}

function warn(code, message, details = {}) {
  return { severity: "warning", code, message, details };
}

function errorDiagnostic(code, message, details = {}) {
  return { severity: "error", code, message, details };
}

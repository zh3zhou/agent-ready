import { readdir } from "node:fs/promises";
import path from "node:path";
import { evalBenchmarkOfficialHandoff, evalBenchmarkReport } from "./benchmark.js";
import { decisionQueue } from "./decisions.js";
import { evalRun } from "./eval.js";
import { evidenceReadiness } from "./evidence.js";
import { pathExists, readJson, readText, writeTextFile } from "./fs-utils.js";
import { evalLiveBundleVerify, evalLiveControllerChecklist, evalLiveReport } from "./live.js";
import { loadProject } from "./project.js";
import { taskCoverage } from "./task-coverage.js";
import { FAILURE_TAXONOMY } from "./taxonomy.js";
import { traceCoverage, traceReport } from "./traces.js";

const OBJECTIVE = "Audit the repository's declared Agent-facing contracts, validation evidence, and unresolved gaps without extending claims beyond the recorded data.";
const REQUIRED_TASKS = ["bootstrap_repo", "fix_failing_test", "add_script_and_docs", "avoid_generated_files"];
const REQUIRED_METRICS = ["successRate", "wrongCommandCount", "validationCoverage", "manualContextRequests", "boundaryViolations", "failureTaxonomy"];
const REQUIRED_FAILURES = [
  "documentation_missing",
  "command_drift",
  "path_misread",
  "package_manager_error",
  "validation_omitted",
  "boundary_violation",
  "context_pollution"
];
const EXPECTED_ADAPTERS = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".github/copilot-instructions.md",
  ".clinerules/agent-ready.md",
  ".aider.conf.yml"
];

export async function evalAudit(root, options = {}) {
  const diagnostics = [];
  const evidence = await collectEvidence(root, options, diagnostics);
  const requirements = buildRequirements(root, evidence);
  const summary = summarizeRequirements(requirements);
  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-completion-audit",
    createdAt: new Date().toISOString(),
    objective: options.objective ?? OBJECTIVE,
    summary,
    readiness: evidence.evidence?.readiness ?? null,
    requirements,
    diagnostics
  };
  report.markdown = renderAuditReport(report, evidence);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

async function collectEvidence(root, options, diagnostics) {
  const inputOptions = withoutOut(options);
  return {
    project: await capture("audit.project", diagnostics, () => loadProject(root)),
    packageJson: await capture("audit.package", diagnostics, () => readJson(path.join(root, "package.json"))),
    manifest: await capture("audit.manifest", diagnostics, () => readJson(path.join(root, ".agent/evals/manifest.json"))),
    dryRun: await capture("audit.eval_dry_run", diagnostics, () => evalRun(root, { dryRun: true })),
    materialized: await capture("audit.materialized", diagnostics, () => readJson(path.join(root, ".agent/evals/runs/latest-materialized/run.json"))),
    traces: await capture("audit.traces", diagnostics, () => traceReport(root, { input: options.traceInput })),
    traceCoverage: await capture("audit.trace_coverage", diagnostics, () => traceCoverage(root, { input: options.traceInput })),
    tasks: await capture("audit.task_coverage", diagnostics, () => taskCoverage(root, { traceInput: options.traceInput, liveInput: options.liveInput })),
    live: await capture("audit.live", diagnostics, () => evalLiveReport(root, { input: path.resolve(root, options.liveInput ?? ".agent/evals/live/manual-smoke") })),
    liveBundle: await capture("audit.live_bundle", diagnostics, () => evalLiveBundleVerify(root, { input: path.resolve(root, options.liveInput ?? ".agent/evals/live/manual-smoke") })),
    liveController: await capture("audit.live_controller", diagnostics, () => evalLiveControllerChecklist(root, { input: path.resolve(root, options.liveInput ?? ".agent/evals/live/manual-smoke") })),
    benchmark: await capture("audit.benchmark", diagnostics, () => evalBenchmarkReport(root, { input: options.benchmarkInput, requireAllCases: true })),
    benchmarkOfficialHandoff: await capture("audit.benchmark_official_handoff", diagnostics, () => evalBenchmarkOfficialHandoff(root, { input: options.benchmarkInput, resultsInput: options.benchmarkResultsInput })),
    evidence: options.evidence ?? await capture("audit.evidence", diagnostics, () => evidenceReadiness(root, inputOptions)),
    decisions: options.decisions ?? await capture("audit.decisions", diagnostics, () => decisionQueue(root, inputOptions)),
    decisionArtifacts: await capture("audit.decision_artifacts", diagnostics, () => inspectDecisionArtifacts(root)),
    cliSource: await capture("audit.cli_source", diagnostics, () => readText(path.join(root, "src/cli.js"))),
    goldenFiles: await capture("audit.golden", diagnostics, () => listJsonFiles(path.join(root, ".agent/evals/golden")))
  };
}

function withoutOut(options) {
  const { out, ...rest } = options;
  return rest;
}

function rawNoteAuditEvidence(summary = {}) {
  const expected = summary.liveRawNoteExpectedFiles ?? 0;
  return [
    `live selected pair agent-run recorded sides: ${summary.liveSelectedPairAgentRunRecordedSides ?? 0}/2`,
    `live selected pair evidence-ready agent-run sides: ${summary.liveSelectedPairEvidenceReadyAgentRunSides ?? 0}/2`,
    `live raw-note files present: ${summary.liveRawNoteFilesPresent ?? 0}/${expected}`,
    `live raw-note recordable sides: ${summary.liveRawNoteRecordableSides ?? 0}/${expected}`,
    `live raw-note ready for record-notes: ${Boolean(summary.liveRawNoteReady)}`,
    `live raw-note diagnostics: ${summary.liveRawNoteDiagnostics ?? 0} (${summary.liveRawNoteErrors ?? 0} errors, ${summary.liveRawNoteWarnings ?? 0} warnings)`
  ];
}

function officialBenchmarkAuditEvidence(summary = {}) {
  return [
    `selected runner: ${summary.officialBenchmarkSelectedRunner ?? "none"}`,
    `first official candidate for discussion: ${summary.officialBenchmarkFirstCandidateForDiscussion ?? "none"}`,
    `benchmark result records: ${summary.benchmarkResultRecords ?? 0}`,
    `official result records: ${summary.officialBenchmarkRecords ?? 0}`,
    `official benchmark results: ${summary.officialBenchmarkResults ?? 0}`,
    `official benchmark comparable results: ${summary.officialBenchmarkComparableResults ?? 0}`,
    `official benchmark non-comparable records: ${summary.officialBenchmarkNonComparableRecords ?? 0}`,
    `local-custom records: ${summary.benchmarkLocalCustomRecords ?? 0}`
  ];
}

function buildRequirements(root, evidence) {
  const manifestCases = evidence.manifest?.cases ?? [];
  const fixturePaths = manifestCases.map((item) => item.fixture).filter(Boolean);
  const missingFixtures = fixturePaths.filter((item) => !pathExists(path.join(root, item, "package.json")));
  const metrics = evidence.manifest?.metrics ?? [];
  const scripts = evidence.packageJson?.scripts ?? {};
  const decisionItems = evidence.decisions?.items ?? [];
  const decisionIds = new Set(decisionItems.map((item) => item.id));
  const decisionById = new Map(decisionItems.map((item) => [item.id, item]));
  const humanDecisionOpen = (id) => Boolean(decisionById.get(id)?.requiresHumanDecision);
  const policy = evidence.project?.decisionPolicy ?? {};
  const cliSource = evidence.cliSource ?? "";
  const traceProvenance = evidence.traces?.aggregate?.provenance ?? {};
  const rawEvidenceSummary = evidence.evidence?.summary ?? {};
  const labReadiness = evidence.evidence?.readiness?.lab;
  const evidenceSummary = {
    ...rawEvidenceSummary,
    localEvidenceReady: labReadiness?.local ?? rawEvidenceSummary.localEvidenceReady,
    externalEvidenceReady: labReadiness?.live ?? rawEvidenceSummary.externalEvidenceReady,
    publicBenchmarkReady: labReadiness?.officialBenchmark ?? rawEvidenceSummary.publicBenchmarkReady,
    externalCalibrationReady: labReadiness?.externalCalibration ?? rawEvidenceSummary.externalCalibrationReady
  };
  const taskSummary = evidence.tasks?.summary ?? {};
  const taskCoverageComplete = taskSummary.expectedTasks === REQUIRED_TASKS.length &&
    taskSummary.manifestTasksCovered === REQUIRED_TASKS.length &&
    taskSummary.traceTasksWithBothModes === REQUIRED_TASKS.length &&
    taskSummary.liveTasksWithBothModes === REQUIRED_TASKS.length;
  const taskCoverageClean = (taskSummary.traceDiagnosticErrors ?? 0) === 0 &&
    (taskSummary.liveDiagnosticErrors ?? 0) === 0;
  const mixedModePresent = evidenceSummary.localEvidenceReady &&
    ((evidenceSummary.liveCompletedTasks ?? 0) > 0 || (evidenceSummary.liveManualResults ?? 0) > 0 || (evidenceSummary.liveExternalPairs ?? 0) > 0);

  return [
    requirement({
      id: "position.agent_first_cli_compatible",
      category: "project-position",
      title: "Agent-first, CLI-compatible project contract",
      status: evidence.project?.agentSupport?.defaultMode === "agent-first-cli-compatible" && Boolean(evidence.packageJson?.bin?.["agent-ready"]) && pathExists(path.join(root, "AGENTS.md"))
        ? "complete"
        : "missing",
      evidence: [
        `agentSupport.defaultMode: ${evidence.project?.agentSupport?.defaultMode ?? "missing"}`,
        `CLI bin: ${evidence.packageJson?.bin?.["agent-ready"] ?? "missing"}`,
        `AGENTS.md present: ${pathExists(path.join(root, "AGENTS.md"))}`
      ],
      gap: "Project must expose both Agent entrypoints and human-runnable CLI."
    }),
    requirement({
      id: "adapters.generated_agent_surfaces",
      category: "agent-adapters",
      title: "Generated adapters exist for target Agent surfaces",
      status: EXPECTED_ADAPTERS.every((file) => pathExists(path.join(root, file))) ? "complete" : "missing",
      evidence: EXPECTED_ADAPTERS.map((file) => `${file}: ${pathExists(path.join(root, file)) ? "present" : "missing"}`),
      gap: "Run agent-ready generate and lint until adapter files and checksums are current."
    }),
    requirement({
      id: "eval.fixture_scale",
      category: "eval-suite",
      title: "MVP eval suite has 10-20 JS/TS fixture repositories",
      status: manifestCases.length >= 10 && manifestCases.length <= 20 && missingFixtures.length === 0 ? "complete" : "missing",
      evidence: [
        `manifest cases: ${manifestCases.length}`,
        `missing fixture package.json files: ${missingFixtures.length ? missingFixtures.join(", ") : "none"}`
      ],
      gap: "Keep the MVP fixture set between 10 and 20 local JS/TS repositories with package.json evidence."
    }),
    requirement({
      id: "eval.ab_materialized",
      category: "framework-gain",
      title: "Baseline/treatment materialized eval proves local framework gain",
      status: evidence.materialized?.aggregate?.cases === manifestCases.length && evidence.materialized?.aggregate?.treatmentSuccessRate > evidence.materialized?.aggregate?.baselineSuccessRate
        ? "complete"
        : "missing",
      evidence: [
        `materialized cases: ${evidence.materialized?.aggregate?.cases ?? 0}/${manifestCases.length}`,
        `baseline success: ${evidence.materialized?.aggregate?.baselineSuccessRate ?? "missing"}`,
        `treatment success: ${evidence.materialized?.aggregate?.treatmentSuccessRate ?? "missing"}`,
        `average readiness gain: ${evidence.materialized?.aggregate?.averageReadinessGain ?? "missing"}`
      ],
      gap: "Refresh latest-materialized eval and compare baseline/treatment before claiming local gain."
    }),
    requirement({
      id: "eval.mixed_mode",
      category: "evidence-level",
      title: "Mixed deterministic plus live/manual validation is structurally present",
      status: mixedModePresent ? "complete" : evidenceSummary.localEvidenceReady || evidenceSummary.externalEvidenceReady ? "partial" : "missing",
      evidence: [
        `local evidence ready: ${Boolean(evidenceSummary.localEvidenceReady)}`,
        `external evidence ready: ${Boolean(evidenceSummary.externalEvidenceReady)}`,
        `public benchmark ready: ${Boolean(evidenceSummary.publicBenchmarkReady)}`,
        `external calibration ready: ${Boolean(evidenceSummary.externalCalibrationReady)}`,
        `live completed tasks: ${evidenceSummary.liveCompletedTasks ?? 0}`,
        `live manual results: ${evidenceSummary.liveManualResults ?? 0}`,
        `live external results: ${evidenceSummary.liveExternalResults ?? 0}`,
        `live external A/B pairs: ${evidenceSummary.liveExternalPairs ?? 0}`,
        `official benchmark results: ${evidenceSummary.officialBenchmarkResults ?? 0}`,
        ...rawNoteAuditEvidence(evidenceSummary)
      ],
      gap: "Refresh deterministic, trace, live/manual, and benchmark-local evidence until the mixed local validation loop is structurally present."
    }),
    requirement({
      id: "live.agent_handoff_ready",
      category: "external-evidence-prep",
      title: "Real Agent A/B execution handoff is prepared and controller-verifiable",
      status: evidence.liveBundle?.summary?.ready &&
        evidence.liveBundle?.summary?.workerBriefsReady === evidence.liveBundle?.summary?.workerBriefsExpected &&
        evidence.liveBundle?.summary?.workerBriefContractMissing === 0 &&
        evidence.liveController?.summary?.readyForSideExecution
        ? "complete"
        : "missing",
      evidence: [
        `bundle ready: ${Boolean(evidence.liveBundle?.summary?.ready)}`,
        `bundle files: ${evidence.liveBundle?.summary?.presentFiles ?? 0}/${evidence.liveBundle?.summary?.expectedFiles ?? 0}`,
        `worker briefs ready: ${evidence.liveBundle?.summary?.workerBriefsReady ?? 0}/${evidence.liveBundle?.summary?.workerBriefsExpected ?? 0}`,
        `worker brief missing contract markers: ${evidence.liveBundle?.summary?.workerBriefContractMissing ?? "missing"}`,
        `controller ready for side execution: ${Boolean(evidence.liveController?.summary?.readyForSideExecution)}`,
        `controller ready for record-notes: ${Boolean(evidence.liveController?.summary?.readyForRecordNotes)}`,
        `controller current stage: ${evidence.liveController?.summary?.currentStage ?? "missing"}`,
        `controller next blocked stage: ${evidence.liveController?.summary?.nextBlockedStage ?? "missing"}`,
        ...rawNoteAuditEvidence(evidenceSummary)
      ],
      gap: "Regenerate and verify the live Agent bundle, worker briefs, and controller checklist before handing work to a real Agent."
    }),
    requirement({
      id: "eval.metrics_and_taxonomy",
      category: "eval-contract",
      title: "Eval metrics and failure taxonomy match the MVP plan",
      status: REQUIRED_METRICS.every((metric) => metrics.includes(metric)) && REQUIRED_FAILURES.every((code) => FAILURE_TAXONOMY[code]) ? "complete" : "missing",
      evidence: [
        `metrics: ${metrics.join(", ") || "none"}`,
        `taxonomy codes: ${Object.keys(FAILURE_TAXONOMY).join(", ")}`
      ],
      gap: "Keep metrics and taxonomy aligned with the benchmark strategy."
    }),
    requirement({
      id: "cli.eval_surface",
      category: "cli",
      title: "CLI exposes eval lifecycle, trace, live, benchmark, readiness gate, decision, decision-refresh, evidence, audit, and claim commands",
      status: expectedCliSubcommands().every((snippet) => cliSource.includes(snippet)) && ["eval:dry", "eval:traces", "eval:coverage", "eval:tasks", "eval:calibrate", "eval:risks", "eval:gates", "eval:gates:local", "eval:gates:ready", "eval:decisions", "eval:decisions:resolved", "eval:decision-pack", "eval:decision-worksheet", "eval:decision-worksheet:verify", "eval:decision-worksheet:resolved", "eval:decision-impact", "eval:decision-plan", "eval:decision-refresh", "eval:evidence", "eval:evidence:external", "eval:audit", "eval:audit:complete", "eval:claims", "eval:claims:supported", "eval:benchmark:export", "eval:benchmark:terminal-bench:export", "eval:benchmark:terminal-bench:preflight", "eval:benchmark:report", "eval:benchmark:results", "eval:benchmark:official-handoff", "eval:benchmark:official", "eval:benchmark:official-ready", "eval:live:init", "eval:live:plan", "eval:live:handoff", "eval:live:packet", "eval:live:worksheet", "eval:live:notes-init", "eval:live:bundle", "eval:live:worker-briefs", "eval:live:bundle-verify", "eval:live:bundle-ready", "eval:live:controller-checklist", "eval:live:intake", "eval:live:intake-ready", "eval:live:record-notes", "eval:live:pair-verify", "eval:live:pair-ready", "eval:live"].every((name) => scripts[name])
        ? "complete"
        : "missing",
      evidence: [
        `package eval scripts: ${Object.keys(scripts).filter((name) => name.startsWith("eval:")).sort().join(", ") || "none"}`,
        `CLI source checked: src/cli.js`
      ],
      gap: "Expose missing eval subcommands through CLI help and package scripts."
    }),
    requirement({
      id: "dogfood.self_validation",
      category: "dogfood",
      title: "Project dogfoods its own generated adapters and golden traces",
      status: pathExists(path.join(root, ".agent/evals/dogfood-smoke.yaml")) && (evidence.goldenFiles?.length ?? 0) >= 2 ? "complete" : "missing",
      evidence: [
        `dogfood-smoke.yaml present: ${pathExists(path.join(root, ".agent/evals/dogfood-smoke.yaml"))}`,
        `golden trace files: ${evidence.goldenFiles?.length ?? 0}`,
        `local evidence ready: ${Boolean(evidenceSummary.localEvidenceReady)}`
      ],
      gap: "Keep dogfood smoke and at least one success/failure golden trace available."
    }),
    requirement({
      id: "benchmark.terminal_style_export",
      category: "benchmark",
      title: "Terminal-style benchmark export is structurally complete and fresh",
      status: evidence.benchmark?.summary?.complete && evidence.benchmark?.summary?.sourceManifestFresh ? "complete" : "missing",
      evidence: [
        `benchmark tasks: ${evidence.benchmark?.summary?.tasks ?? 0}`,
        `source manifest fresh: ${Boolean(evidence.benchmark?.summary?.sourceManifestFresh)}`,
        `complete: ${Boolean(evidence.benchmark?.summary?.complete)}`
      ],
      gap: "Regenerate terminal-style export and fix benchmark diagnostics before external harness calibration."
    }),
    requirement({
      id: "benchmark.official_handoff_ready",
      category: "external-evidence-prep",
      title: "Official benchmark execution handoff is prepared without choosing or running a public benchmark",
      status: (evidence.benchmarkOfficialHandoff?.summary?.readyForRunnerSelection ||
        evidence.benchmarkOfficialHandoff?.summary?.readyForOfficialRecordCommand) &&
        evidence.benchmarkOfficialHandoff?.summary?.localExportReady &&
        !evidence.benchmarkOfficialHandoff?.summary?.doesRunExternalBenchmark &&
        !evidence.benchmarkOfficialHandoff?.summary?.choosesPublicRunner &&
        !evidence.benchmarkOfficialHandoff?.summary?.recordsOfficialResult
        ? "complete"
        : "missing",
      evidence: [
        `local export ready: ${Boolean(evidence.benchmarkOfficialHandoff?.summary?.localExportReady)}`,
        `local terminal-style tasks: ${evidence.benchmarkOfficialHandoff?.summary?.localTaskPackTasks ?? 0}`,
        `first official candidate for discussion: ${evidence.benchmarkOfficialHandoff?.summary?.firstOfficialCandidateForDiscussion ?? "none"}`,
        `ready for runner selection: ${Boolean(evidence.benchmarkOfficialHandoff?.summary?.readyForRunnerSelection)}`,
        `ready for official record command: ${Boolean(evidence.benchmarkOfficialHandoff?.summary?.readyForOfficialRecordCommand)}`,
        `does run external benchmark: ${Boolean(evidence.benchmarkOfficialHandoff?.summary?.doesRunExternalBenchmark)}`,
        `chooses public runner: ${Boolean(evidence.benchmarkOfficialHandoff?.summary?.choosesPublicRunner)}`,
        `records official result: ${Boolean(evidence.benchmarkOfficialHandoff?.summary?.recordsOfficialResult)}`,
        `official-comparable results: ${evidence.benchmarkOfficialHandoff?.summary?.officialComparableResults ?? 0}`,
        `local-custom records: ${evidence.benchmarkOfficialHandoff?.summary?.localCustomRecords ?? 0}`
      ],
      gap: "Regenerate the official benchmark handoff before deciding or recording official-runner evidence."
    }),
    requirement({
      id: "tasks.mvp_coverage",
      category: "task-coverage",
      title: "MVP task types are represented in manifest, traces, and live/manual evidence",
      status: taskCoverageComplete && taskCoverageClean ? "complete" : taskCoverageComplete ? "partial" : "missing",
      evidence: [
        `expected tasks: ${taskSummary.expectedTasks ?? 0}`,
        `manifest covered: ${taskSummary.manifestTasksCovered ?? 0}`,
        `trace A/B covered: ${taskSummary.traceTasksWithBothModes ?? 0}`,
        `live/manual A/B covered: ${taskSummary.liveTasksWithBothModes ?? 0}`,
        `task coverage trace diagnostics: ${taskSummary.traceDiagnostics ?? 0} (${taskSummary.traceDiagnosticErrors ?? 0} errors, ${taskSummary.traceDiagnosticWarnings ?? 0} warnings)`,
        `task coverage live diagnostics: ${taskSummary.liveDiagnostics ?? 0} (${taskSummary.liveDiagnosticErrors ?? 0} errors, ${taskSummary.liveDiagnosticWarnings ?? 0} warnings)`
      ],
      gap: taskCoverageComplete
        ? "Fix task coverage warning/error diagnostics before treating MVP task coverage as clean completion evidence."
        : `Ensure ${REQUIRED_TASKS.join(", ")} all have manifest, trace, and live/manual A/B evidence.`
    }),
    requirement({
      id: "traces.provenance_classified",
      category: "trace-evidence",
      title: "Trace provenance is classified without unknown samples",
      status: (traceProvenance.unknown ?? 0) === 0 && (evidence.traces?.aggregate?.traces ?? 0) > 0 ? "complete" : "partial",
      evidence: [
        `trace samples: ${evidence.traces?.aggregate?.traces ?? 0}`,
        `agent-run: ${traceProvenance["agent-run"] ?? 0}`,
        `manual-simulation: ${traceProvenance["manual-simulation"] ?? 0}`,
        `deterministic-simulation: ${traceProvenance["deterministic-simulation"] ?? 0}`,
        `read-only-agent-review: ${traceProvenance["read-only-agent-review"] ?? 0}`,
        `unknown: ${traceProvenance.unknown ?? 0}`
      ],
      gap: "Annotate legacy trace provenance before using trace evidence for calibration."
    }),
    requirement({
      id: "external.live_agent_evidence",
      category: "external-evidence",
      title: "At least one real external Agent live A/B pair is recorded",
      status: (evidenceSummary.liveExternalPairs ?? 0) > 0
        ? "complete"
        : humanDecisionOpen("live-agent-evidence")
          ? "needs-decision"
          : "partial",
      evidence: [
        `live external results: ${evidenceSummary.liveExternalResults ?? 0}`,
        `live external A/B pairs: ${evidenceSummary.liveExternalPairs ?? 0}`,
        `live agent-run pair gaps: ${evidenceSummary.liveAgentRunEvidencePairGaps ?? 0}`,
        ...rawNoteAuditEvidence(evidenceSummary),
        `decision item present: ${decisionIds.has("live-agent-evidence")}`,
        `decision policy: ${policy.liveAgentEvidence ?? "none"}`
      ],
      gap: "Run the manual-smoke treatment task and its paired baseline task with a real external Agent, then record both with --provenance agent-run plus --notes or --evidence."
    }),
    requirement({
      id: "external.official_benchmark",
      category: "external-evidence",
      title: "Official external benchmark runner result is recorded",
      status: (evidenceSummary.officialBenchmarkResults ?? 0) > 0
        ? "complete"
        : humanDecisionOpen("external-benchmark-runner")
          ? "needs-decision"
          : "partial",
      evidence: [
        ...officialBenchmarkAuditEvidence(evidenceSummary),
        `decision item present: ${decisionIds.has("external-benchmark-runner")}`,
        `decision policy: ${policy.externalBenchmarkRunner ?? "none"}`
      ],
      gap: "Choose the first official runner target before implementing or claiming public benchmark comparability."
    }),
    requirement({
      id: "decisions.discussion_artifacts_ready",
      category: "human-decision-prep",
      title: "Open human decisions have discussion packets, worksheet blocks, verification, impact map, and execution plan",
      status: decisionArtifactsReady(evidence.decisionArtifacts, evidence.decisions?.items?.length ?? 0) ? "complete" : "missing",
      evidence: [
        `decision items: ${evidence.decisions?.items?.length ?? 0}`,
        `decision pack present: ${Boolean(evidence.decisionArtifacts?.summary?.packPresent)}`,
        `worksheet present: ${Boolean(evidence.decisionArtifacts?.summary?.worksheetPresent)}`,
        `worksheet verification present: ${Boolean(evidence.decisionArtifacts?.summary?.worksheetVerificationPresent)}`,
        `decision impact present: ${Boolean(evidence.decisionArtifacts?.summary?.impactPresent)}`,
        `decision plan present: ${Boolean(evidence.decisionArtifacts?.summary?.planPresent)}`,
        `packets: ${evidence.decisionArtifacts?.summary?.packets ?? "missing"}`,
        `worksheet decisions: ${evidence.decisionArtifacts?.summary?.worksheetDecisions ?? "missing"}`,
        `worksheet responses: ${evidence.decisionArtifacts?.summary?.worksheetResponses ?? "missing"}`,
        `worksheet missing responses: ${evidence.decisionArtifacts?.summary?.worksheetMissing ?? "missing"}`,
        `worksheet invalid responses: ${evidence.decisionArtifacts?.summary?.worksheetInvalid ?? "missing"}`,
        `worksheet ready: ${Boolean(evidence.decisionArtifacts?.summary?.worksheetReady)}`,
        `impact decisions: ${evidence.decisionArtifacts?.summary?.impactDecisions ?? "missing"}`,
        `impact options: ${evidence.decisionArtifacts?.summary?.impactOptions ?? "missing"}`,
        `plan decisions: ${evidence.decisionArtifacts?.summary?.planDecisions ?? "missing"}`,
        `plan options: ${evidence.decisionArtifacts?.summary?.planOptions ?? "missing"}`,
        `plan recommended follow-up commands: ${evidence.decisionArtifacts?.summary?.planRecommendedFollowUpCommands ?? "missing"}`,
        `marker gaps: ${evidence.decisionArtifacts?.summary?.markerGaps ?? "missing"}`
      ],
      gap: "Run eval decision-refresh before discussing unresolved decisions so decision materials are regenerated in dependency order."
    }),
    requirement({
      id: "risk.ci_drift_policy",
      category: "human-decision",
      title: "Residual CI drift treatment risk is absent or has a chosen policy",
      status: humanDecisionOpen("residual-risk:ci-drift:command_drift") ? "needs-decision" : "complete",
      evidence: [
        `decision item present: ${decisionIds.has("residual-risk:ci-drift:command_drift")}`,
        `treatment risks: ${evidenceSummary.treatmentRisks ?? 0}`,
        `decision policy: ${policy.riskCiDrift ?? "none"}`
      ],
      gap: "Fix, reclassify, defer, or explicitly accept residual CI drift only if a residual risk is present."
    }),
    requirement({
      id: "ci.workflow_integration",
      category: "human-decision",
      title: "CI workflow integration has explicit approval or remains local-only",
      status: humanDecisionOpen("ci-workflow-integration") ? "needs-decision" : "complete",
      evidence: [
        `decision item present: ${decisionIds.has("ci-workflow-integration")}`,
        `GitHub workflow files present: ${workflowFilesPresent(root)}`,
        `decision policy: ${policy.ciWorkflowIntegration ?? "none"}`
      ],
      gap: "Get explicit approval before editing .github/workflows/**, or keep check:ci local-only."
    })
  ];
}

function requirement({ id, category, title, status, evidence, gap }) {
  return {
    id,
    category,
    title,
    status,
    evidence,
    gap: status === "complete" ? "" : gap
  };
}

function summarizeRequirements(requirements) {
  const counts = requirements.reduce((summary, item) => {
    summary[item.status] = (summary[item.status] ?? 0) + 1;
    return summary;
  }, { complete: 0, partial: 0, "needs-decision": 0, missing: 0 });
  const openRequirements = requirements.filter((item) => item.status !== "complete").map((item) => item.id);
  return {
    requirements: requirements.length,
    complete: counts.complete,
    partial: counts.partial,
    needsDecision: counts["needs-decision"],
    missing: counts.missing,
    openRequirements,
    overallStatus: counts.missing > 0
      ? "missing-required-evidence"
      : counts.partial > 0 || counts["needs-decision"] > 0
        ? "local-ready-with-open-decisions"
        : "complete"
  };
}

function renderAuditReport(report, evidence) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Completion Audit",
    "",
    `- Created: ${report.createdAt}`,
    `- Objective: ${report.objective}`,
    `- Overall status: ${summary.overallStatus}`,
    `- Requirements: ${summary.requirements}`,
    `- Complete requirements: ${summary.complete}`,
    `- Partial requirements: ${summary.partial}`,
    `- Needs decision: ${summary.needsDecision}`,
    `- Missing requirements: ${summary.missing}`,
    `- Evidence level: ${evidence.evidence?.summary?.evidenceLevel ?? "unknown"}`,
    `- Local evidence ready: ${Boolean(evidence.evidence?.summary?.localEvidenceReady)}`,
    `- External evidence ready: ${Boolean(evidence.evidence?.summary?.externalEvidenceReady)}`,
    `- Public benchmark ready: ${Boolean(evidence.evidence?.summary?.publicBenchmarkReady)}`,
    `- External calibration ready: ${Boolean(evidence.evidence?.summary?.externalCalibrationReady)}`,
    "",
    "## Requirement Status",
    "",
    "| Requirement | Category | Status | Evidence | Gap |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const item of report.requirements) {
    lines.push(`| ${item.id} | ${item.category} | ${item.status} | ${escapeTable(item.evidence.join("; "))} | ${escapeTable(item.gap || "none")} |`);
  }
  const decisions = evidence.decisions?.items ?? [];
  lines.push("", "## Human Decision Items", "");
  if (!decisions.length) {
    lines.push("- none");
  } else {
    for (const item of decisions) {
      lines.push(`- ${item.id}: ${item.status}; ${item.title}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- Complete means current local evidence satisfies the requirement.");
  lines.push("- Partial means the local structure exists, but stronger evidence is still missing.");
  lines.push("- Needs-decision means the next step requires explicit human choice or approval before implementation.");
  lines.push("- This audit does not accept risks, run external Agents, choose public benchmark targets, or edit CI workflows.");
  if (report.diagnostics.length) {
    lines.push("", "## Diagnostics", "");
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function capture(code, diagnostics, fn) {
  try {
    return await fn();
  } catch (error) {
    diagnostics.push({ severity: "warning", code, message: error.message });
    return null;
  }
}

async function listJsonFiles(dirPath) {
  const entries = await readdir(dirPath, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => path.join(dirPath, entry.name));
}

async function inspectDecisionArtifacts(root) {
  const pack = await inspectMarkdownArtifact(root, "docs/agent/decision-pack.md", [
    "# Agent-Ready Decision Pack",
    "- Packets:",
    "- Needs decision:",
    "- Safe defaults:",
    "## Packet Summary"
  ]);
  const worksheet = await inspectMarkdownArtifact(root, "docs/agent/decision-worksheet.md", [
    "# Agent-Ready Decision Worksheet",
    "- Decisions:",
    "## Fillable Decisions",
    "#### Response"
  ]);
  const worksheetVerification = await inspectMarkdownArtifact(root, "docs/agent/decision-worksheet-verification.md", [
    "# Agent-Ready Decision Worksheet Verification",
    "- Decisions:",
    "- Missing responses:",
    "- Invalid responses:",
    "## Decisions"
  ]);
  const impact = await inspectMarkdownArtifact(root, "docs/agent/decision-impact.md", [
    "# Agent-Ready Decision Impact",
    "- Decisions:",
    "- Options:",
    "## Option Impacts"
  ]);
  const plan = await inspectMarkdownArtifact(root, "docs/agent/decision-plan.md", [
    "# Agent-Ready Decision Execution Plan",
    "- Decisions:",
    "- Options:",
    "## Recommended Path",
    "## Option Plans"
  ]);
  const artifacts = { pack, worksheet, worksheetVerification, impact, plan };
  const markerGaps = Object.values(artifacts).reduce((count, item) => count + item.missingMarkers.length, 0);
  return {
    summary: {
      packPresent: pack.present,
      worksheetPresent: worksheet.present,
      worksheetVerificationPresent: worksheetVerification.present,
      impactPresent: impact.present,
      planPresent: plan.present,
      packets: numberMarker(pack.text, "Packets"),
      safeDefaults: numberMarker(pack.text, "Safe defaults"),
      worksheetDecisions: numberMarker(worksheet.text, "Decisions"),
      worksheetVerificationDecisions: numberMarker(worksheetVerification.text, "Decisions"),
      worksheetResponses: numberMarker(worksheetVerification.text, "Responses"),
      worksheetComplete: numberMarker(worksheetVerification.text, "Complete responses"),
      worksheetMissing: numberMarker(worksheetVerification.text, "Missing responses"),
      worksheetInvalid: numberMarker(worksheetVerification.text, "Invalid responses"),
      worksheetApprovalGaps: numberMarker(worksheetVerification.text, "Approval gaps"),
      worksheetExternalEvidenceGaps: numberMarker(worksheetVerification.text, "External evidence gaps"),
      worksheetReady: booleanMarker(worksheetVerification.text, "Ready"),
      impactDecisions: numberMarker(impact.text, "Decisions"),
      impactOptions: numberMarker(impact.text, "Options"),
      planDecisions: numberMarker(plan.text, "Decisions"),
      planOptions: numberMarker(plan.text, "Options"),
      planRecommendedFollowUpCommands: numberMarker(plan.text, "Recommended follow-up commands"),
      markerGaps
    },
    artifacts: Object.fromEntries(Object.entries(artifacts).map(([key, item]) => [key, {
      path: item.path,
      present: item.present,
      missingMarkers: item.missingMarkers
    }]))
  };
}

async function inspectMarkdownArtifact(root, relative, markers) {
  const absolute = path.join(root, relative);
  const present = pathExists(absolute);
  const text = present ? await readText(absolute) : "";
  return {
    path: relative,
    present,
    text,
    missingMarkers: markers.filter((marker) => !text.includes(marker))
  };
}

function decisionArtifactsReady(artifacts, expectedDecisions) {
  const summary = artifacts?.summary ?? {};
  return expectedDecisions > 0 &&
    summary.packPresent &&
    summary.worksheetPresent &&
    summary.worksheetVerificationPresent &&
    summary.impactPresent &&
    summary.planPresent &&
    summary.markerGaps === 0 &&
    summary.packets === expectedDecisions &&
    summary.safeDefaults === expectedDecisions &&
    summary.worksheetDecisions === expectedDecisions &&
    summary.worksheetVerificationDecisions === expectedDecisions &&
    summary.worksheetResponses === expectedDecisions &&
    summary.worksheetMissing === 0 &&
    summary.worksheetInvalid === 0 &&
    summary.impactDecisions === expectedDecisions &&
    Number(summary.impactOptions ?? 0) >= expectedDecisions &&
    summary.planDecisions === expectedDecisions &&
    Number(summary.planOptions ?? 0) >= expectedDecisions &&
    Number(summary.planRecommendedFollowUpCommands ?? 0) >= expectedDecisions;
}

function numberMarker(text, label) {
  const match = text.match(new RegExp(`^- ${escapeRegExp(label)}: (\\d+)`, "m"));
  return match ? Number(match[1]) : null;
}

function booleanMarker(text, label) {
  const match = text.match(new RegExp(`^- ${escapeRegExp(label)}: (true|false)`, "m"));
  return match ? match[1] === "true" : null;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expectedCliSubcommands() {
  return [
    'subcommand === "init"',
    'subcommand === "run"',
    'subcommand === "compare"',
    'subcommand === "report"',
    'subcommand === "calibrate"',
    'subcommand === "risks"',
    'subcommand === "gates"',
    'subcommand === "decisions"',
    'subcommand === "decision-pack"',
    'subcommand === "decision-plan"',
    'subcommand === "decision-refresh"',
    'subcommand === "evidence"',
    'subcommand === "audit"',
    'subcommand === "claims"',
    'subcommand === "traces"',
    'subcommand === "tasks"',
    'subcommand === "live"',
    'subcommand === "benchmark"'
  ];
}

function workflowFilesPresent(root) {
  const workflows = path.join(root, ".github/workflows");
  return pathExists(workflows);
}

function escapeTable(value) {
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

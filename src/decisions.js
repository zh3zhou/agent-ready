import { readdir } from "node:fs/promises";
import path from "node:path";
import { evalBenchmarkOfficialVerify, evalBenchmarkReport, evalBenchmarkResultsReport } from "./benchmark.js";
import { impactedGatesForDecision } from "./decision-gates.js";
import { pathExists, readJson, writeTextFile } from "./fs-utils.js";
import { evalLiveIntake, evalLivePairVerify, evalLiveReport } from "./live.js";
import { loadProject } from "./project.js";
import { evalRisks } from "./risks.js";

const DEFAULT_LIVE_INPUT = ".agent/evals/live/manual-smoke";
const DEFAULT_BENCHMARK_INPUT = ".agent/evals/external/terminal-style";
const DEFAULT_BENCHMARK_RESULTS_INPUT = ".agent/evals/external/results";

export async function decisionQueue(root, options = {}) {
  const diagnostics = [];
  const items = [];
  const decisionPolicy = await readDecisionPolicy(root, diagnostics);

  const risks = await readRiskDecisionItems(root, options, diagnostics, decisionPolicy);
  items.push(...risks.items);

  const live = await readLiveDecisionItem(root, options, diagnostics, decisionPolicy);
  if (live.item) items.push(live.item);

  const benchmark = await readBenchmarkDecisionItem(root, options, diagnostics);
  if (benchmark.item) items.push(benchmark.item);

  const ci = await readCiDecisionItem(root, diagnostics, risks, decisionPolicy);
  if (ci.item) items.push(ci.item);
  const annotatedItems = items.map((item) => ({
    ...item,
    impactedGates: impactedGatesForDecision(item.id)
  }));

  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-decision-queue",
    createdAt: new Date().toISOString(),
    summary: summarizeItems(annotatedItems, { risks, live, benchmark, ci }),
    readiness: options.readiness ?? null,
    items: annotatedItems,
    diagnostics
  };
  report.markdown = renderDecisionQueue(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

async function readDecisionPolicy(root, diagnostics) {
  try {
    return (await loadProject(root)).decisionPolicy ?? {};
  } catch (error) {
    diagnostics.push(warn("decisions.policy.unavailable", `Cannot read decision policy from agent.project.yaml: ${error.message}`));
    return {};
  }
}

async function readRiskDecisionItems(root, options, diagnostics, decisionPolicy = {}) {
  try {
    const report = await evalRisks(root, { run: options.run });
    const riskDeferred = decisionPolicy.riskCiDrift === "defer_policy_apply";
    const items = report.residuals.filter((item) => !item.acceptedEverywhere).map((item) => ({
      id: `residual-risk:${item.caseId}:${item.code}`,
      category: "risk-policy",
      status: riskDeferred ? "deferred_policy" : "needs_human_decision",
      requiresHumanDecision: !riskDeferred,
      requiresApproval: false,
      requiresExternalEvidence: false,
      title: `Decide residual risk policy for ${item.caseId}/${item.code}`,
      whyNow: riskDeferred
        ? "The user chose to defer policy application; strict/CI mode should keep the residual risk visible and fail closed until a later policy, fixture fix, or reclassification."
        : "Strict/CI mode treats current residual treatment risks as failures unless the risk is deferred, fixed, reclassified, or explicitly accepted.",
      safeDefault: "Do not apply accepted-risk policy automatically; keep default checks advisory and strict checks failing until a decision is made.",
      evidence: [
        `run: ${report.runId}`,
        `fixture: ${item.fixture}`,
        `source: ${item.source}`,
        `blocking: ${item.blocking}`,
        `treatment success: ${item.treatmentSuccess}`,
        `command drift: readme ${item.commandDrift?.readme ?? 0}, ci ${item.commandDrift?.ci ?? 0}, total ${item.commandDrift?.total ?? 0}`
      ],
      options: item.decisionOptions
    }));
    return {
      report,
      residualTreatmentRisks: report.summary.residualTreatmentRisks,
      decisionRequired: report.summary.decisionRequired,
      items
    };
  } catch (error) {
    diagnostics.push(warn("decisions.risks.unavailable", `Cannot read risk decision report input: ${error.message}`));
    return { residualTreatmentRisks: 0, decisionRequired: false, items: [] };
  }
}

async function readLiveDecisionItem(root, options, diagnostics, decisionPolicy = {}) {
  const input = path.resolve(root, options.liveInput ?? options.live ?? DEFAULT_LIVE_INPUT);
  if (!pathExists(path.join(input, "manifest.json"))) {
    diagnostics.push(warn("decisions.live.missing", "Live/manual eval protocol is missing.", { input }));
    return { item: null, manualResults: 0, externalResults: 0 };
  }
  const report = await evalLiveReport(root, { input });
  const rawNotes = await readLiveIntakeDecisionState(root, input, diagnostics);
  const selectedPair = await readLiveSelectedPairDecisionState(root, input, diagnostics);
  const results = await readLiveResults(report.resultFiles, diagnostics);
  const manualResults = results.filter(isManualSimulation).length;
  const agentRunResults = results.filter((result) => (result?.provenance?.kind ?? result?.trace?.provenance?.kind) === "agent-run").length;
  const externalResults = report.summary.agentRunEvidenceReadyResults ?? agentRunResults;
  const agentRunEvidenceGaps = report.summary.agentRunEvidenceGaps ?? Math.max(0, agentRunResults - externalResults);
  const externalPairs = report.summary.agentRunEvidenceReadyPairs ?? 0;
  const agentRunPairGaps = report.summary.agentRunEvidencePairGaps ?? 0;
  if (report.summary.completedTasks > 0 && externalPairs === 0) {
    const sameSessionAuthorized = decisionPolicy.liveAgentEvidence === "authorize_same_session_subagent_pair";
    return {
      report,
      manualResults,
      externalResults,
      externalPairs,
      agentRunResults,
      agentRunEvidenceGaps,
      agentRunPairGaps,
      rawNotes,
      selectedPair,
      item: {
        id: "live-agent-evidence",
        category: "validation-evidence",
        status: sameSessionAuthorized ? "authorized_needs_external_evidence" : "needs_external_evidence",
        requiresHumanDecision: !sameSessionAuthorized,
        requiresApproval: false,
        requiresExternalEvidence: true,
        title: "Run the live/manual smoke protocol as a real Agent A/B pair",
        whyNow: sameSessionAuthorized
          ? "The user authorized a same-session baseline/treatment Agent worker pair; raw notes, recording, and pair verification are still required before external-gain claims can change."
          : "The manual-smoke protocol is complete, but no baseline/treatment pair is backed by evidence-ready external Agent runs.",
        safeDefault: "Keep using deterministic evals, materialized fixtures, and manual simulations as local evidence until a paired real Agent run is available.",
        evidence: [
          `run: ${report.runId}`,
          `tasks: ${report.summary.tasks}`,
          `completed tasks: ${report.summary.completedTasks}`,
          `manual simulation results: ${manualResults}`,
          `agent-run results: ${agentRunResults}`,
          `agent-run evidence gaps: ${agentRunEvidenceGaps}`,
          `external Agent results: ${externalResults}`,
          `external Agent A/B pairs: ${externalPairs}`,
          `agent-run A/B pair gaps: ${agentRunPairGaps}`,
          ...liveSelectedPairEvidence(selectedPair),
          ...liveRawNoteEvidence(rawNotes)
        ],
        options: [
          {
            id: "run_one_agent_pair",
            label: "Run a paired manual-smoke A/B with one real Agent",
            consequence: "Produces the first external e2e A/B evidence without changing the deterministic benchmark contract."
          },
          {
            id: "authorize_same_session_subagent_pair",
            label: "Authorize same-session subagents for the A/B pair",
            consequence: "Lets the current controller spawn isolated treatment and baseline Agent workers when the host supports subagents; still requires raw notes, intake, record-notes, and pair verification before any external-gain claim."
          },
          {
            id: "defer_live_agent",
            label: "Defer live Agent execution",
            consequence: "Keeps local checks cheap, but current e2e claims remain simulation-backed."
          }
        ]
      }
    };
  }
  return { report, manualResults, externalResults, externalPairs, agentRunResults, agentRunEvidenceGaps, agentRunPairGaps, rawNotes, selectedPair, item: null };
}

async function readLiveIntakeDecisionState(root, input, diagnostics) {
  try {
    const report = await evalLiveIntake(root, { input });
    const summary = report.summary ?? {};
    return {
      report,
      expectedFiles: summary.expectedEvidenceFiles ?? 0,
      filesPresent: summary.evidenceFilesPresent ?? 0,
      recordableSides: summary.recordableSides ?? 0,
      recordedEvidenceReadySides: summary.recordedEvidenceReadySides ?? 0,
      ready: Boolean(summary.ready),
      diagnostics: summary.diagnostics ?? report.diagnostics?.length ?? 0,
      warnings: summary.warnings ?? report.diagnostics?.filter((item) => item.severity === "warning").length ?? 0,
      errors: summary.errors ?? report.diagnostics?.filter((item) => item.severity === "error").length ?? 0,
      unavailable: false
    };
  } catch (error) {
    diagnostics.push(warn("decisions.live_intake.unavailable", `Cannot read live raw-note intake state: ${error.message}`, { input }));
    return {
      report: null,
      expectedFiles: 0,
      filesPresent: 0,
      recordableSides: 0,
      recordedEvidenceReadySides: 0,
      ready: false,
      diagnostics: 1,
      warnings: 1,
      errors: 0,
      unavailable: true
    };
  }
}

async function readLiveSelectedPairDecisionState(root, input, diagnostics) {
  try {
    const report = await evalLivePairVerify(root, { input });
    const summary = report.summary ?? {};
    return {
      report,
      recorded: Boolean(summary.pairRecorded),
      comparable: Boolean(summary.comparable),
      agentRun: Boolean(summary.pairAgentRun),
      agentRunRecordedSides: summary.agentRunRecordedSides ?? 0,
      evidenceReadyAgentRunSides: summary.evidenceReadyAgentRunSides ?? 0,
      evidenceReady: Boolean(summary.pairEvidenceReady),
      externalEvidenceReady: Boolean(summary.externalEvidenceReady),
      unavailable: false
    };
  } catch (error) {
    diagnostics.push(warn("decisions.live_pair.unavailable", `Cannot read selected live pair verification: ${error.message}`, { input }));
    return {
      report: null,
      recorded: false,
      comparable: false,
      agentRun: false,
      agentRunRecordedSides: 0,
      evidenceReadyAgentRunSides: 0,
      evidenceReady: false,
      externalEvidenceReady: false,
      unavailable: true
    };
  }
}

function liveSelectedPairEvidence(selectedPair = {}) {
  if (selectedPair.unavailable) {
    return ["selected pair verification: unavailable"];
  }
  return [
    `selected pair recorded: ${Boolean(selectedPair.recorded)}`,
    `selected pair agent-run: ${Boolean(selectedPair.agentRun)}`,
    `selected pair agent-run recorded sides: ${selectedPair.agentRunRecordedSides ?? 0}/2`,
    `selected pair evidence-ready agent-run sides: ${selectedPair.evidenceReadyAgentRunSides ?? 0}/2`,
    `selected pair external evidence ready: ${Boolean(selectedPair.externalEvidenceReady)}`
  ];
}

function liveRawNoteEvidence(rawNotes = {}) {
  if (rawNotes.unavailable) {
    return ["raw-note intake: unavailable"];
  }
  const expected = rawNotes.expectedFiles ?? 0;
  return [
    `raw-note expected files: ${expected}`,
    `raw-note files present: ${rawNotes.filesPresent ?? 0}/${expected}`,
    `raw-note recordable sides: ${rawNotes.recordableSides ?? 0}/${expected}`,
    `raw-note recorded evidence-ready sides: ${rawNotes.recordedEvidenceReadySides ?? 0}/${expected}`,
    `raw-note ready for record-notes: ${Boolean(rawNotes.ready)}`,
    `raw-note diagnostics: ${rawNotes.diagnostics ?? 0} (${rawNotes.errors ?? 0} errors, ${rawNotes.warnings ?? 0} warnings)`
  ];
}

async function readLiveResults(resultFiles, diagnostics) {
  const results = [];
  for (const file of resultFiles ?? []) {
    try {
      results.push(await readJson(file));
    } catch (error) {
      diagnostics.push(warn("decisions.live_result.unreadable", `Cannot read live result: ${error.message}`, { file }));
    }
  }
  return results;
}

function isManualSimulation(result) {
  const kind = result?.provenance?.kind ?? result?.trace?.provenance?.kind;
  if (kind === "agent-run") return false;
  if (kind === "manual-simulation" || kind === "deterministic-simulation" || kind === "read-only-agent-review") return true;
  const agent = result?.trace?.agent ?? "";
  const notes = result?.notes ?? "";
  const summary = result?.trace?.outcome?.summary ?? "";
  return /manual/i.test(agent) || /manual simulation|no external Agent invoked|Commands were selected, not executed/i.test(`${notes} ${summary}`);
}

async function readBenchmarkDecisionItem(root, options, diagnostics) {
  const input = path.resolve(root, options.benchmarkInput ?? options.benchmark ?? DEFAULT_BENCHMARK_INPUT);
  const resultsInput = path.resolve(root, options.benchmarkResultsInput ?? options["benchmark-results-input"] ?? DEFAULT_BENCHMARK_RESULTS_INPUT);
  const results = await evalBenchmarkResultsReport(root, { input: resultsInput });
  if (!pathExists(path.join(input, "manifest.json"))) {
    diagnostics.push(warn("decisions.benchmark.missing", "Terminal-style benchmark export is missing.", { input }));
    return { item: null, tasks: 0, complete: false, officialResults: results.summary.officialResults };
  }
  const report = await evalBenchmarkReport(root, { input, requireAllCases: true });
  const official = await evalBenchmarkOfficialVerify(root, { input, resultsInput, requireAllCases: true });
  if (official.summary.officialComparableResults > 0) {
    return {
      report,
      results,
      official,
      tasks: report.summary.tasks,
      complete: report.summary.complete,
      officialResults: official.summary.officialResults,
      officialComparableResults: official.summary.officialComparableResults,
      officialRecords: official.summary.officialRecords,
      officialNotComparable: official.summary.officialNotComparable,
      localCustomRecords: official.summary.localCustomRecords,
      selectedRunner: official.summary.selectedRunner,
      firstOfficialCandidateForDiscussion: official.summary.firstOfficialCandidateForDiscussion,
      benchmarkResultRecords: official.summary.benchmarkResultRecords,
      localResults: official.summary.localResults,
      sourceManifestFresh: official.summary.localSourceManifestFresh,
      diagnostics: official.summary.diagnostics,
      item: null
    };
  }
  if (report.summary.complete) {
    return {
      report,
      results,
      official,
      tasks: report.summary.tasks,
      complete: report.summary.complete,
      officialResults: official.summary.officialResults,
      officialComparableResults: official.summary.officialComparableResults,
      officialRecords: official.summary.officialRecords,
      officialNotComparable: official.summary.officialNotComparable,
      localCustomRecords: official.summary.localCustomRecords,
      selectedRunner: official.summary.selectedRunner,
      firstOfficialCandidateForDiscussion: official.summary.firstOfficialCandidateForDiscussion,
      benchmarkResultRecords: official.summary.benchmarkResultRecords,
      localResults: official.summary.localResults,
      sourceManifestFresh: official.summary.localSourceManifestFresh,
      diagnostics: official.summary.diagnostics,
      item: {
        id: "external-benchmark-runner",
        category: "benchmark-calibration",
        status: official.summary.selectedRunner ? "runner_selected_needs_official_evidence" : "needs_format_choice",
        requiresHumanDecision: !official.summary.selectedRunner,
        requiresApproval: false,
        requiresExternalEvidence: Boolean(official.summary.selectedRunner),
        title: "Choose the first official external benchmark runner target",
        whyNow: official.summary.selectedRunner
          ? `The first official runner target is ${official.summary.selectedRunner}, but no official-comparable benchmark result has been recorded yet.`
          : "The project has a complete terminal-style local export, but it is explicitly not an official Terminal-Bench, SWE-bench, or other public benchmark runner artifact.",
        safeDefault: official.summary.selectedRunner
          ? "Keep using local-custom benchmark evidence for local calibration until a real official runner result exists."
          : "Continue using the local terminal-style task package for A/B validation until the first external runner target is chosen.",
        evidence: [
          `selected runner: ${official.summary.selectedRunner ?? "none"}`,
          `first official candidate for discussion: ${official.summary.firstOfficialCandidateForDiscussion ?? "none"}`,
          `input: ${report.input}`,
          `format: ${report.format}`,
          `tasks: ${report.summary.tasks}`,
          `benchmark result records: ${official.summary.benchmarkResultRecords}`,
          `local benchmark results: ${official.summary.localResults}`,
          `official result records: ${official.summary.officialRecords}`,
          `official benchmark results: ${official.summary.officialResults}`,
          `official benchmark comparable results: ${official.summary.officialComparableResults}`,
          `official benchmark non-comparable records: ${official.summary.officialNotComparable}`,
          `local-custom records: ${official.summary.localCustomRecords}`,
          `source manifest fresh: ${official.summary.localSourceManifestFresh}`,
          `diagnostics: ${official.summary.diagnostics}`
        ],
        options: [
          {
            id: "terminal_bench_first",
            label: "Target Terminal-Bench-style runner first",
            consequence: "Closest to the current task.md/test.sh/oracle shape, but still needs an adapter to the official harness format."
          },
          {
            id: "swe_bench_later",
            label: "Defer SWE-bench calibration",
            consequence: "Avoids Docker-heavy issue-fix benchmarking until the local repo-readiness signal is more mature."
          },
          {
            id: "keep_custom_runner",
            label: "Keep local custom runner only",
            consequence: "Preserves low-cost reproducibility, but does not provide public benchmark comparability."
          }
        ]
      }
    };
  }
  return {
    report,
    results,
    official,
    tasks: report.summary.tasks,
    complete: report.summary.complete,
    officialResults: official.summary.officialResults,
    officialComparableResults: official.summary.officialComparableResults,
    officialRecords: official.summary.officialRecords,
    officialNotComparable: official.summary.officialNotComparable,
    localCustomRecords: official.summary.localCustomRecords,
    selectedRunner: official.summary.selectedRunner,
    firstOfficialCandidateForDiscussion: official.summary.firstOfficialCandidateForDiscussion,
    benchmarkResultRecords: official.summary.benchmarkResultRecords,
    localResults: official.summary.localResults,
    sourceManifestFresh: official.summary.localSourceManifestFresh,
    diagnostics: official.summary.diagnostics,
    item: null
  };
}

async function readCiDecisionItem(root, diagnostics, risks = {}, decisionPolicy = {}) {
  const packageJson = await readJson(path.join(root, "package.json")).catch((error) => {
    diagnostics.push(warn("decisions.package.unavailable", `Cannot read package.json: ${error.message}`));
    return null;
  });
  const workflowsDir = path.join(root, ".github/workflows");
  const workflowFiles = pathExists(workflowsDir)
    ? (await readdir(workflowsDir).catch(() => [])).filter((file) => /\.(ya?ml)$/i.test(file))
    : [];
  const hasCheckCi = Boolean(packageJson?.scripts?.["check:ci"]);
  const keepLocalOnly = decisionPolicy.ciWorkflowIntegration === "keep_local_only";
  if (hasCheckCi && workflowFiles.length === 0) {
    return {
      hasCheckCi,
      workflowFiles,
      residualTreatmentRisks: risks.residualTreatmentRisks ?? 0,
      riskDecisionRequired: Boolean(risks.decisionRequired),
      workflowMode: keepLocalOnly ? "keep_local_only" : "undecided",
      approvalRequired: !keepLocalOnly,
      item: {
        id: "ci-workflow-integration",
        category: "release-gate",
        status: keepLocalOnly ? "local_only_recorded" : "approval_required",
        requiresHumanDecision: !keepLocalOnly,
        requiresApproval: !keepLocalOnly,
        requiresExternalEvidence: false,
        title: "Decide whether to wire check:ci into GitHub Actions",
        whyNow: keepLocalOnly
          ? "The user chose to keep check:ci local-only; no GitHub Actions workflow should be edited in this phase."
          : "A CI-ready strict gate exists, but no GitHub Actions workflow is present. Editing .github/workflows/** requires explicit approval.",
        safeDefault: "Leave workflows untouched and keep running npm.cmd run check:ci locally.",
        evidence: [
          "package script check:ci: present",
          "local strict gate command: npm.cmd run check:ci",
          `residual treatment risks: ${risks.residualTreatmentRisks ?? "unknown"}`,
          `ci risk decision required: ${Boolean(risks.decisionRequired)}`,
          "GitHub workflow files: 0",
          "remote CI coverage: false",
          `workflow approval required: ${!keepLocalOnly}`,
          `workflow mode: ${keepLocalOnly ? "keep_local_only" : "undecided"}`,
          "sensitive path boundary: .github/workflows/**"
        ],
        options: [
          {
            id: "approve_workflow",
            label: "Approve a local GitHub Actions workflow",
            consequence: "Allows check:ci to run in CI after explicit approval and a clean strict gate."
          },
          {
            id: "keep_local_only",
            label: "Keep CI gate local for now",
            consequence: "Avoids workflow changes while the project is still calibrating eval evidence."
          }
        ]
      }
    };
  }
  return {
    hasCheckCi,
    workflowFiles,
    residualTreatmentRisks: risks.residualTreatmentRisks ?? 0,
    riskDecisionRequired: Boolean(risks.decisionRequired),
    approvalRequired: false,
    item: null
  };
}

function summarizeItems(items, evidence) {
  const impactedGates = [...new Set(items.flatMap((item) => item.impactedGates ?? []))].sort();
  return {
    items: items.length,
    needsHumanDecision: items.filter((item) => item.requiresHumanDecision).length,
    approvalRequired: items.filter((item) => item.requiresApproval).length,
    externalEvidenceNeeded: items.filter((item) => item.requiresExternalEvidence).length,
    impactedGates,
    residualTreatmentRisks: evidence.risks.residualTreatmentRisks,
    liveManualResults: evidence.live.manualResults ?? 0,
    liveAgentRunResults: evidence.live.agentRunResults ?? 0,
    liveAgentRunEvidenceGaps: evidence.live.agentRunEvidenceGaps ?? 0,
    liveExternalResults: evidence.live.externalResults ?? 0,
    liveExternalPairs: evidence.live.externalPairs ?? 0,
    liveAgentRunPairGaps: evidence.live.agentRunPairGaps ?? 0,
    liveSelectedPairRecorded: Boolean(evidence.live.selectedPair?.recorded),
    liveSelectedPairAgentRun: Boolean(evidence.live.selectedPair?.agentRun),
    liveSelectedPairAgentRunRecordedSides: evidence.live.selectedPair?.agentRunRecordedSides ?? 0,
    liveSelectedPairEvidenceReadyAgentRunSides: evidence.live.selectedPair?.evidenceReadyAgentRunSides ?? 0,
    liveSelectedPairExternalEvidenceReady: Boolean(evidence.live.selectedPair?.externalEvidenceReady),
    liveRawNoteExpectedFiles: evidence.live.rawNotes?.expectedFiles ?? 0,
    liveRawNoteFilesPresent: evidence.live.rawNotes?.filesPresent ?? 0,
    liveRawNoteRecordableSides: evidence.live.rawNotes?.recordableSides ?? 0,
    liveRawNoteRecordedEvidenceReadySides: evidence.live.rawNotes?.recordedEvidenceReadySides ?? 0,
    liveRawNoteReady: Boolean(evidence.live.rawNotes?.ready),
    liveRawNoteDiagnostics: evidence.live.rawNotes?.diagnostics ?? 0,
    liveRawNoteWarnings: evidence.live.rawNotes?.warnings ?? 0,
    liveRawNoteErrors: evidence.live.rawNotes?.errors ?? 0,
    benchmarkTasks: evidence.benchmark.tasks ?? 0,
    benchmarkComplete: Boolean(evidence.benchmark.complete),
    benchmarkResultRecords: evidence.benchmark.benchmarkResultRecords ?? 0,
    benchmarkLocalResults: evidence.benchmark.localResults ?? 0,
    benchmarkSourceManifestFresh: Boolean(evidence.benchmark.sourceManifestFresh),
    benchmarkDiagnostics: evidence.benchmark.diagnostics ?? 0,
    officialBenchmarkSelectedRunner: evidence.benchmark.selectedRunner ?? null,
    officialBenchmarkFirstCandidateForDiscussion: evidence.benchmark.firstOfficialCandidateForDiscussion ?? null,
    officialBenchmarkRecords: evidence.benchmark.officialRecords ?? 0,
    officialBenchmarkResults: evidence.benchmark.officialResults ?? 0,
    officialBenchmarkComparableResults: evidence.benchmark.officialComparableResults ?? 0,
    officialBenchmarkNonComparableRecords: evidence.benchmark.officialNotComparable ?? 0,
    benchmarkLocalCustomRecords: evidence.benchmark.localCustomRecords ?? 0,
    checkCiScriptPresent: Boolean(evidence.ci.hasCheckCi),
    workflowFiles: evidence.ci.workflowFiles?.length ?? 0,
    ciResidualTreatmentRisks: evidence.ci.residualTreatmentRisks ?? evidence.risks.residualTreatmentRisks ?? 0,
    ciRiskDecisionRequired: Boolean(evidence.ci.riskDecisionRequired ?? evidence.risks.decisionRequired),
    ciWorkflowApprovalRequired: Boolean(evidence.ci.item?.requiresApproval)
  };
}

function renderDecisionQueue(report) {
  const lines = [
    "# Agent-Ready Decision Queue",
    "",
    `- Created: ${report.createdAt}`,
    `- Items: ${report.summary.items}`,
    `- Needs human decision: ${report.summary.needsHumanDecision}`,
    `- Approval required: ${report.summary.approvalRequired}`,
    `- External evidence needed: ${report.summary.externalEvidenceNeeded}`,
    `- Impacted gate IDs: ${report.summary.impactedGates.join(", ") || "none"}`,
    `- Residual treatment risks: ${report.summary.residualTreatmentRisks}`,
    `- Live external results: ${report.summary.liveExternalResults}`,
    `- Live agent-run results: ${report.summary.liveAgentRunResults}`,
    `- Live agent-run evidence gaps: ${report.summary.liveAgentRunEvidenceGaps}`,
    `- Live external A/B pairs: ${report.summary.liveExternalPairs}`,
    `- Live agent-run A/B pair gaps: ${report.summary.liveAgentRunPairGaps}`,
    `- Live selected pair recorded: ${report.summary.liveSelectedPairRecorded}`,
    `- Live selected pair agent-run: ${report.summary.liveSelectedPairAgentRun}`,
    `- Live selected pair agent-run recorded sides: ${report.summary.liveSelectedPairAgentRunRecordedSides}/2`,
    `- Live selected pair evidence-ready agent-run sides: ${report.summary.liveSelectedPairEvidenceReadyAgentRunSides}/2`,
    `- Live selected pair external evidence ready: ${report.summary.liveSelectedPairExternalEvidenceReady}`,
    `- Live raw-note expected files: ${report.summary.liveRawNoteExpectedFiles}`,
    `- Live raw-note files present: ${report.summary.liveRawNoteFilesPresent}`,
    `- Live raw-note recordable sides: ${report.summary.liveRawNoteRecordableSides}`,
    `- Live raw-note recorded evidence-ready sides: ${report.summary.liveRawNoteRecordedEvidenceReadySides}`,
    `- Live raw-note ready for record-notes: ${report.summary.liveRawNoteReady}`,
    `- Live raw-note diagnostics: ${report.summary.liveRawNoteDiagnostics}`,
    `- Live raw-note warnings: ${report.summary.liveRawNoteWarnings}`,
    `- Live raw-note errors: ${report.summary.liveRawNoteErrors}`,
    `- Benchmark tasks: ${report.summary.benchmarkTasks}`,
    `- Benchmark result records: ${report.summary.benchmarkResultRecords}`,
    `- Local benchmark results: ${report.summary.benchmarkLocalResults}`,
    `- Benchmark source manifest fresh: ${report.summary.benchmarkSourceManifestFresh}`,
    `- Benchmark diagnostics: ${report.summary.benchmarkDiagnostics}`,
    `- Official benchmark selected runner: ${report.summary.officialBenchmarkSelectedRunner ?? "none"}`,
    `- Official benchmark first candidate for discussion: ${report.summary.officialBenchmarkFirstCandidateForDiscussion ?? "none"}`,
    `- Official benchmark result records: ${report.summary.officialBenchmarkRecords}`,
    `- Official benchmark results: ${report.summary.officialBenchmarkResults}`,
    `- Official benchmark comparable results: ${report.summary.officialBenchmarkComparableResults}`,
    `- Official benchmark non-comparable records: ${report.summary.officialBenchmarkNonComparableRecords}`,
    `- Benchmark local-custom records: ${report.summary.benchmarkLocalCustomRecords}`,
    `- Check:ci script present: ${report.summary.checkCiScriptPresent}`,
    `- Workflow files: ${report.summary.workflowFiles}`,
    `- CI residual treatment risks: ${report.summary.ciResidualTreatmentRisks}`,
    `- CI risk decision required: ${report.summary.ciRiskDecisionRequired}`,
    `- CI workflow approval required: ${report.summary.ciWorkflowApprovalRequired}`,
    "",
    "## Items",
    ""
  ];
  if (!report.items.length) {
    lines.push("- No current human decision items.");
  }
  for (const item of report.items) {
    lines.push(`### ${item.id}`);
    lines.push("");
    lines.push(`- Title: ${item.title}`);
    lines.push(`- Category: ${item.category}`);
    lines.push(`- Status: ${item.status}`);
    lines.push(`- Requires human decision: ${item.requiresHumanDecision}`);
    lines.push(`- Requires approval: ${item.requiresApproval}`);
    lines.push(`- Requires external evidence: ${item.requiresExternalEvidence}`);
    lines.push(`- Impacted gates: ${(item.impactedGates ?? []).join(", ") || "none"}`);
    lines.push(`- Why now: ${item.whyNow}`);
    lines.push(`- Safe default: ${item.safeDefault}`);
    lines.push("- Evidence:");
    for (const evidence of item.evidence) {
      lines.push(`  - ${evidence}`);
    }
    lines.push("- Options:");
    for (const option of item.options) {
      lines.push(`  - ${option.id}: ${option.label}. ${option.consequence}`);
    }
    lines.push("");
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
  lines.push("- This queue does not make decisions or apply policy.");
  lines.push("- Items marked approval_required need explicit user approval before workflow or boundary changes.");
  lines.push("- External evidence items should be resolved with recorded live results or kept as known evidence gaps.");
  return `${lines.join("\n")}\n`;
}

function warn(code, message, details = {}) {
  return { severity: "warning", code, message, details };
}

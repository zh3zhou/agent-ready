import path from "node:path";
import { evalAudit } from "./audit.js";
import { decisionQueue } from "./decisions.js";
import { evidenceReadiness } from "./evidence.js";
import { writeTextFile } from "./fs-utils.js";

export async function evalClaims(root, options = {}) {
  const diagnostics = [];
  const inputOptions = withoutOut(options);
  const evidence = options.evidence ?? await capture("claims.evidence", diagnostics, () => evidenceReadiness(root, inputOptions));
  const decisions = options.decisions ?? await capture("claims.decisions", diagnostics, () => decisionQueue(root, inputOptions));
  const audit = options.audit ?? await capture("claims.audit", diagnostics, () => evalAudit(root, { ...inputOptions, evidence, decisions }));
  const claims = buildClaims({ evidence, audit, decisions });
  const summary = summarizeClaims(claims);
  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-claim-boundary-report",
    createdAt: new Date().toISOString(),
    summary,
    readiness: evidence?.readiness ?? null,
    claims,
    diagnostics
  };
  report.markdown = renderClaimsReport(report);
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

function rawNoteClaimEvidence(summary = {}) {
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

function officialBenchmarkClaimEvidence(summary = {}) {
  return [
    `public benchmark ready: ${Boolean(summary.publicBenchmarkReady)}`,
    `selected runner: ${summary.officialBenchmarkSelectedRunner ?? "none"}`,
    `first official candidate for discussion: ${summary.officialBenchmarkFirstCandidateForDiscussion ?? "none"}`,
    `benchmark result records: ${summary.benchmarkResultRecords ?? 0}`,
    `official result records: ${summary.officialBenchmarkRecords ?? 0}`,
    `official benchmark results: ${summary.officialBenchmarkResults ?? 0}`,
    `official benchmark comparable results: ${summary.officialBenchmarkComparableResults ?? 0}`,
    `official benchmark non-comparable records: ${summary.officialBenchmarkNonComparableRecords ?? 0}`,
    `local-custom records: ${summary.benchmarkLocalCustomRecords ?? 0}`,
    `benchmark tasks: ${summary.benchmarkTasks ?? 0}`,
    `benchmark source manifest fresh: ${Boolean(summary.benchmarkSourceManifestFresh)}`
  ];
}

function taskCoverageClaimEvidence(summary = {}) {
  return [
    `task coverage trace diagnostics: ${summary.taskCoverageTraceDiagnostics ?? 0} (${summary.taskCoverageTraceDiagnosticErrors ?? 0} errors, ${summary.taskCoverageTraceDiagnosticWarnings ?? 0} warnings)`,
    `task coverage live diagnostics: ${summary.taskCoverageLiveDiagnostics ?? 0} (${summary.taskCoverageLiveDiagnosticErrors ?? 0} errors, ${summary.taskCoverageLiveDiagnosticWarnings ?? 0} warnings)`
  ];
}

function buildClaims({ evidence, audit, decisions }) {
  const summary = evidence?.summary ?? {};
  const labReadiness = evidence?.readiness?.lab;
  const requirements = new Map((audit?.requirements ?? []).map((item) => [item.id, item]));
  const decisionItems = decisions?.items ?? [];
  const decisionIds = new Set(decisionItems.map((item) => item.id));
  const decisionById = new Map(decisionItems.map((item) => [item.id, item]));
  const localEvidenceReady = labReadiness?.local ?? summary.localEvidenceReady;
  const liveEvidenceReady = labReadiness?.live ?? summary.externalEvidenceReady;
  const publicBenchmarkReady = labReadiness?.officialBenchmark ?? summary.publicBenchmarkReady;
  const localGainReady = localEvidenceReady &&
    requirementComplete(requirements, "eval.ab_materialized") &&
    requirementComplete(requirements, "tasks.mvp_coverage") &&
    requirementComplete(requirements, "traces.provenance_classified");
  const localCalibratedReady = localEvidenceReady &&
    (summary.evidenceLevel === "local-calibrated" || summary.evidenceLevel === "external-calibrated");
  const liveExternalReady = Boolean(liveEvidenceReady);
  const officialBenchmarkReady = Boolean(publicBenchmarkReady);
  const externalCalibrationReady = labReadiness?.externalCalibration ?? Boolean(summary.externalCalibrationReady);
  const ciRiskOpen = Number(summary.treatmentRisks ?? 0) > 0;
  const ciWorkflowDecision = decisionById.get("ci-workflow-integration");
  const ciWorkflowOpen = Boolean(ciWorkflowDecision?.requiresHumanDecision || ciWorkflowDecision?.requiresApproval);

  return [
    claim({
      id: "claim.local_fixture_gain",
      status: localGainReady ? "supported" : "blocked",
      claim: "Local JS/TS fixture A/B evaluation shows agent-ready treatment improves repository readiness.",
      allowed: localGainReady
        ? `Across ${summary.materializedCases ?? 0} local fixtures, treatment success is ${summary.treatmentSuccessRate ?? "unknown"} and local evidence is structurally ready.`
        : "Do not claim local fixture gain until materialized eval, task coverage, and trace provenance are complete.",
      caveats: [
        "This is a local fixture benchmark, not a public leaderboard result.",
        "Residual treatment risks remain visible and are not hidden by the success rate."
      ],
      evidence: [
        `local evidence ready: ${Boolean(summary.localEvidenceReady)}`,
        `materialized cases: ${summary.materializedCases ?? 0}`,
        `treatment success rate: ${summary.treatmentSuccessRate ?? 0}`,
        `treatment risks: ${summary.treatmentRisks ?? 0}`,
        ...taskCoverageClaimEvidence(summary)
      ],
      nextEvidence: localGainReady ? "Keep reports fresh after fixture or scoring changes." : "Run materialized eval, trace coverage, task coverage, and audit."
    }),
    claim({
      id: "claim.agent_first_cli_compatible",
      status: requirementComplete(requirements, "position.agent_first_cli_compatible") ? "supported" : "blocked",
      claim: "The project is agent-first and still usable through a human CLI.",
      allowed: "The generated Agent adapters and `agent-ready` CLI are both present, so Agents and humans can use the same documented commands.",
      caveats: [
        "Agent-first does not mean live Agent execution is required for normal CLI use.",
        "Generated adapters remain tied to `agent.project.yaml` checksums."
      ],
      evidence: requirementEvidence(requirements, "position.agent_first_cli_compatible"),
      nextEvidence: "Run `agent-ready generate`, `agent-ready lint`, and `agent-ready verify --dry-run` after contract edits."
    }),
    claim({
      id: "claim.local_calibrated",
      status: localCalibratedReady ? "supported" : "blocked",
      claim: "The current evidence level is local-calibrated.",
      allowed: localCalibratedReady
        ? "Local deterministic, trace, task, live/manual, and terminal-style export evidence is structurally complete."
        : "Do not claim local calibration until local evidence readiness is true and task coverage diagnostics are clean.",
      caveats: [
        "Local-calibrated does not mean real external Agent evidence exists.",
        "Read-only Agent review traces do not count as live Agent execution."
      ],
      evidence: [
        `evidence level: ${summary.evidenceLevel ?? "unknown"}`,
        `local evidence ready: ${Boolean(summary.localEvidenceReady)}`,
        `external evidence ready: ${Boolean(summary.externalEvidenceReady)}`,
        `public benchmark ready: ${Boolean(summary.publicBenchmarkReady)}`,
        `external calibration ready: ${externalCalibrationReady}`,
        `trace manual samples: ${summary.traceManualSamples ?? 0}`,
        `trace read-only review samples: ${summary.traceReadOnlyReviewSamples ?? 0}`,
        `trace agent-run samples: ${summary.traceAgentRunSamples ?? 0}`,
        ...taskCoverageClaimEvidence(summary),
        ...rawNoteClaimEvidence(summary)
      ],
      nextEvidence: localCalibratedReady
        ? "Record one evidence-ready live Agent baseline/treatment pair with `--provenance agent-run` plus `--notes` or `--evidence` to move toward external calibration."
        : "Fix local evidence readiness gaps, including task coverage warning/error diagnostics, before claiming local calibration."
    }),
    claim({
      id: "claim.live_agent_handoff_ready",
      status: requirementComplete(requirements, "live.agent_handoff_ready") ? "supported" : "blocked",
      claim: "The next real Agent A/B run has a controller-verifiable handoff bundle.",
      allowed: requirementComplete(requirements, "live.agent_handoff_ready")
        ? "The selected live Agent A/B pair is side-execution-ready: it has a verified transfer bundle, contract-ready worker briefs, and a controller checklist, while record-notes and external-claim stages remain separately gated."
        : "Do not claim the live Agent handoff is ready until bundle verification and controller checklist evidence pass.",
      caveats: [
        "Handoff-ready means ready to execute the real Agent pair; it is not external Agent evidence.",
        "Raw-note templates must still be filled by real side runs before recording evidence."
      ],
      evidence: requirementEvidence(requirements, "live.agent_handoff_ready"),
      nextEvidence: "Run the prepared treatment and baseline side briefs with a real Agent, then pass intake, record-notes, and pair verification."
    }),
    claim({
      id: "claim.external_agent_gain",
      status: liveExternalReady ? "supported" : "blocked",
      claim: "A real external Agent end-to-end run confirms the framework gain.",
      allowed: liveExternalReady
        ? "At least one baseline/treatment live pair is backed by evidence-ready real Agent runs."
        : "Do not claim real external Agent validation yet.",
      caveats: [
        "Manual simulations and read-only reviews are useful calibration evidence, but they are not external Agent runs."
      ],
      evidence: [
        `external calibration ready: ${externalCalibrationReady}`,
        `live external results: ${summary.liveExternalResults ?? 0}`,
        `live external A/B pairs: ${summary.liveExternalPairs ?? 0}`,
        `live agent-run pair gaps: ${summary.liveAgentRunEvidencePairGaps ?? 0}`,
        `live manual results: ${summary.liveManualResults ?? 0}`,
        `live read-only review results: ${summary.liveReadOnlyReviewResults ?? 0}`,
        ...rawNoteClaimEvidence(summary),
        `decision item present: ${decisionIds.has("live-agent-evidence")}`
      ],
      nextEvidence: "Run one manual-smoke treatment task and its paired baseline task with a real external Agent, then record both with `--provenance agent-run` plus `--notes` or `--evidence`."
    }),
    claim({
      id: "claim.official_benchmark_comparable",
      status: officialBenchmarkReady ? "supported" : "blocked",
      claim: "The project has an official public benchmark result.",
      allowed: officialBenchmarkReady
        ? "An official external benchmark result is recorded."
        : "Only claim a Terminal-Bench-inspired local export, not official benchmark comparability.",
      caveats: [
        "The current terminal-style pack is a local calibration bridge, not an official runner artifact."
      ],
      evidence: [
        `external calibration ready: ${externalCalibrationReady}`,
        ...officialBenchmarkClaimEvidence(summary),
        `decision item present: ${decisionIds.has("external-benchmark-runner")}`
      ],
      nextEvidence: "Choose an official runner target, implement the adapter, and record the first official result."
    }),
    claim({
      id: "claim.official_benchmark_handoff_ready",
      status: requirementComplete(requirements, "benchmark.official_handoff_ready") ? "supported" : "blocked",
      claim: "The first official benchmark runner decision has a prepared execution handoff.",
      allowed: requirementComplete(requirements, "benchmark.official_handoff_ready")
        ? "The official benchmark handoff is ready for runner selection and preserves the boundary that no public runner has been chosen, run, or recorded by the handoff."
        : "Do not claim official benchmark handoff readiness until the handoff report is fresh and ready for runner selection.",
      caveats: [
        "Handoff-ready is not official benchmark comparability.",
        "The first public runner target still requires a human format choice before adapter or official-run work."
      ],
      evidence: requirementEvidence(requirements, "benchmark.official_handoff_ready"),
      nextEvidence: "Choose the first official runner target, run or implement the matching adapter, record official-comparable evidence, and require official verification."
    }),
    claim({
      id: "claim.decision_materials_ready",
      status: requirementComplete(requirements, "decisions.discussion_artifacts_ready") ? "supported" : "blocked",
      claim: "The open human decisions are ready for discussion with packet, worksheet, verification, impact, and execution-plan evidence.",
      allowed: requirementComplete(requirements, "decisions.discussion_artifacts_ready")
        ? "The decision pack, fillable worksheet, worksheet verification, impact map, and execution plan are present and internally aligned for the current open decisions."
        : "Do not claim decision materials are ready until packet, worksheet, verification, impact, and execution-plan reports are fresh and aligned.",
      caveats: [
        "Decision-material readiness does not mean the decisions are resolved.",
        "A ready worksheet records decisions, but evidence-producing choices still need their follow-up artifacts before broad claims change."
      ],
      evidence: requirementEvidence(requirements, "decisions.discussion_artifacts_ready"),
      nextEvidence: "Use the worksheet to record explicit choices, then regenerate decision, audit, claim, gate, and check reports."
    }),
    claim({
      id: "claim.ci_release_ready",
      status: ciRiskOpen || ciWorkflowOpen ? "blocked" : "supported",
      claim: "`check:ci` is ready to act as a release or automation gate.",
      allowed: ciRiskOpen || ciWorkflowOpen
        ? "Keep `check:ci` as a local strict command until residual risk and workflow approval boundaries are resolved."
        : "`check:ci` can be treated as a release gate under the current project contract.",
      caveats: [
        "Editing `.github/workflows/**` requires explicit approval.",
        "Strict mode intentionally fails while residual treatment risks are unresolved or release workflow coverage is intentionally local-only."
      ],
      evidence: [
        `ci residual treatment risk open: ${ciRiskOpen}`,
        `workflow integration decision open: ${ciWorkflowOpen}`,
        `approval required: ${decisions?.summary?.approvalRequired ?? 0}`
      ],
      nextEvidence: "Record whether CI stays local-only or an approved workflow will be created; do not claim remote CI coverage from local-only posture."
    }),
    claim({
      id: "claim.project_complete",
      status: audit?.summary?.overallStatus === "complete" ? "supported" : "blocked",
      claim: "The full project objective is complete.",
      allowed: audit?.summary?.overallStatus === "complete"
        ? "All audited requirements are complete with no open decisions."
        : "Do not mark the full objective complete while audit requirements are partial or need decisions.",
      caveats: [
        "Completion requires requirement-by-requirement evidence, not just passing local tests."
      ],
      evidence: [
        `audit overall status: ${audit?.summary?.overallStatus ?? "unknown"}`,
        `external calibration ready: ${externalCalibrationReady}`,
        `complete requirements: ${audit?.summary?.complete ?? 0}`,
        `partial requirements: ${audit?.summary?.partial ?? 0}`,
        `needs decision: ${audit?.summary?.needsDecision ?? 0}`,
        `missing requirements: ${audit?.summary?.missing ?? 0}`
      ],
      nextEvidence: "Close the remaining audit items or keep the goal active."
    })
  ];
}

function claim({ id, status, claim, allowed, caveats, evidence, nextEvidence }) {
  return { id, status, claim, allowed, caveats, evidence, nextEvidence };
}

function summarizeClaims(claims) {
  const counts = claims.reduce((summary, item) => {
    summary[item.status] = (summary[item.status] ?? 0) + 1;
    return summary;
  }, { supported: 0, limited: 0, blocked: 0 });
  return {
    claims: claims.length,
    supported: counts.supported,
    limited: counts.limited,
    blocked: counts.blocked,
    blockedClaims: claims.filter((item) => item.status === "blocked").map((item) => item.id),
    overallStatus: counts.blocked > 0 ? "claims-limited" : "claims-supported"
  };
}

function renderClaimsReport(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Claim Boundary Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Overall status: ${summary.overallStatus}`,
    `- Claims: ${summary.claims}`,
    `- Supported claims: ${summary.supported}`,
    `- Limited claims: ${summary.limited}`,
    `- Blocked claims: ${summary.blocked}`,
    "",
    "## Claim Boundaries",
    "",
    "| Claim | Status | Allowed statement | Evidence | Next evidence |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const item of report.claims) {
    lines.push(`| ${item.id} | ${item.status} | ${escapeTable(item.allowed)} | ${escapeTable(item.evidence.join("; "))} | ${escapeTable(item.nextEvidence)} |`);
  }
  lines.push("", "## Caveats", "");
  for (const item of report.claims) {
    lines.push(`### ${item.id}`, "");
    for (const caveat of item.caveats) {
      lines.push(`- ${caveat}`);
    }
    lines.push("");
  }
  lines.push("## Interpretation", "");
  lines.push("- Supported means the statement is acceptable as written with the listed caveats.");
  lines.push("- Limited means the evidence supports only a narrower version of the statement.");
  lines.push("- Blocked means current evidence is missing, contradicts the claim, or requires a human decision first.");
  lines.push("- This report does not run external Agents, choose benchmark targets, accept risks, or edit CI workflows.");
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

function requirementComplete(requirements, id) {
  return requirements.get(id)?.status === "complete";
}

function requirementEvidence(requirements, id) {
  return requirements.get(id)?.evidence ?? [`${id}: missing`];
}

function escapeTable(value) {
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

import { impactedGatesForDecision } from "./decision-gates.js";

export function buildGateReportFromCheck(check, root, options = {}) {
  const checkSummary = check.summary ?? {};
  const reportFreshnessMode = options.reportFreshnessMode ?? (checkSummary.reportsFreshness ? "checked" : "skipped");
  const gates = buildGates(check, { reportFreshnessMode });
  const summary = summarizeGates(gates);
  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-gate-report",
    createdAt: new Date().toISOString(),
    root,
    readinessLevel: readinessLevel(gates),
    summary,
    gates,
    nextActions: (check.nextActions ?? []).map(canonicalizeCommandText),
    markdown: ""
  };
  report.markdown = renderGateReport(report);
  return report;
}

function buildGates(check, options = {}) {
  const summary = check.summary ?? {};
  const checks = summary.checks ?? {};
  const evidence = summary.evidenceReadiness ?? {};
  const reportsFreshness = summary.reportsFreshness;
  const completion = summary.completionAudit ?? {};
  const claims = summary.claimBoundaries ?? {};
  const livePair = summary.livePairVerification ?? {};
  const benchmark = summary.benchmarkOfficial ?? {};
  const ci = summary.ciWorkflowIntegration ?? {};
  const decisionItems = decisionItemsFromSummary(summary);
  const openHumanDecisionValue = summary.decisionQueue?.needsHumanDecision ?? completion.needsDecision;
  const openHumanDecisions = Number.isFinite(openHumanDecisionValue) ? openHumanDecisionValue : null;
  const ciApprovalKnown = typeof ci.approvalRequired === "boolean";
  const failedChecks = Number.isFinite(checks.failed) ? checks.failed : null;
  const warningChecks = Number.isFinite(checks.warning) ? checks.warning : null;
  const product = check.readiness?.product ?? summary.readiness?.product ?? summary.product ?? {};
  const lab = check.readiness?.lab ?? summary.readiness?.lab ?? summary.lab ?? {};
  const readinessDecisions = check.readiness?.decisions ?? summary.readiness?.decisions ?? {};
  const readinessCi = check.readiness?.ci ?? summary.readiness?.ci ?? summary.ci ?? {};
  const productReady = typeof product.ready === "boolean" ? product.ready : Boolean(check.ok);
  const liveReady = typeof lab.live === "boolean" ? lab.live : Boolean(livePair.externalEvidenceReady);
  const officialBenchmarkReady = typeof lab.officialBenchmark === "boolean" ? lab.officialBenchmark : Boolean(benchmark.officialEvidenceReady);
  const externalCalibrationReady = typeof lab.externalCalibration === "boolean"
    ? lab.externalCalibration
    : Boolean(
      (evidence.externalCalibrationReady ?? (evidence.externalEvidenceReady && evidence.publicBenchmarkReady)) &&
      evidence.externalEvidenceReady &&
      evidence.publicBenchmarkReady &&
      livePair.externalEvidenceReady &&
      benchmark.officialEvidenceReady
    );
  const gates = [
    gate({
      id: "product-ready",
      title: "Local product ready",
      passed: productReady,
      command: "node bin/agent-ready.js check",
      evidence: [
        `product ready: ${productReady}`,
        `contract valid: ${product.contractValid ?? "unknown"}`,
        `adapters current: ${product.adaptersCurrent ?? "unknown"}`,
        `validation plan valid: ${product.validationPlanValid ?? "unknown"}`,
        `doctor blocking findings: ${product.doctorBlockingFindings ?? "unknown"}`,
        `failed checks: ${checks.failed ?? "unknown"}`,
        `warning checks: ${checks.warning ?? "unknown"}`
      ],
      gap: "Run doctor, repair the local contract/adapters/validation plan, and rerun the product check."
    }),
    gate({
      id: "decisions-resolved",
      title: "Human decisions resolved",
      passed: typeof readinessDecisions.resolved === "boolean"
        ? readinessDecisions.resolved
        : openHumanDecisions !== null && openHumanDecisions === 0,
      command: "node bin/agent-ready.js lab decisions --require-resolved",
      evidence: [
        `open human decisions: ${openHumanDecisions ?? "unknown"}`,
        `audit needs-decision requirements: ${completion.needsDecision ?? "unknown"}`,
        `completion status: ${completion.overallStatus ?? "unknown"}`
      ],
      gap: "Use docs/agent/decision-pack.md and the worksheet to record choices; deferrals remain blocked until underlying policy, evidence, or workflow state changes."
    }),
    gate({
      id: "external-calibration-ready",
      title: "External calibration ready",
      passed: externalCalibrationReady,
      command: "node bin/agent-ready.js lab evidence --require-external",
      evidence: [
        `evidence level: ${evidence.evidenceLevel ?? "unknown"}`,
        `external evidence ready: ${Boolean(evidence.externalEvidenceReady)}`,
        `public benchmark ready: ${Boolean(evidence.publicBenchmarkReady)}`,
        `external calibration ready: ${externalCalibrationReady}`,
        `live external A/B pairs: ${evidence.liveExternalPairs ?? "unknown"}`,
        `live pair external evidence ready: ${Boolean(livePair.externalEvidenceReady)}`,
        `selected pair agent-run recorded sides: ${formatPairSideCount(evidence.liveSelectedPairAgentRunRecordedSides)}`,
        `selected pair evidence-ready agent-run sides: ${formatPairSideCount(evidence.liveSelectedPairEvidenceReadyAgentRunSides)}`,
        `raw-note files present: ${formatRawNoteCount(evidence.liveRawNoteFilesPresent, evidence.liveRawNoteExpectedFiles)}`,
        `raw-note recordable sides: ${formatRawNoteCount(evidence.liveRawNoteRecordableSides, evidence.liveRawNoteExpectedFiles)}`,
        `raw-note ready for record-notes: ${Boolean(evidence.liveRawNoteReady)}`,
        `raw-note diagnostics: ${evidence.liveRawNoteDiagnostics ?? "unknown"} (${evidence.liveRawNoteErrors ?? "unknown"} errors, ${evidence.liveRawNoteWarnings ?? "unknown"} warnings)`,
        `official benchmark evidence ready: ${Boolean(benchmark.officialEvidenceReady)}`,
        `official benchmark results: ${evidence.officialBenchmarkResults ?? "unknown"}`
      ],
      gap: "Record at least one evidence-ready live Agent A/B pair and one official benchmark result before claiming external calibration."
    }),
    gate({
      id: "live-agent-pair-ready",
      title: "Live Agent A/B pair ready",
      passed: liveReady,
      command: "node bin/agent-ready.js lab live pair-verify --require-ready",
      evidence: [
        `pair recorded: ${Boolean(livePair.pairRecorded)}`,
        `pair agent-run: ${Boolean(livePair.pairAgentRun)}`,
        `agent-run recorded sides: ${formatPairSideCount(livePair.agentRunRecordedSides)}`,
        `evidence-ready agent-run sides: ${formatPairSideCount(livePair.evidenceReadyAgentRunSides)}`,
        `pair evidence-ready: ${Boolean(livePair.pairEvidenceReady)}`,
        `external evidence ready: ${Boolean(livePair.externalEvidenceReady)}`,
        `raw-note files present: ${formatRawNoteCount(evidence.liveRawNoteFilesPresent, evidence.liveRawNoteExpectedFiles)}`,
        `raw-note recordable sides: ${formatRawNoteCount(evidence.liveRawNoteRecordableSides, evidence.liveRawNoteExpectedFiles)}`,
        `raw-note ready for record-notes: ${Boolean(evidence.liveRawNoteReady)}`,
        `raw-note diagnostics: ${evidence.liveRawNoteDiagnostics ?? "unknown"} (${evidence.liveRawNoteErrors ?? "unknown"} errors, ${evidence.liveRawNoteWarnings ?? "unknown"} warnings)`
      ],
      gap: "Run the planned baseline/treatment pair with a real Agent and record both sides with provenance agent-run plus notes or evidence."
    }),
    gate({
      id: "official-benchmark-ready",
      title: "Official benchmark evidence ready",
      passed: officialBenchmarkReady,
      command: "node bin/agent-ready.js lab benchmark official-verify --require-ready",
      evidence: [
        `selected runner: ${benchmark.selectedRunner ?? "none"}`,
        `first official candidate for discussion: ${benchmark.firstOfficialCandidateForDiscussion ?? "none"}`,
        `local export ready: ${Boolean(benchmark.localExportReady)}`,
        `local source manifest fresh: ${Boolean(benchmark.localSourceManifestFresh)}`,
        `official evidence ready: ${Boolean(benchmark.officialEvidenceReady)}`,
        `official result records: ${benchmark.officialRecords ?? "unknown"}`,
        `official-comparable results: ${benchmark.officialComparableResults ?? "unknown"}`,
        `official non-comparable records: ${benchmark.officialNotComparable ?? "unknown"}`,
        `local-custom records: ${benchmark.localCustomRecords ?? "unknown"}`
      ],
      gap: "Choose an official runner target and record official-comparable evidence separately from local-custom runs."
    }),
    gate({
      id: "lab-completion-ready",
      title: "Laboratory completion audit ready",
      passed: completion.overallStatus === "complete",
      command: "node bin/agent-ready.js lab audit --require-complete",
      evidence: [
        `overall status: ${completion.overallStatus ?? "unknown"}`,
        `complete: ${completion.complete ?? "unknown"}`,
        `partial: ${completion.partial ?? "unknown"}`,
        `needs decision: ${completion.needsDecision ?? "unknown"}`
      ],
      gap: "Close partial and needs-decision laboratory audit items before marking the laboratory milestone complete."
    }),
    gate({
      id: "claims-supported",
      title: "Broad claims supported",
      passed: claims.overallStatus === "claims-supported",
      command: "node bin/agent-ready.js lab claims --require-supported",
      evidence: [
        `overall status: ${claims.overallStatus ?? "unknown"}`,
        `supported: ${claims.supported ?? "unknown"}`,
        `blocked: ${claims.blocked ?? "unknown"}`
      ],
      gap: "Keep blocked claims out of status/release text until supporting evidence exists."
    }),
    gate({
      id: "remote-ci-ready",
      title: "Remote CI coverage ready",
      passed: Boolean(readinessCi.remoteReady),
      command: "npm run check:ci",
      evidence: [
        `check ok: ${Boolean(check.ok)}`,
        `failed checks: ${failedChecks ?? "unknown"}`,
        `warning checks: ${warningChecks ?? "unknown"}`,
        `check:ci script present: ${Boolean(ci.checkCiScriptPresent)}`,
        `workflow files: ${ci.workflowFiles ?? "unknown"}`,
        `remote workflow present: ${readinessCi.remoteWorkflow ?? "unknown"}`,
        `remote CI evidence ready: ${readinessCi.remoteReady ?? "unknown"}`,
        `approval required: ${ciApprovalKnown ? ci.approvalRequired : "unknown"}`
      ],
      gap: "Resolve strict-check warnings and record whether CI stays local-only or an approved workflow will be created; local-only does not provide remote CI coverage."
    })
  ];
  return gates.map((item) => ({
    ...item,
    relatedDecisions: relatedDecisionsForGate(item.id, decisionItems)
  }));
}

function gate({ id, title, passed, command, evidence, gap }) {
  return {
    id,
    title,
    status: passed ? "passed" : "blocked",
    command,
    evidence,
    gap: passed ? "none" : gap
  };
}

function decisionItemsFromSummary(summary) {
  return (summary.decisionItems ?? []).filter((item) => item?.id).map((item) => ({
    id: item.id,
    requiresHumanDecision: Boolean(item.requiresHumanDecision),
    impactedGates: (item.impactedGates?.length ? item.impactedGates : impactedGatesForDecision(item.id))
  }));
}

function relatedDecisionsForGate(gateId, decisionItems) {
  const related = new Set();
  for (const item of decisionItems) {
    if (gateId === "decisions-resolved" && !item.requiresHumanDecision) continue;
    if (item.impactedGates.includes(gateId)) related.add(item.id);
  }
  return [...related];
}

function summarizeGates(gates) {
  const passed = gates.filter((item) => item.status === "passed").length;
  const blocked = gates.filter((item) => item.status === "blocked").length;
  const statusById = Object.fromEntries(gates.map((item) => [item.id, item.status]));
  const productReady = statusById["product-ready"] === "passed";
  const externalReady = statusById["external-calibration-ready"] === "passed";
  const remoteCiReady = statusById["remote-ci-ready"] === "passed";
  const labGateIds = [
    "decisions-resolved",
    "external-calibration-ready",
    "live-agent-pair-ready",
    "official-benchmark-ready",
    "lab-completion-ready",
    "claims-supported"
  ];
  const labReady = labGateIds.every((id) => statusById[id] === "passed");
  return {
    gates: gates.length,
    passed,
    blocked,
    ready: productReady,
    productReady,
    labReady,
    remoteCiReady,
    localReady: productReady,
    externalReady,
    completeReady: blocked === 0,
    blockedIds: gates.filter((item) => item.status === "blocked").map((item) => item.id),
    legacy: {
      gateAliases: {
        "local-framework-ready": statusById["product-ready"],
        "external-evidence-ready": statusById["external-calibration-ready"],
        "completion-ready": statusById["lab-completion-ready"],
        "ci-release-ready": statusById["remote-ci-ready"]
      },
      completeReady: blocked === 0
    }
  };
}

function readinessLevel(gates) {
  const byId = Object.fromEntries(gates.map((item) => [item.id, item.status]));
  if (gates.every((item) => item.status === "passed")) return "product-lab-and-remote-ci-ready";
  if (byId["external-calibration-ready"] === "passed") return "product-and-lab-evidence-ready-with-open-gates";
  if (byId["product-ready"] === "passed") return "product-ready-with-open-lab-gates";
  return "not-ready";
}

function formatRawNoteCount(value, expected) {
  const left = value ?? "unknown";
  const right = expected ?? "unknown";
  return `${left}/${right}`;
}

function formatPairSideCount(value) {
  return `${value ?? "unknown"}/2`;
}

function formatReportFreshnessEvidence(reportsFreshness, mode) {
  if (mode === "checked") {
    return `report freshness: checked, reports ${reportsFreshness?.reports ?? "unknown"}, diagnostics ${reportsFreshness?.diagnostics ?? "unknown"}`;
  }
  return "report freshness: skipped (use eval gates --full-check to include generated report freshness)";
}

function renderGateReport(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Gate Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Readiness level: ${report.readinessLevel}`,
    `- Gates: ${summary.gates}`,
    `- Passed: ${summary.passed}`,
    `- Blocked: ${summary.blocked}`,
    `- Ready: ${summary.ready}`,
    `- Product ready: ${summary.productReady}`,
    `- Laboratory ready: ${summary.labReady}`,
    `- Remote CI ready: ${summary.remoteCiReady}`,
    `- Local ready: ${summary.localReady}`,
    `- External ready: ${summary.externalReady}`,
    `- Complete ready: ${summary.completeReady}`,
    `- Blocked gate IDs: ${summary.blockedIds.length ? summary.blockedIds.join(", ") : "none"}`,
    "",
    "## Gates",
    "",
    "| Gate ID | Gate | Status | Related decisions | Command | Gap |",
    "| --- | --- | --- | --- | --- | --- |"
  ];
  for (const item of report.gates) {
    lines.push(`| ${escapeTable(item.id)} | ${escapeTable(item.title)} | ${item.status} | ${escapeTable(formatRelatedDecisions(item.relatedDecisions))} | \`${escapeTable(item.command)}\` | ${escapeTable(item.gap)} |`);
  }
  lines.push("", "## Evidence");
  for (const item of report.gates) {
    lines.push("", `### ${item.title}`, "", `- Status: ${item.status}`, `- Command: \`${item.command}\``);
    lines.push(`- Related decisions: ${formatRelatedDecisions(item.relatedDecisions)}`);
    for (const evidence of item.evidence) lines.push(`- ${evidence}`);
  }
  lines.push("", "## Next Actions");
  if (report.nextActions.length) {
    for (const action of report.nextActions) lines.push(`- ${action}`);
  } else {
    lines.push("- none");
  }
  lines.push("", "## Interpretation", "", "- This report summarizes existing gates; it does not run external Agents, choose public benchmarks, accept risks, or edit CI workflows.");
  return `${lines.join("\n")}\n`;
}

function escapeTable(value) {
  return String(value ?? "").replaceAll("|", "\\|");
}

function formatRelatedDecisions(decisions = []) {
  return decisions.length ? decisions.join(", ") : "none";
}

function canonicalizeCommandText(value) {
  return String(value)
    .replaceAll("node bin/agent-ready.js eval", "node bin/agent-ready.js lab")
    .replaceAll("npm.cmd run check:ci", "npm run check:ci");
}

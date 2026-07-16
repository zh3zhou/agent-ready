import path from "node:path";
import { evalAudit } from "./audit.js";
import { evalClaims } from "./claims.js";
import { impactedGatesForDecision } from "./decision-gates.js";
import { decisionQueue } from "./decisions.js";
import { evidenceReadiness } from "./evidence.js";
import { pathExists, readText, writeTextFile } from "./fs-utils.js";

export async function decisionPack(root, options = {}) {
  const diagnostics = [];
  const inputOptions = withoutOut(options);
  const decisions = options.decisions ?? await capture("decision_pack.decisions", diagnostics, () => decisionQueue(root, inputOptions));
  const evidence = options.evidence ?? await capture("decision_pack.evidence", diagnostics, () => evidenceReadiness(root, inputOptions));
  const audit = options.audit ?? await capture("decision_pack.audit", diagnostics, () => evalAudit(root, { ...inputOptions, decisions, evidence }));
  const claims = options.claims ?? await capture("decision_pack.claims", diagnostics, () => evalClaims(root, { ...inputOptions, decisions, audit, evidence }));
  const packets = (decisions?.items ?? []).map((item) => buildPacket(item, { audit, claims, evidence }));
  const summary = summarizePackets(packets, { audit, claims, evidence });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-decision-pack",
    createdAt: new Date().toISOString(),
    summary,
    packets,
    sources: {
      decisions: decisions?.summary ?? null,
      audit: audit?.summary ?? null,
      claims: claims?.summary ?? null,
      evidence: evidence?.summary ?? null
    },
    diagnostics
  };
  report.markdown = renderDecisionPack(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function decisionWorksheet(root, options = {}) {
  const pack = options.pack ?? await decisionPack(root, { ...withoutPack(options), out: undefined });
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-decision-worksheet",
    createdAt: new Date().toISOString(),
    summary: {
      packets: pack.summary.packets,
      needsDecision: pack.summary.needsDecision,
      approvalRequired: pack.summary.approvalRequired,
      externalEvidenceNeeded: pack.summary.externalEvidenceNeeded,
      evidenceLevel: pack.summary.evidenceLevel,
      auditOverallStatus: pack.summary.auditOverallStatus,
      claimOverallStatus: pack.summary.claimOverallStatus
    },
    decisions: pack.packets.map(decisionWorksheetItem),
    sources: pack.sources,
    diagnostics: pack.diagnostics
  };
  report.markdown = renderDecisionWorksheet(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function decisionWorksheetVerify(root, options = {}) {
  const worksheetPath = path.resolve(root, options.worksheet ?? options.input ?? "docs/agent/decision-worksheet.md");
  const pack = options.pack ?? await decisionPack(root, { ...withoutPack(options), out: undefined });
  const diagnostics = [...pack.diagnostics];
  const expected = pack.packets.map(decisionWorksheetItem);
  const responses = pathExists(worksheetPath)
    ? parseDecisionWorksheetResponses(await readText(worksheetPath))
    : [];
  if (!pathExists(worksheetPath)) {
    diagnostics.push(errorDiagnostic("decision_worksheet.missing", `Decision worksheet is missing: ${path.relative(root, worksheetPath).split(path.sep).join("/")}`));
  }

  const expectedIds = new Set(expected.map((decision) => decision.id));
  const unexpected = responses.filter((response) => !expectedIds.has(response.decisionId));
  const duplicateResponseIds = findDuplicateResponseIds(responses);
  const duplicateResponses = responses.length - new Set(responses.map((response) => response.decisionId)).size;
  for (const response of unexpected) {
    diagnostics.push(warningDiagnostic("decision_worksheet.unexpected_response", `Worksheet contains response for unknown decision: ${response.decisionId}`));
  }
  for (const id of duplicateResponseIds) {
    diagnostics.push(warningDiagnostic("decision_worksheet.duplicate_response", `Worksheet contains duplicate response blocks for decision: ${id}`));
  }
  const verified = expected.map((decision) => verifyDecisionWorksheetResponse(decision, responses, diagnostics));
  const missing = verified.filter((item) => item.status === "missing").length;
  const invalid = verified.filter((item) => item.status === "invalid").length;
  const complete = verified.filter((item) => item.status === "complete").length;
  const approvalGaps = verified.filter((item) => item.approvalGap).length;
  const externalEvidenceGaps = verified.filter((item) => item.externalEvidenceGap).length;
  const followUpCommandGaps = verified.filter((item) => item.followUpCommandGap).length;
  const ready = expected.length > 0 && missing === 0 && invalid === 0 && approvalGaps === 0 && externalEvidenceGaps === 0 && followUpCommandGaps === 0 && unexpected.length === 0 && duplicateResponses === 0;
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-decision-worksheet-verification",
    createdAt: new Date().toISOString(),
    worksheet: path.relative(root, worksheetPath).split(path.sep).join("/"),
    summary: {
      decisions: expected.length,
      responses: responses.length,
      complete,
      missing,
      invalid,
      approvalGaps,
      externalEvidenceGaps,
      followUpCommandGaps,
      unexpectedResponses: unexpected.length,
      duplicateResponses,
      ready,
      diagnostics: diagnostics.length,
      errors: diagnostics.filter((item) => item.severity === "error").length,
      warnings: diagnostics.filter((item) => item.severity === "warning").length
    },
    decisions: verified,
    unexpectedResponses: unexpected.map((response) => response.decisionId),
    duplicateResponses: duplicateResponseIds,
    diagnostics
  };
  report.markdown = renderDecisionWorksheetVerification(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function decisionImpact(root, options = {}) {
  const pack = options.pack ?? await decisionPack(root, { ...withoutPack(options), out: undefined });
  const impacts = pack.packets.map(decisionImpactItem);
  const impactedGates = [...new Set(impacts.flatMap((item) => item.impactedGates))].sort();
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-decision-impact",
    createdAt: new Date().toISOString(),
    summary: {
      decisions: impacts.length,
      options: impacts.reduce((count, item) => count + item.optionImpacts.length, 0),
      impactedGates,
      approvalRequired: impacts.filter((item) => item.requiresApproval).length,
      externalEvidenceNeeded: impacts.filter((item) => item.requiresExternalEvidence).length,
      evidenceLevel: pack.summary.evidenceLevel,
      auditOverallStatus: pack.summary.auditOverallStatus,
      claimOverallStatus: pack.summary.claimOverallStatus
    },
    impacts,
    sources: pack.sources,
    diagnostics: pack.diagnostics
  };
  report.markdown = renderDecisionImpact(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function decisionPlan(root, options = {}) {
  const pack = options.pack ?? await decisionPack(root, { ...withoutPack(options), out: undefined });
  const plans = pack.packets.map(decisionPlanItem);
  const summary = summarizeDecisionPlans(plans, pack.summary);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-decision-plan",
    createdAt: new Date().toISOString(),
    summary,
    plans,
    sources: pack.sources,
    diagnostics: pack.diagnostics
  };
  report.markdown = renderDecisionPlan(report);
  if (options.out) {
    report.artifact = path.resolve(root, options.out);
    await writeTextFile(report.artifact, report.markdown);
  }
  return report;
}

export async function decisionRefresh(root, options = {}) {
  const outputDir = path.resolve(root, options.outDir ?? options["out-dir"] ?? "docs/agent");
  const outputs = {
    decisionPack: path.join(outputDir, "decision-pack.md"),
    decisionWorksheet: path.join(outputDir, "decision-worksheet.md"),
    decisionWorksheetVerification: path.join(outputDir, "decision-worksheet-verification.md"),
    decisionImpact: path.join(outputDir, "decision-impact.md"),
    decisionPlan: path.join(outputDir, "decision-plan.md")
  };
  const inputOptions = withoutOutDir(withoutOut(options));
  const overwriteWorksheet = Boolean(options.overwriteWorksheet ?? options["overwrite-worksheet"] ?? options.force);
  const existingWorksheetText = pathExists(outputs.decisionWorksheet) ? await readText(outputs.decisionWorksheet) : "";
  const preserveWorksheet = Boolean(!overwriteWorksheet && existingWorksheetText && worksheetHasFilledResponses(existingWorksheetText));
  const pack = await decisionPack(root, { ...inputOptions, out: outputs.decisionPack });
  const worksheet = await decisionWorksheet(root, { ...inputOptions, pack, out: preserveWorksheet ? undefined : outputs.decisionWorksheet });
  if (preserveWorksheet) {
    worksheet.markdown = mergeDecisionWorksheetResponses(worksheet.markdown, existingWorksheetText);
    worksheet.artifact = outputs.decisionWorksheet;
    await writeTextFile(outputs.decisionWorksheet, worksheet.markdown);
  }
  const verification = await decisionWorksheetVerify(root, {
    ...inputOptions,
    pack,
    worksheet: outputs.decisionWorksheet,
    out: outputs.decisionWorksheetVerification
  });
  const impact = await decisionImpact(root, { ...inputOptions, pack, out: outputs.decisionImpact });
  const plan = await decisionPlan(root, { ...inputOptions, pack, out: outputs.decisionPlan });
  const artifacts = Object.fromEntries(
    Object.entries(outputs).map(([key, value]) => [key, path.relative(root, value).split(path.sep).join("/")])
  );
  const diagnostics = [
    ...pack.diagnostics.map((item) => ({ ...item, source: "decision-pack" })),
    ...worksheet.diagnostics.map((item) => ({ ...item, source: "decision-worksheet" })),
    ...verification.diagnostics.map((item) => ({ ...item, source: "decision-worksheet-verification" })),
    ...impact.diagnostics.map((item) => ({ ...item, source: "decision-impact" })),
    ...plan.diagnostics.map((item) => ({ ...item, source: "decision-plan" }))
  ];
  if (preserveWorksheet) {
    diagnostics.push(warningDiagnostic("decision_refresh.worksheet_responses_preserved", `Refreshed decision worksheet while preserving filled response blocks at ${artifacts.decisionWorksheet}; pass --overwrite-worksheet or --force to regenerate blank responses.`));
  }
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-decision-refresh",
    createdAt: new Date().toISOString(),
    summary: {
      artifacts: Object.keys(artifacts).length,
      decisions: pack.summary.packets,
      needsDecision: pack.summary.needsDecision,
      approvalRequired: pack.summary.approvalRequired,
      externalEvidenceNeeded: pack.summary.externalEvidenceNeeded,
      worksheetReady: verification.summary.ready,
      worksheetPreserved: preserveWorksheet,
      worksheetOverwritten: !preserveWorksheet,
      evidenceLevel: pack.summary.evidenceLevel,
      auditOverallStatus: pack.summary.auditOverallStatus,
      claimOverallStatus: pack.summary.claimOverallStatus,
      diagnostics: diagnostics.length
    },
    artifacts,
    sources: {
      decisionPack: pack.summary,
      decisionWorksheet: worksheet.summary,
      decisionWorksheetVerification: verification.summary,
      decisionImpact: impact.summary,
      decisionPlan: plan.summary
    },
    diagnostics
  };
  report.markdown = renderDecisionRefresh(report);
  return report;
}

function mergeDecisionWorksheetResponses(freshMarkdown, existingMarkdown) {
  const preserved = extractDecisionWorksheetResponseBlocks(existingMarkdown);
  if (!preserved.size) return freshMarkdown;
  return freshMarkdown.replace(/#### Response\r?\n\r?\n```yaml\r?\n([\s\S]*?)```/g, (block, body) => {
    const id = responseDecisionId(body);
    const replacement = id ? preserved.get(id) : null;
    return replacement ? `#### Response\n\n${replacement}` : block;
  });
}

function extractDecisionWorksheetResponseBlocks(text) {
  const blocks = new Map();
  const regex = /#### Response\r?\n\r?\n(```yaml\r?\n([\s\S]*?)```)/g;
  let match;
  while ((match = regex.exec(text))) {
    const id = responseDecisionId(match[2]);
    if (id && !blocks.has(id)) blocks.set(id, match[1]);
  }
  return blocks;
}

function responseDecisionId(body) {
  return body.match(/^decision_id:[ \t]*(.+)$/m)?.[1]?.trim() ?? null;
}

function withoutOut(options) {
  const { out, ...rest } = options;
  return rest;
}

function withoutOutDir(options) {
  const rest = { ...options };
  delete rest.outDir;
  delete rest["out-dir"];
  return rest;
}

function withoutPack(options) {
  const { pack, ...rest } = options;
  return rest;
}

function buildPacket(item, context) {
  const profile = profileForDecision(item.id);
  const recommendedDefault = profile.recommendedDefault;
  const relatedClaims = relatedClaimObjects(context.claims, profile.relatedClaims);
  const relatedRequirements = relatedRequirementObjects(context.audit, profile.relatedRequirements);
  const blockedClaims = relatedClaims.filter((claim) => claim.status === "blocked").map((claim) => claim.id);

  return {
    id: item.id,
    title: item.title,
    category: item.category,
    status: item.status,
    recommendedDefault,
    recommendedOption: (item.options ?? []).find((option) => option.id === recommendedDefault) ?? null,
    requiresHumanDecision: Boolean(item.requiresHumanDecision),
    requiresApproval: Boolean(item.requiresApproval),
    requiresExternalEvidence: Boolean(item.requiresExternalEvidence),
    whyNow: item.whyNow,
    safeDefault: item.safeDefault,
    options: item.options ?? [],
    currentEvidence: item.evidence ?? [],
    relatedClaims,
    relatedRequirements,
    blockedClaims,
    evidenceCommands: profile.evidenceCommands,
    acceptanceEvidence: profile.acceptanceEvidence,
    forbiddenActions: profile.forbiddenActions
  };
}

function decisionImpactItem(packet) {
  return {
    id: packet.id,
    title: packet.title,
    status: packet.status,
    recommendedDefault: packet.recommendedDefault,
    requiresApproval: packet.requiresApproval,
    requiresExternalEvidence: packet.requiresExternalEvidence,
    impactedGates: impactedGatesForDecision(packet.id),
    blockedClaims: packet.blockedClaims,
    relatedRequirements: packet.relatedRequirements.map((requirement) => ({ id: requirement.id, status: requirement.status })),
    optionImpacts: packet.options.map((option) => ({
      optionId: option.id,
      label: option.label,
      recommended: option.id === packet.recommendedDefault,
      impact: optionImpact(packet.id, option.id),
      stillBlocked: stillBlockedAfterOption(packet.id, option.id)
    }))
  };
}

function decisionPlanItem(packet) {
  const optionPlans = packet.options.map((option) => optionPlanItem(packet, option));
  const recommendedPlan = optionPlans.find((option) => option.recommended) ?? safeDefaultPlanItem(packet);
  return {
    id: packet.id,
    title: packet.title,
    status: packet.status,
    questionToDiscuss: discussionQuestion(packet),
    recommendedDefault: packet.recommendedDefault,
    requiresApproval: packet.requiresApproval,
    requiresExternalEvidence: packet.requiresExternalEvidence,
    impactedGates: impactedGatesForDecision(packet.id),
    blockedClaims: packet.blockedClaims,
    relatedRequirements: packet.relatedRequirements.map((requirement) => ({ id: requirement.id, status: requirement.status })),
    currentEvidence: packet.currentEvidence,
    recommendedPlan,
    optionPlans
  };
}

function optionPlanItem(packet, option) {
  return {
    optionId: option.id,
    label: option.label,
    recommended: option.id === packet.recommendedDefault,
    consequence: option.consequence,
    prerequisites: optionPrerequisites(packet.id, option.id),
    evidenceToCollect: optionEvidenceToCollect(packet.id, option.id),
    commandsAfterDecision: optionCommands(packet, option.id),
    acceptanceEvidence: optionAcceptanceEvidence(packet, option.id),
    forbiddenActions: packet.forbiddenActions,
    stillBlocked: stillBlockedAfterOption(packet.id, option.id)
  };
}

function summarizeDecisionPlans(plans, packSummary) {
  const recommended = plans.map((plan) => plan.recommendedPlan).filter(Boolean);
  const impactedGates = [...new Set(plans.flatMap((plan) => plan.impactedGates))].sort();
  const uniqueCommands = [...new Set(recommended.flatMap((option) => option.commandsAfterDecision))];
  return {
    decisions: plans.length,
    options: plans.reduce((count, plan) => count + plan.optionPlans.length, 0),
    recommendedOptions: recommended.length,
    approvalRequired: packSummary.approvalRequired,
    externalEvidenceNeeded: packSummary.externalEvidenceNeeded,
    blockedClaims: packSummary.blockedClaims,
    impactedGates,
    recommendedFollowUpCommands: uniqueCommands.length,
    protectedActions: new Set(plans.flatMap((plan) => plan.optionPlans.flatMap((option) => option.forbiddenActions))).size,
    evidenceLevel: packSummary.evidenceLevel,
    auditOverallStatus: packSummary.auditOverallStatus,
    claimOverallStatus: packSummary.claimOverallStatus
  };
}

function safeDefaultPlanItem(packet) {
  return {
    optionId: packet.recommendedDefault,
    label: "Safe default posture",
    recommended: true,
    safeDefaultOnly: true,
    consequence: packet.safeDefault,
    prerequisites: ["Keep the decision open until the user records an explicit option choice."],
    evidenceToCollect: ["Decision worksheet response documenting the deferral or the eventual chosen option."],
    commandsAfterDecision: optionCommands(packet, packet.recommendedDefault),
    acceptanceEvidence: ["The decision remains visible as open, and no protected policy or evidence claim changes automatically."],
    forbiddenActions: packet.forbiddenActions,
    stillBlocked: stillBlockedAfterOption(packet.id, packet.recommendedDefault)
  };
}

function optionImpact(decisionId, optionId) {
  const impacts = {
    "residual-risk:ci-drift:command_drift": {
      defer_policy_apply: "Records an explicit no-policy-yet posture while keeping the residual risk visible and strict/CI gates blocked.",
      fix_fixture_or_ci: "Removes the residual command_drift risk at the fixture/source level if the CI command is corrected and reports are regenerated.",
      reclassify_non_agent_blocking: "Keeps the taxonomy visible while making a policy distinction that the drift is not an Agent-readiness blocker.",
      accept_known_risk: "Can clear strict local warning behavior after an explicit accepted-risk entry is added with a reason."
    },
    "live-agent-evidence": {
      run_one_agent_pair: "Produces the first evidence-ready real Agent baseline/treatment pair if both sides are run and recorded with raw notes or evidence artifacts.",
      authorize_same_session_subagent_pair: "Allows the controller to run the prepared baseline/treatment pair through same-session Agent workers when the host supports subagents and the user explicitly authorizes that delegation.",
      defer_live_agent: "Keeps current evidence local-calibrated and preserves all external Agent claims as blocked."
    },
    "external-benchmark-runner": {
      terminal_bench_first: "Chooses the nearest official-runner direction for the existing terminal-style export, enabling adapter work and official-comparable result recording.",
      swe_bench_later: "Defers Docker-heavy issue-fix calibration while preserving the local repo-readiness benchmark as the MVP signal.",
      keep_custom_runner: "Keeps benchmark work low-cost and reproducible, but leaves official-comparable benchmark claims blocked."
    },
    "ci-workflow-integration": {
      approve_workflow: "Allows a GitHub Actions workflow proposal after explicit approval and after strict-check policy is resolved.",
      keep_local_only: "Keeps CI gate execution local and avoids writing .github/workflows/** while evidence is still being calibrated."
    }
  };
  return impacts[decisionId]?.[optionId] ?? "Records a human choice for this decision; rerun decision, audit, gate, and claim reports afterward.";
}

function stillBlockedAfterOption(decisionId, optionId) {
  const blockers = {
    "residual-risk:ci-drift:command_drift": {
      defer_policy_apply: ["remote-ci-ready", "decisions-resolved until a final policy is chosen or deferral is explicitly accepted as policy", "external-calibration-ready", "official-benchmark-ready"],
      fix_fixture_or_ci: ["external-calibration-ready", "live-agent-pair-ready", "official-benchmark-ready", "ci-workflow-integration approval if CI is desired"],
      reclassify_non_agent_blocking: ["remote-ci-ready until policy is encoded", "external-calibration-ready", "official-benchmark-ready"],
      accept_known_risk: ["ci-workflow-integration approval", "external-calibration-ready", "official-benchmark-ready"]
    },
    "live-agent-evidence": {
      run_one_agent_pair: ["official-benchmark-ready", "remote-ci-ready", "lab-completion-ready until remaining decisions close"],
      authorize_same_session_subagent_pair: ["official-benchmark-ready", "remote-ci-ready", "lab-completion-ready until subagent outputs are recorded and remaining decisions close"],
      defer_live_agent: ["live-agent-pair-ready", "external-calibration-ready", "external_agent_gain claim"]
    },
    "external-benchmark-runner": {
      terminal_bench_first: ["official-benchmark-ready until adapter/result exists", "external-calibration-ready until live Agent pair also exists", "remote-ci-ready"],
      swe_bench_later: ["official-benchmark-ready", "official_benchmark_comparable claim"],
      keep_custom_runner: ["official-benchmark-ready", "official_benchmark_comparable claim", "external-calibration-ready"]
    },
    "ci-workflow-integration": {
      approve_workflow: ["remote-ci-ready until workflow file is approved, created, and strict checks pass", "external-calibration-ready", "official-benchmark-ready"],
      keep_local_only: ["remote-ci-ready", "ci_release_ready claim"]
    }
  };
  return blockers[decisionId]?.[optionId] ?? ["lab-completion-ready until the decision is recorded and verification reports are regenerated"];
}

function optionPrerequisites(decisionId, optionId) {
  const prerequisites = {
    "residual-risk:ci-drift:command_drift": {
      defer_policy_apply: ["Confirm the current turn is only recording deferral, not accepting the risk."],
      fix_fixture_or_ci: ["Inspect the ci-drift fixture and decide the intended CI command before editing it."],
      reclassify_non_agent_blocking: ["Record the policy distinction in project evidence before changing strict gate behavior."],
      accept_known_risk: ["Get an explicit reasoned acceptance from the user before adding accepted-risk policy."]
    },
    "live-agent-evidence": {
      run_one_agent_pair: ["Use the prepared live Agent transfer bundle and keep baseline/treatment runs comparable."],
      authorize_same_session_subagent_pair: ["Get explicit current-thread authorization before spawning same-session side workers."],
      defer_live_agent: ["Keep external Agent claims blocked and document the deferral."]
    },
    "external-benchmark-runner": {
      terminal_bench_first: ["Choose Terminal-Bench-compatible as the first official runner target before adapter or official-run work."],
      swe_bench_later: ["Record the deferral so the local terminal-style pack remains the MVP evidence path."],
      keep_custom_runner: ["Keep official benchmark comparability claims blocked by design."]
    },
    "ci-workflow-integration": {
      approve_workflow: ["Get explicit approval to edit .github/workflows/** and keep release-gate evidence separate from local-only checks."],
      keep_local_only: ["Record local-only CI posture and keep remote workflow claims blocked."]
    }
  };
  return prerequisites[decisionId]?.[optionId] ?? ["Record the human choice before changing policy, evidence, or claims."];
}

function optionEvidenceToCollect(decisionId, optionId) {
  const evidence = {
    "residual-risk:ci-drift:command_drift": {
      defer_policy_apply: ["Decision worksheet response documenting deferral", "Regenerated risk and decision reports"],
      fix_fixture_or_ci: ["Updated fixture or CI command evidence", "Regenerated risk report", "Strict check result"],
      reclassify_non_agent_blocking: ["Policy note explaining why the taxonomy is non-blocking", "Regenerated risk and claim reports"],
      accept_known_risk: ["Explicit accepted-risk reason", "Updated qualityGates.acceptedRisks entry", "Strict check result"]
    },
    "live-agent-evidence": {
      run_one_agent_pair: ["Filled treatment raw-note file", "Filled baseline raw-note file", "Both normalized records with provenance agent-run"],
      authorize_same_session_subagent_pair: ["Explicit current-thread authorization", "Treatment worker output", "Baseline worker output", "Recorded raw notes or evidence artifacts"],
      defer_live_agent: ["Decision worksheet response documenting deferral"]
    },
    "external-benchmark-runner": {
      terminal_bench_first: ["Chosen official runner target", "Adapter or official harness command", "Official result URL or artifact before recording comparability"],
      swe_bench_later: ["Decision worksheet response documenting SWE-bench deferral"],
      keep_custom_runner: ["Decision worksheet response documenting local-custom-only benchmark posture"]
    },
    "ci-workflow-integration": {
      approve_workflow: ["Explicit approval", "Workflow diff", "Strict check result"],
      keep_local_only: ["Decision worksheet response documenting local-only CI gate"]
    }
  };
  return evidence[decisionId]?.[optionId] ?? ["Decision response and regenerated source reports"];
}

function optionCommands(packet, optionId) {
  const common = [
    "node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md",
    "node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md",
    "node bin/agent-ready.js eval decision-refresh",
    "node bin/agent-ready.js eval audit --out docs/agent/completion-audit.md",
    "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md",
    "node bin/agent-ready.js eval gates --out docs/agent/gate-report.md",
    "node bin/agent-ready.js check"
  ];
  const specific = {
    "residual-risk:ci-drift:command_drift": {
      defer_policy_apply: [
        "node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md",
        "node bin/agent-ready.js check --ci"
      ],
      fix_fixture_or_ci: [
        "node bin/agent-ready.js eval run --run-id latest-materialized",
        "node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md",
        "node bin/agent-ready.js check --ci"
      ],
      reclassify_non_agent_blocking: [
        "node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md",
        "node bin/agent-ready.js check --ci"
      ],
      accept_known_risk: [
        "node bin/agent-ready.js lint",
        "node bin/agent-ready.js check --ci"
      ]
    },
    "live-agent-evidence": {
      run_one_agent_pair: [
        "node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md",
        "node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md",
        "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
        "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md",
        "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md --require-ready"
      ],
      authorize_same_session_subagent_pair: [
        "node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md",
        "node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md",
        "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
        "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md",
        "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md --require-ready"
      ],
      defer_live_agent: [
        "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
      ]
    },
    "external-benchmark-runner": {
      terminal_bench_first: [
        "node bin/agent-ready.js eval benchmark fit --out docs/agent/benchmark-fit.md",
        "node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md",
        "node bin/agent-ready.js eval benchmark results report --out docs/agent/benchmark-results.md",
        "node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md"
      ],
      swe_bench_later: [
        "node bin/agent-ready.js eval benchmark fit --out docs/agent/benchmark-fit.md",
        "node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md"
      ],
      keep_custom_runner: [
        "node bin/agent-ready.js eval benchmark report --input .agent/evals/external/terminal-style --out docs/agent/benchmark-export.md",
        "node bin/agent-ready.js eval benchmark local-report --out docs/agent/benchmark-local-run.md",
        "node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md"
      ]
    },
    "ci-workflow-integration": {
      approve_workflow: [
        "npm.cmd run check:ci"
      ],
      keep_local_only: [
        "npm.cmd run check:ci",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
      ]
    }
  };
  const commands = specific[packet.id]?.[optionId] ?? packet.evidenceCommands;
  return [...new Set([...commands, ...common])];
}

function optionAcceptanceEvidence(packet, optionId) {
  if (packet.id === "residual-risk:ci-drift:command_drift" && optionId === "defer_policy_apply") {
    return ["Decision worksheet records deferral; residual risk and strict/CI warnings remain visible."];
  }
  if (packet.id === "live-agent-evidence" && optionId === "defer_live_agent") {
    return ["Decision worksheet records deferral and claim boundaries remain blocked for external Agent gain."];
  }
  if (packet.id === "external-benchmark-runner" && optionId !== "terminal_bench_first") {
    return ["Decision worksheet records the benchmark direction and claim boundaries remain blocked for official comparability."];
  }
  if (packet.id === "ci-workflow-integration" && optionId === "keep_local_only") {
    return ["Decision worksheet records local-only CI posture and no .github/workflows/** files are changed."];
  }
  return packet.acceptanceEvidence;
}

function optionResolutionNote(decisionId, optionId) {
  const notes = {
    "residual-risk:ci-drift:command_drift": {
      defer_policy_apply: "Records an explicit deferral; strict/CI and completion gates remain blocked by design.",
      fix_fixture_or_ci: "Resolve by changing the underlying fixture or CI command drift and regenerating risk/check reports.",
      reclassify_non_agent_blocking: "Resolve by recording the policy distinction and keeping the taxonomy visible in reports.",
      accept_known_risk: "Resolve only after an explicit accepted-risk entry is added with a reason; do not apply this automatically."
    },
    "live-agent-evidence": {
      run_one_agent_pair: "Requires evidence_to_collect because this choice commits to collecting a real baseline/treatment Agent A/B pair before external-gain claims can change.",
      authorize_same_session_subagent_pair: "Requires evidence_to_collect and explicit current-thread authorization before same-session side workers are spawned.",
      defer_live_agent: "Does not require evidence_to_collect in the decision worksheet; external-evidence and external-gain gates remain blocked by design."
    },
    "external-benchmark-runner": {
      terminal_bench_first: "Records the first official-runner direction, but official benchmark claims remain blocked until an official-comparable result exists.",
      swe_bench_later: "Records an explicit deferral of SWE-bench calibration; official benchmark claims remain blocked.",
      keep_custom_runner: "Keeps the local runner as the only benchmark evidence; official benchmark claims remain blocked."
    },
    "ci-workflow-integration": {
      approve_workflow: "Requires explicit_approval to be approved before .github/workflows/** may be edited.",
      keep_local_only: "Use an explicit no-approval value such as not_approved or not_required; remote CI coverage claims remain blocked while the workflow stays local-only."
    }
  };
  return notes[decisionId]?.[optionId] ?? "Record the choice, then run the listed follow-up verification commands.";
}

function decisionWorksheetItem(packet) {
  return {
    id: packet.id,
    title: packet.title,
    questionToDiscuss: discussionQuestion(packet),
    status: packet.status,
    category: packet.category,
    recommendedDefault: packet.recommendedDefault,
    recommendedOption: packet.recommendedOption,
    requiresApproval: packet.requiresApproval,
    requiresExternalEvidence: packet.requiresExternalEvidence,
    options: packet.options,
    currentEvidence: packet.currentEvidence,
    resolutionNotes: packet.options.map((option) => ({
      optionId: option.id,
      note: optionResolutionNote(packet.id, option.id)
    })),
    evidenceCommands: packet.evidenceCommands,
    acceptanceEvidence: packet.acceptanceEvidence,
    forbiddenActions: packet.forbiddenActions,
    relatedClaims: packet.relatedClaims.map((claim) => ({ id: claim.id, status: claim.status })),
    relatedRequirements: packet.relatedRequirements.map((requirement) => ({ id: requirement.id, status: requirement.status })),
    responseFields: [
      "chosen_option",
      "decision",
      "reason",
      "owner",
      "evidence_to_collect",
      "commands_to_run_after",
      "explicit_approval"
    ]
  };
}

function parseDecisionWorksheetResponses(text) {
  const blocks = [];
  const regex = /```yaml\r?\n([\s\S]*?)```/g;
  let match;
  while ((match = regex.exec(text))) {
    const fields = {};
    const lists = {};
    let listKey = "";
    for (const line of match[1].split(/\r?\n/)) {
      const listItem = line.match(/^\s+-\s+(.+)$/);
      if (listItem && listKey) {
        lists[listKey].push(listItem[1].trim());
        continue;
      }
      const field = line.match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
      if (!field) continue;
      const key = field[1];
      fields[key] = field[2].trim();
      if (key === "commands_to_run_after") {
        lists[key] = [];
        listKey = key;
      } else {
        listKey = "";
      }
    }
    if (fields.decision_id) blocks.push({ decisionId: fields.decision_id, fields, lists });
  }
  return blocks;
}

function worksheetHasFilledResponses(text) {
  return parseDecisionWorksheetResponses(text).some((response) =>
    ["chosen_option", "decision", "reason", "owner", "evidence_to_collect"].some((field) => Boolean(response.fields[field]))
  );
}

function findDuplicateResponseIds(responses) {
  const counts = new Map();
  for (const response of responses) {
    counts.set(response.decisionId, (counts.get(response.decisionId) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id);
}

function verifyDecisionWorksheetResponse(decision, responses, diagnostics) {
  const response = responses.find((item) => item.decisionId === decision.id);
  const validOptions = (decision.options ?? []).map((option) => option.id);
  const missingFields = [];
  const invalidFields = [];
  let approvalGap = false;
  let externalEvidenceGap = false;
  let followUpCommandGap = false;
  let approvalRequired = Boolean(decision.requiresApproval);
  let externalEvidenceRequired = Boolean(decision.requiresExternalEvidence);
  if (!response) {
    diagnostics.push(errorDiagnostic("decision_worksheet.response_missing", `Missing response block for decision: ${decision.id}`));
    return {
      id: decision.id,
      status: "missing",
      chosenOption: "",
      validOptions,
      requiresApproval: decision.requiresApproval,
      approvalRequired,
      requiresExternalEvidence: decision.requiresExternalEvidence,
      missingFields: ["response"],
      invalidFields,
      externalEvidenceRequired,
      approvalGap,
      externalEvidenceGap,
      followUpCommandGap,
      commandsToRunAfter: [],
      missingFollowUpCommands: []
    };
  }

  const fields = response.fields;
  const commandsToRunAfter = response.lists?.commands_to_run_after ?? [];
  const expectedFollowUpCommands = expectedFollowUpCommandsForChoice(decision, fields.chosen_option);
  const missingFollowUpCommands = expectedFollowUpCommands.filter((command) => !commandsToRunAfter.includes(command));
  approvalRequired = approvalRequiredForChoice(decision, fields.chosen_option);
  externalEvidenceRequired = externalEvidenceRequiredForChoice(decision, fields.chosen_option);
  for (const field of ["chosen_option", "decision", "reason", "owner"]) {
    if (!fields[field]) missingFields.push(field);
  }
  if (fields.chosen_option && !validOptions.includes(fields.chosen_option)) {
    invalidFields.push("chosen_option");
    diagnostics.push(errorDiagnostic("decision_worksheet.invalid_option", `Invalid chosen_option for ${decision.id}: ${fields.chosen_option}`));
  }
  if (!fields.chosen_option) {
    diagnostics.push(warningDiagnostic("decision_worksheet.choice_missing", `Decision has no chosen_option: ${decision.id}`));
  }
  for (const field of missingFields.filter((item) => item !== "chosen_option")) {
    diagnostics.push(warningDiagnostic("decision_worksheet.field_missing", `Decision ${decision.id} is missing ${field}.`));
  }
  if (approvalRequired) {
    approvalGap = approvalStatusIsOpen(fields.explicit_approval, fields.chosen_option);
    if (approvalGap) {
      diagnostics.push(warningDiagnostic("decision_worksheet.approval_missing", `Decision ${decision.id} requires explicit approval or an explicit no-approval choice.`));
    }
  }
  if (externalEvidenceRequired) {
    externalEvidenceGap = !fields.evidence_to_collect;
    if (externalEvidenceGap) {
      diagnostics.push(warningDiagnostic("decision_worksheet.external_evidence_missing", `Decision ${decision.id} requires evidence_to_collect before it can be treated as resolved.`));
    }
  }
  if (fields.chosen_option && !invalidFields.length) {
    followUpCommandGap = missingFollowUpCommands.length > 0;
    if (followUpCommandGap) {
      diagnostics.push(warningDiagnostic("decision_worksheet.followup_command_missing", `Decision ${decision.id} is missing required commands_to_run_after entries: ${missingFollowUpCommands.join("; ")}`));
    }
  }

  const status = invalidFields.length ? "invalid" : missingFields.length || approvalGap || externalEvidenceGap || followUpCommandGap ? "incomplete" : "complete";
  return {
    id: decision.id,
    status,
    chosenOption: fields.chosen_option ?? "",
    validOptions,
    requiresApproval: decision.requiresApproval,
    approvalRequired,
    requiresExternalEvidence: decision.requiresExternalEvidence,
    externalEvidenceRequired,
    commandsToRunAfter,
    missingFollowUpCommands,
    missingFields,
    invalidFields,
    approvalGap,
    externalEvidenceGap,
    followUpCommandGap,
    explicitApproval: fields.explicit_approval ?? "",
    evidenceToCollect: fields.evidence_to_collect ?? ""
  };
}

function expectedFollowUpCommandsForChoice(decision, chosenOption) {
  if (!chosenOption) return [];
  const byId = new Map((decision.evidenceCommands ?? []).map((command) => [command, command]));
  const pick = (commands) => commands.filter((command) => byId.has(command));
  if (decision.id === "live-agent-evidence") {
    if (chosenOption === "defer_live_agent") {
      return pick([
        "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
      ]);
    }
    return pick([
      "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
      "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md",
      "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md",
      "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
      "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
    ]);
  }
  if (decision.id === "external-benchmark-runner") {
    return pick([
      "node bin/agent-ready.js eval benchmark fit --out docs/agent/benchmark-fit.md",
      "node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md",
      "node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md",
      "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
    ]);
  }
  if (decision.id === "ci-workflow-integration") {
    return pick([
      "npm.cmd run check:ci",
      "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
    ]);
  }
  if (decision.id.startsWith("residual-risk:")) {
    return pick([
      "node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md",
      "node bin/agent-ready.js check --ci"
    ]);
  }
  return decision.evidenceCommands ?? [];
}

function externalEvidenceRequiredForChoice(decision, chosenOption) {
  const validOptions = (decision.options ?? []).map((option) => option.id);
  if (!chosenOption || !validOptions.includes(chosenOption)) return Boolean(decision.requiresExternalEvidence);
  if (decision.id === "live-agent-evidence") {
    return chosenOption === "run_one_agent_pair" || chosenOption === "authorize_same_session_subagent_pair";
  }
  return Boolean(decision.requiresExternalEvidence);
}

function approvalRequiredForChoice(decision, chosenOption) {
  const validOptions = (decision.options ?? []).map((option) => option.id);
  if (!chosenOption || !validOptions.includes(chosenOption)) return Boolean(decision.requiresApproval);
  if (decision.id === "ci-workflow-integration") {
    return chosenOption === "approve_workflow";
  }
  return Boolean(decision.requiresApproval);
}

function approvalStatusIsOpen(value, chosenOption) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized || normalized === "required") return true;
  if (chosenOption === "approve_workflow") {
    return !["approved", "yes", "true", "explicitly_approved"].includes(normalized);
  }
  return false;
}

function profileForDecision(id) {
  const profiles = {
    "residual-risk:ci-drift:command_drift": {
      recommendedDefault: "defer_policy_apply",
      relatedClaims: ["claim.ci_release_ready", "claim.project_complete", "claim.local_fixture_gain"],
      relatedRequirements: ["risk.ci_drift_policy", "ci.workflow_integration"],
      evidenceCommands: [
        "node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md",
        "node bin/agent-ready.js check --ci"
      ],
      acceptanceEvidence: [
        "The user chooses defer_policy_apply, fix_fixture_or_ci, reclassify_non_agent_blocking, or accept_known_risk.",
        "Strict check behavior after the decision is recorded: either passes, or fails only for an intentionally unresolved reason.",
        "docs/agent/risk-decision.md is regenerated after the chosen policy or fixture change."
      ],
      forbiddenActions: [
        "Do not add qualityGates.acceptedRisks without an explicit user decision.",
        "Do not hide residual command_drift taxonomy from eval reports.",
        "Do not mark check:ci release-ready while this decision remains open."
      ]
    },
    "live-agent-evidence": {
      recommendedDefault: "run_one_agent_pair",
      relatedClaims: ["claim.external_agent_gain", "claim.project_complete"],
      relatedRequirements: ["external.live_agent_evidence", "eval.mixed_mode"],
      evidenceCommands: [
        "node bin/agent-ready.js eval live report",
        "node bin/agent-ready.js eval live plan --out docs/agent/live-agent-plan.md",
        "node bin/agent-ready.js eval live handoff --out docs/agent/live-agent-handoff.md",
        "node bin/agent-ready.js eval live pair-handoff --out docs/agent/live-agent-pair-handoff.md",
        "node bin/agent-ready.js eval live packet --out docs/agent/live-agent-pair-packet.json",
        "node bin/agent-ready.js eval live worksheet --out docs/agent/live-agent-pair-worksheet.md",
        "node bin/agent-ready.js eval live notes-init --out docs/agent/live-agent-notes-init.md",
        "node bin/agent-ready.js eval live bundle",
        "node bin/agent-ready.js eval live worker-briefs",
        "node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md",
        "node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md",
        "node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md",
        "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md",
        "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md",
        "node bin/agent-ready.js eval live record --task <task-id> --agent <agent> --provenance agent-run --success <true|false> --notes <text>|--evidence <path>",
        "node bin/agent-ready.js eval traces report --out docs/agent/trace-calibration.md",
        "node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
      ],
      acceptanceEvidence: [
        "At least one baseline/treatment live pair is recorded with provenance agent-run and raw notes or existing evidence artifacts.",
        "Filled raw-note templates pass eval live intake, then either eval live record-notes or explicit eval live record creates both normalized records.",
        "Evidence readiness reports live external A/B pairs greater than 0.",
        "Claim boundary for claim.external_agent_gain is no longer blocked, or its remaining limit is explicitly documented."
      ],
      forbiddenActions: [
        "Do not label manual-simulation, deterministic-simulation, or read-only-agent-review as agent-run.",
        "Do not count thin agent-run records without --notes or --evidence as external evidence.",
        "Do not spawn same-session subagents for this decision without explicit user authorization in the current thread.",
        "Do not claim real external Agent validation from local deterministic or manual evidence.",
        "Do not compare Agents against each other before the baseline/treatment A/B evidence is recorded."
      ]
    },
    "external-benchmark-runner": {
      recommendedDefault: "terminal_bench_first",
      relatedClaims: ["claim.official_benchmark_comparable", "claim.project_complete"],
      relatedRequirements: ["external.official_benchmark", "benchmark.terminal_style_export"],
      evidenceCommands: [
        "node bin/agent-ready.js eval benchmark report --input .agent/evals/external/terminal-style --out docs/agent/benchmark-export.md",
        "node bin/agent-ready.js eval benchmark run --input .agent/evals/external/terminal-style --record",
        "node bin/agent-ready.js eval benchmark fit --out docs/agent/benchmark-fit.md",
        "node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md",
        "node bin/agent-ready.js eval benchmark results report --out docs/agent/benchmark-results.md",
        "node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
      ],
      acceptanceEvidence: [
        "The first official runner target is chosen before implementation.",
        "Local terminal-style export remains clearly labeled as Terminal-Bench-inspired, not official.",
        "Any official benchmark result is recorded separately from local export readiness."
      ],
      forbiddenActions: [
        "Do not call the local terminal-style export an official Terminal-Bench result.",
        "Do not make SWE-bench or another heavy benchmark the MVP gate without a separate decision.",
        "Do not change benchmark claims before an official runner result exists."
      ]
    },
    "ci-workflow-integration": {
      recommendedDefault: "keep_local_only",
      relatedClaims: ["claim.ci_release_ready", "claim.project_complete"],
      relatedRequirements: ["ci.workflow_integration", "risk.ci_drift_policy"],
      evidenceCommands: [
        "npm.cmd run check:ci",
        "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
      ],
      acceptanceEvidence: [
        "The user explicitly approves a workflow edit, or explicitly chooses to keep check:ci local-only.",
        "Residual treatment risk is absent or explicitly handled before treating CI as a release gate.",
        "No .github/workflows/** file is changed without approval."
      ],
      forbiddenActions: [
        "Do not edit .github/workflows/** without explicit user approval.",
        "Do not wire check:ci into CI while residual treatment risk is unresolved unless the failure is intentionally accepted.",
        "Do not treat local-only check:ci as remote CI coverage."
      ]
    }
  };
  return profiles[id] ?? {
    recommendedDefault: "review_manually",
    relatedClaims: ["claim.project_complete"],
    relatedRequirements: [],
    evidenceCommands: [
      "node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md",
      "node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md"
    ],
    acceptanceEvidence: [
      "The decision is recorded in the relevant report or project contract.",
      "The affected checks are rerun after the decision."
    ],
    forbiddenActions: [
      "Do not apply policy, edit protected paths, or claim completion without an explicit decision."
    ]
  };
}

function summarizePackets(packets, context) {
  const blockedClaimIds = [...new Set(packets.flatMap((packet) => packet.blockedClaims))].sort();
  return {
    packets: packets.length,
    needsDecision: packets.filter((packet) => packet.requiresHumanDecision).length,
    approvalRequired: packets.filter((packet) => packet.requiresApproval).length,
    externalEvidenceNeeded: packets.filter((packet) => packet.requiresExternalEvidence).length,
    safeDefaults: packets.filter((packet) => packet.safeDefault).length,
    blockedClaims: blockedClaimIds.length,
    blockedClaimIds,
    auditOverallStatus: context.audit?.summary?.overallStatus ?? "unknown",
    evidenceLevel: context.evidence?.summary?.evidenceLevel ?? "unknown",
    claimOverallStatus: context.claims?.summary?.overallStatus ?? "unknown"
  };
}

function relatedClaimObjects(claims, claimIds) {
  const byId = new Map((claims?.claims ?? []).map((claim) => [claim.id, claim]));
  return claimIds.map((id) => {
    const claim = byId.get(id);
    if (!claim) return { id, status: "unknown", allowed: "claim report unavailable" };
    return {
      id: claim.id,
      status: claim.status,
      allowed: claim.allowed,
      nextEvidence: claim.nextEvidence
    };
  });
}

function relatedRequirementObjects(audit, requirementIds) {
  const byId = new Map((audit?.requirements ?? []).map((requirement) => [requirement.id, requirement]));
  return requirementIds.map((id) => {
    const requirement = byId.get(id);
    if (!requirement) return { id, status: "unknown", gap: "audit report unavailable" };
    return {
      id: requirement.id,
      status: requirement.status,
      gap: requirement.gap || "none"
    };
  });
}

function renderDecisionPack(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Decision Pack",
    "",
    `- Created: ${report.createdAt}`,
    `- Packets: ${summary.packets}`,
    `- Needs decision: ${summary.needsDecision}`,
    `- Approval required: ${summary.approvalRequired}`,
    `- External evidence needed: ${summary.externalEvidenceNeeded}`,
    `- Safe defaults: ${summary.safeDefaults}`,
    `- Blocked claims: ${summary.blockedClaims}`,
    `- Audit overall status: ${summary.auditOverallStatus}`,
    `- Evidence level: ${summary.evidenceLevel}`,
    `- Claim overall status: ${summary.claimOverallStatus}`,
    "",
    "## Packet Summary",
    "",
    "| Decision | Status | Recommended default | Approval | External evidence | Blocked claims |",
    "| --- | --- | --- | --- | --- | --- |"
  ];

  if (!report.packets.length) {
    lines.push("| none | complete | none | false | false | none |");
  }
  for (const packet of report.packets) {
    lines.push(`| ${packet.id} | ${packet.status} | ${packet.recommendedDefault} | ${packet.requiresApproval} | ${packet.requiresExternalEvidence} | ${packet.blockedClaims.join(", ") || "none"} |`);
  }

  lines.push("", "## Discussion Queue", "");
  lines.push("| Decision | Question to discuss | Recommended default | Unlocks | Do not do yet |");
  lines.push("| --- | --- | --- | --- | --- |");
  if (!report.packets.length) {
    lines.push("| none | No open decisions. | none | none | none |");
  }
  for (const packet of report.packets) {
    lines.push(`| ${packet.id} | ${escapeTable(discussionQuestion(packet))} | ${packet.recommendedDefault} | ${escapeTable(decisionUnlocks(packet))} | ${escapeTable(decisionStopLine(packet))} |`);
  }

  lines.push("", "## Packets", "");
  if (!report.packets.length) {
    lines.push("- No current decision packets.");
  }
  for (const packet of report.packets) {
    lines.push(`### ${packet.id}`);
    lines.push("");
    lines.push(`- Title: ${packet.title}`);
    lines.push(`- Category: ${packet.category}`);
    lines.push(`- Status: ${packet.status}`);
    lines.push(`- Recommended default: ${packet.recommendedDefault}`);
    lines.push(`- Requires human decision: ${packet.requiresHumanDecision}`);
    lines.push(`- Requires approval: ${packet.requiresApproval}`);
    lines.push(`- Requires external evidence: ${packet.requiresExternalEvidence}`);
    lines.push(`- Why now: ${packet.whyNow}`);
    lines.push(`- Safe default: ${packet.safeDefault}`);
    lines.push("- Options:");
    for (const option of packet.options) {
      const recommended = option.id === packet.recommendedDefault ? " (recommended default)" : "";
      lines.push(`  - ${option.id}${recommended}: ${option.label}. ${option.consequence}`);
    }
    lines.push("- Current evidence:");
    for (const evidence of packet.currentEvidence) {
      lines.push(`  - ${evidence}`);
    }
    lines.push("- Evidence commands:");
    for (const command of packet.evidenceCommands) {
      lines.push(`  - \`${command}\``);
    }
    lines.push("- Acceptance evidence:");
    for (const evidence of packet.acceptanceEvidence) {
      lines.push(`  - ${evidence}`);
    }
    lines.push("- Related requirements:");
    for (const requirement of packet.relatedRequirements) {
      lines.push(`  - ${requirement.id}: ${requirement.status}; ${requirement.gap}`);
    }
    lines.push("- Related claims:");
    for (const claim of packet.relatedClaims) {
      lines.push(`  - ${claim.id}: ${claim.status}; ${claim.nextEvidence ?? claim.allowed}`);
    }
    lines.push("- Forbidden actions:");
    for (const action of packet.forbiddenActions) {
      lines.push(`  - ${action}`);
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
  lines.push("- This pack is a discussion and execution-prep artifact; it does not make decisions.");
  lines.push("- Recommended defaults are safe next postures or first evidence steps, not approvals.");
  lines.push("- Approval-required packets still need explicit user approval before protected edits.");
  lines.push("- External-evidence packets stay blocked until recorded Agent or benchmark evidence exists.");
  return `${lines.join("\n")}\n`;
}

function renderDecisionWorksheet(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Decision Worksheet",
    "",
    `- Created: ${report.createdAt}`,
    `- Decisions: ${summary.packets}`,
    `- Needs decision: ${summary.needsDecision}`,
    `- Approval required: ${summary.approvalRequired}`,
    `- External evidence needed: ${summary.externalEvidenceNeeded}`,
    `- Evidence level: ${summary.evidenceLevel}`,
    `- Audit overall status: ${summary.auditOverallStatus}`,
    `- Claim overall status: ${summary.claimOverallStatus}`,
    "",
    "## Purpose",
    "",
    "- Use this worksheet to discuss and record the user's choices for open project decisions.",
    "- This worksheet does not apply accepted-risk policy, run external Agents, choose public benchmark targets, edit CI workflows, or mark the objective complete.",
    "- After a choice is made, run the listed commands and regenerate the source reports before treating the decision as resolved.",
    "",
    "## Decision Summary",
    "",
    "| Decision | Status | Recommended default | Approval | External evidence |",
    "| --- | --- | --- | --- | --- |"
  ];
  if (!report.decisions.length) {
    lines.push("| none | complete | none | false | false |");
  }
  for (const decision of report.decisions) {
    lines.push(`| ${decision.id} | ${decision.status} | ${decision.recommendedDefault} | ${decision.requiresApproval} | ${decision.requiresExternalEvidence} |`);
  }
  lines.push("", "## Fillable Decisions", "");
  for (const decision of report.decisions) {
    lines.push(`### ${decision.id}`);
    lines.push("");
    lines.push(`- Title: ${decision.title}`);
    lines.push(`- Question to discuss: ${decision.questionToDiscuss}`);
    lines.push(`- Category: ${decision.category}`);
    lines.push(`- Status: ${decision.status}`);
    lines.push(`- Recommended default: ${decision.recommendedDefault}`);
    lines.push(`- Requires approval: ${decision.requiresApproval}`);
    lines.push(`- Requires external evidence: ${decision.requiresExternalEvidence}`);
    lines.push("- Options:");
    for (const option of decision.options) {
      const recommended = option.id === decision.recommendedDefault ? " (recommended default)" : "";
      lines.push(`  - ${option.id}${recommended}: ${option.label}. ${option.consequence}`);
    }
    lines.push("- Current evidence:");
    for (const evidence of decision.currentEvidence) {
      lines.push(`  - ${evidence}`);
    }
    lines.push("- Resolution notes:");
    for (const note of decision.resolutionNotes) {
      lines.push(`  - ${note.optionId}: ${note.note}`);
    }
    lines.push("- Related claims:");
    for (const claim of decision.relatedClaims) {
      lines.push(`  - ${claim.id}: ${claim.status}`);
    }
    lines.push("- Related requirements:");
    for (const requirement of decision.relatedRequirements) {
      lines.push(`  - ${requirement.id}: ${requirement.status}`);
    }
    lines.push("");
    lines.push("#### Response");
    lines.push("");
    lines.push("```yaml");
    lines.push(`decision_id: ${decision.id}`);
    lines.push("chosen_option: ");
    lines.push("decision: ");
    lines.push("reason: ");
    lines.push("owner: ");
    lines.push("evidence_to_collect: ");
    lines.push("commands_to_run_after:");
    for (const command of decision.evidenceCommands) {
      lines.push(`  - ${command}`);
    }
    lines.push(`explicit_approval: ${decision.requiresApproval ? "required" : "not_required"}`);
    lines.push("```");
    lines.push("");
    lines.push("#### Acceptance Evidence");
    lines.push("");
    for (const evidence of decision.acceptanceEvidence) {
      lines.push(`- ${evidence}`);
    }
    lines.push("");
    lines.push("#### Forbidden Actions");
    lines.push("");
    for (const action of decision.forbiddenActions) {
      lines.push(`- ${action}`);
    }
    lines.push("");
  }
  lines.push("## Follow-Up Commands", "");
  lines.push("```bash");
  lines.push("node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md");
  lines.push("node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md");
  lines.push("node bin/agent-ready.js eval decision-refresh");
  lines.push("node bin/agent-ready.js eval audit --out docs/agent/completion-audit.md");
  lines.push("node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md");
  lines.push("node bin/agent-ready.js eval gates --out docs/agent/gate-report.md");
  lines.push("node bin/agent-ready.js check");
  lines.push("```");
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This worksheet is a discussion artifact and source report companion.");
  lines.push("- A filled response is not applied until the corresponding project file, evidence record, or approved workflow change is made and verified.");
  return `${lines.join("\n")}\n`;
}

function discussionQuestion(packet) {
  if (packet.id === "live-agent-evidence") {
    return "Should we run one real baseline/treatment Agent A/B pair now, authorize same-session side workers, or defer external Agent evidence?";
  }
  if (packet.id === "external-benchmark-runner") {
    return "Which runner direction should be treated as the first official-comparable benchmark path?";
  }
  if (packet.id === "ci-workflow-integration") {
    return "Should check:ci stay local-only, or may this project edit .github/workflows/** after strict policy is resolved?";
  }
  if (packet.id.startsWith("residual-risk:")) {
    return "Should this residual risk be deferred, fixed, reclassified, or explicitly accepted with a reason?";
  }
  return packet.title;
}

function decisionUnlocks(packet) {
  const gates = impactedGatesForDecision(packet.id);
  if (gates.length) return gates.join(", ");
  if (packet.relatedClaims.length) return packet.relatedClaims.map((claim) => claim.id).join(", ");
  return "decision clarity";
}

function decisionStopLine(packet) {
  if (packet.requiresApproval) return "protected edits without explicit approval";
  if (packet.requiresExternalEvidence) return "external-gain claims before agent-run evidence exists";
  if (packet.id === "external-benchmark-runner") return "official benchmark claims from local-custom results";
  if (packet.id.startsWith("residual-risk:")) return "accepted-risk config without explicit choice";
  return packet.forbiddenActions[0] ?? "claiming resolved before evidence changes";
}

function renderDecisionWorksheetVerification(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Decision Worksheet Verification",
    "",
    `- Created: ${report.createdAt}`,
    `- Worksheet: ${report.worksheet}`,
    `- Decisions: ${summary.decisions}`,
    `- Responses: ${summary.responses}`,
    `- Complete responses: ${summary.complete}`,
    `- Missing responses: ${summary.missing}`,
    `- Invalid responses: ${summary.invalid}`,
    `- Approval gaps: ${summary.approvalGaps}`,
    `- External evidence gaps: ${summary.externalEvidenceGaps}`,
    `- Follow-up command gaps: ${summary.followUpCommandGaps}`,
    `- Unexpected responses: ${summary.unexpectedResponses}`,
    `- Duplicate responses: ${summary.duplicateResponses}`,
    `- Ready: ${summary.ready}`,
    `- Diagnostics: ${summary.diagnostics}`,
    `- Errors: ${summary.errors}`,
    `- Warnings: ${summary.warnings}`,
    "",
    "## Decisions",
    "",
    "| Decision | Status | Chosen option | Approval required | External evidence required | Approval gap | External evidence gap | Follow-up command gap | Missing fields | Invalid fields | Missing follow-up commands |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const decision of report.decisions) {
    lines.push(`| ${decision.id} | ${decision.status} | ${decision.chosenOption || "none"} | ${decision.approvalRequired} | ${decision.externalEvidenceRequired} | ${decision.approvalGap} | ${decision.externalEvidenceGap} | ${decision.followUpCommandGap} | ${decision.missingFields.join(", ") || "none"} | ${decision.invalidFields.join(", ") || "none"} | ${decision.missingFollowUpCommands.join("<br>") || "none"} |`);
  }
  lines.push("", "## Unexpected Responses", "");
  if (!report.unexpectedResponses.length) {
    lines.push("- none");
  } else {
    for (const id of report.unexpectedResponses) {
      lines.push(`- ${id}`);
    }
  }
  lines.push("", "## Duplicate Responses", "");
  if (!report.duplicateResponses.length) {
    lines.push("- none");
  } else {
    for (const id of report.duplicateResponses) {
      lines.push(`- ${id}`);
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
  lines.push("- This verification checks whether the worksheet responses are internally complete and use valid option ids.");
  lines.push("- It does not apply accepted-risk policy, run external Agents, choose benchmark targets, edit workflows, or mark decisions resolved.");
  lines.push("- After a ready worksheet, implement the chosen actions and rerun decision, evidence, audit, claim, gate, and check reports.");
  return `${lines.join("\n")}\n`;
}

function renderDecisionImpact(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Decision Impact",
    "",
    `- Created: ${report.createdAt}`,
    `- Decisions: ${summary.decisions}`,
    `- Options: ${summary.options}`,
    `- Impacted gates: ${summary.impactedGates.join(", ") || "none"}`,
    `- Approval required decisions: ${summary.approvalRequired}`,
    `- External evidence decisions: ${summary.externalEvidenceNeeded}`,
    `- Evidence level: ${summary.evidenceLevel}`,
    `- Audit overall status: ${summary.auditOverallStatus}`,
    `- Claim overall status: ${summary.claimOverallStatus}`,
    "",
    "## Purpose",
    "",
    "- Use this report to discuss what each open decision option would likely unlock or leave blocked.",
    "- This report does not apply policy, run external Agents, choose benchmark targets, edit workflows, or mark any gate ready.",
    "- Treat option impacts as planning guidance; rerun the source checks after any real decision or evidence change.",
    "",
    "## Impact Summary",
    "",
    "| Decision | Recommended default | Impacted gates | Blocked claims |",
    "| --- | --- | --- | --- |"
  ];
  if (!report.impacts.length) {
    lines.push("| none | none | none | none |");
  }
  for (const item of report.impacts) {
    lines.push(`| ${item.id} | ${item.recommendedDefault} | ${item.impactedGates.join(", ") || "none"} | ${item.blockedClaims.join(", ") || "none"} |`);
  }
  lines.push("", "## Option Impacts", "");
  for (const item of report.impacts) {
    lines.push(`### ${item.id}`);
    lines.push("");
    lines.push(`- Title: ${item.title}`);
    lines.push(`- Status: ${item.status}`);
    lines.push(`- Recommended default: ${item.recommendedDefault}`);
    lines.push(`- Requires approval: ${item.requiresApproval}`);
    lines.push(`- Requires external evidence: ${item.requiresExternalEvidence}`);
    lines.push(`- Impacted gates: ${item.impactedGates.join(", ") || "none"}`);
    lines.push("");
    lines.push("| Option | Recommended | Expected impact | Still blocked after this option |");
    lines.push("| --- | --- | --- | --- |");
    for (const option of item.optionImpacts) {
      lines.push(`| ${option.optionId} | ${option.recommended} | ${escapeTable(option.impact)} | ${escapeTable(option.stillBlocked.join(", "))} |`);
    }
    lines.push("");
  }
  lines.push("## Follow-Up Commands", "");
  lines.push("```bash");
  lines.push("node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md");
  lines.push("node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md");
  lines.push("node bin/agent-ready.js eval decision-refresh");
  lines.push("node bin/agent-ready.js eval audit --out docs/agent/completion-audit.md");
  lines.push("node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md");
  lines.push("node bin/agent-ready.js eval gates --out docs/agent/gate-report.md");
  lines.push("node bin/agent-ready.js check");
  lines.push("```");
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- Impact means expected direction of travel, not proof that a gate is ready.");
  lines.push("- A gate becomes ready only after the underlying code, policy, evidence, or approved workflow change exists and the corresponding hard gate passes.");
  return `${lines.join("\n")}\n`;
}

function renderDecisionPlan(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Decision Execution Plan",
    "",
    `- Created: ${report.createdAt}`,
    `- Decisions: ${summary.decisions}`,
    `- Options: ${summary.options}`,
    `- Recommended options: ${summary.recommendedOptions}`,
    `- Approval required decisions: ${summary.approvalRequired}`,
    `- External evidence decisions: ${summary.externalEvidenceNeeded}`,
    `- Blocked claims: ${summary.blockedClaims}`,
    `- Impacted gates: ${summary.impactedGates.join(", ") || "none"}`,
    `- Recommended follow-up commands: ${summary.recommendedFollowUpCommands}`,
    `- Protected actions: ${summary.protectedActions}`,
    `- Evidence level: ${summary.evidenceLevel}`,
    `- Audit overall status: ${summary.auditOverallStatus}`,
    `- Claim overall status: ${summary.claimOverallStatus}`,
    "",
    "## Purpose",
    "",
    "- Use this report after discussing the decision worksheet to see option-specific prerequisites, evidence, commands, and forbidden actions.",
    "- This report does not choose options, apply policy, run external Agents, choose benchmark targets, edit workflows, or mark any gate ready.",
    "- Commands with placeholders stay as execution reminders until the required human decision and evidence exist.",
    "",
    "## Recommended Path",
    "",
    "| Decision | Recommended option | Prerequisites | Evidence to collect | Follow-up commands | Still blocked |",
    "| --- | --- | --- | --- | --- | --- |"
  ];
  if (!report.plans.length) {
    lines.push("| none | none | none | none | none | none |");
  }
  for (const plan of report.plans) {
    const recommended = plan.recommendedPlan;
    lines.push(`| ${plan.id} | ${recommended?.optionId ?? "none"} | ${escapeTable((recommended?.prerequisites ?? []).join("; ") || "none")} | ${escapeTable((recommended?.evidenceToCollect ?? []).join("; ") || "none")} | ${escapeTable((recommended?.commandsAfterDecision ?? []).slice(0, 4).join("<br>") || "none")} | ${escapeTable((recommended?.stillBlocked ?? []).join("; ") || "none")} |`);
  }

  lines.push("", "## Option Plans", "");
  for (const plan of report.plans) {
    lines.push(`### ${plan.id}`);
    lines.push("");
    lines.push(`- Title: ${plan.title}`);
    lines.push(`- Status: ${plan.status}`);
    lines.push(`- Question to discuss: ${plan.questionToDiscuss}`);
    lines.push(`- Recommended default: ${plan.recommendedDefault}`);
    lines.push(`- Requires approval: ${plan.requiresApproval}`);
    lines.push(`- Requires external evidence: ${plan.requiresExternalEvidence}`);
    lines.push(`- Impacted gates: ${plan.impactedGates.join(", ") || "none"}`);
    lines.push(`- Blocked claims: ${plan.blockedClaims.join(", ") || "none"}`);
    lines.push("- Current evidence:");
    for (const evidence of plan.currentEvidence) {
      lines.push(`  - ${evidence}`);
    }
    if (plan.recommendedPlan?.safeDefaultOnly) {
      lines.push(`- Recommended default is not an option: ${plan.recommendedPlan.optionId}`);
    }
    lines.push("");
    for (const option of plan.optionPlans) {
      const recommended = option.recommended ? " (recommended)" : "";
      lines.push(`#### ${option.optionId}${recommended}`);
      lines.push("");
      lines.push(`- Label: ${option.label}`);
      lines.push(`- Consequence: ${option.consequence}`);
      lines.push("- Prerequisites:");
      for (const item of option.prerequisites) lines.push(`  - ${item}`);
      lines.push("- Evidence to collect:");
      for (const item of option.evidenceToCollect) lines.push(`  - ${item}`);
      lines.push("- Commands after decision:");
      for (const command of option.commandsAfterDecision) lines.push(`  - \`${command}\``);
      lines.push("- Acceptance evidence:");
      for (const item of option.acceptanceEvidence) lines.push(`  - ${item}`);
      lines.push("- Forbidden actions:");
      for (const item of option.forbiddenActions) lines.push(`  - ${item}`);
      lines.push("- Still blocked after this option:");
      for (const item of option.stillBlocked) lines.push(`  - ${item}`);
      lines.push("");
    }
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
  lines.push("- This plan converts current decision packets into execution checklists; it is not approval or evidence by itself.");
  lines.push("- A gate becomes ready only after the selected option is actually implemented or recorded and its hard gate passes.");
  return `${lines.join("\n")}\n`;
}

function renderDecisionRefresh(report) {
  const { summary } = report;
  const lines = [
    "# Agent-Ready Decision Refresh",
    "",
    `- Created: ${report.createdAt}`,
    `- Artifacts: ${summary.artifacts}`,
    `- Decisions: ${summary.decisions}`,
    `- Needs decision: ${summary.needsDecision}`,
    `- Approval required: ${summary.approvalRequired}`,
    `- External evidence needed: ${summary.externalEvidenceNeeded}`,
    `- Worksheet ready: ${summary.worksheetReady}`,
    `- Worksheet preserved: ${summary.worksheetPreserved}`,
    `- Worksheet overwritten: ${summary.worksheetOverwritten}`,
    `- Evidence level: ${summary.evidenceLevel}`,
    `- Audit overall status: ${summary.auditOverallStatus}`,
    `- Claim overall status: ${summary.claimOverallStatus}`,
    "",
    "## Artifacts",
    ""
  ];
  for (const [name, filePath] of Object.entries(report.artifacts)) {
    lines.push(`- ${name}: \`${filePath}\``);
  }
  lines.push("", "## Diagnostics", "");
  if (!report.diagnostics.length) {
    lines.push("- none");
  } else {
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.source}.${item.code}: ${item.message}`);
    }
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This command refreshes decision discussion and execution-plan materials in dependency order.");
  lines.push("- If the target decision worksheet already contains filled responses, it is preserved unless `--overwrite-worksheet` or `--force` is passed.");
  lines.push("- It does not choose options, apply accepted risks, run external Agents, choose public benchmark targets, edit workflows, or mark gates ready.");
  lines.push("- Fill the worksheet separately, then rerun worksheet verification and the affected source reports after any real decision or evidence change.");
  return `${lines.join("\n")}\n`;
}

function escapeTable(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

async function capture(code, diagnostics, fn) {
  try {
    return await fn();
  } catch (error) {
    diagnostics.push({ severity: "warning", code, message: error.message });
    return null;
  }
}

function warningDiagnostic(code, message) {
  return { severity: "warning", code, message };
}

function errorDiagnostic(code, message) {
  return { severity: "error", code, message };
}

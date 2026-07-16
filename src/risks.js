import path from "node:path";
import { readJson, writeTextFile } from "./fs-utils.js";
import { loadProject } from "./project.js";
import { FAILURE_TAXONOMY } from "./taxonomy.js";

const DEFAULT_RUN = ".agent/evals/runs/latest-materialized/run.json";

export async function evalRisks(root, options = {}) {
  const runPath = path.resolve(root, options.run ?? DEFAULT_RUN);
  const run = await readJson(runPath);
  const project = await loadProjectForRiskReport(root);
  const acceptedRisks = project?.qualityGates?.acceptedRisks ?? [];
  const residuals = collectResidualRisks(run, acceptedRisks);
  const acceptanceSnippet = buildAcceptanceSnippet(residuals);
  const acceptancePreview = previewAcceptance(residuals, acceptanceSnippet);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-risk-report",
    createdAt: new Date().toISOString(),
    runPath,
    runId: run.runId,
    mode: run.mode,
    summary: {
      cases: run.aggregate.cases,
      residualTreatmentRisks: residuals.length,
      casesWithResidualRisks: new Set(residuals.map((item) => item.caseId)).size,
      acceptedRiskPolicies: acceptedRisks.length,
      decisionRequired: residuals.some((item) => !item.acceptedEverywhere),
      previewWouldCoverAllRisks: acceptancePreview.wouldCoverAllRisks
    },
    residuals,
    acceptanceSnippet,
    acceptancePreview
  };
  report.markdown = renderRiskReport(report);
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), report.markdown);
    report.artifact = path.resolve(root, options.out);
  }
  return report;
}

async function loadProjectForRiskReport(root) {
  try {
    return await loadProject(root);
  } catch {
    return null;
  }
}

function collectResidualRisks(run, acceptedRisks) {
  const residuals = [];
  for (const item of run.cases ?? []) {
    for (const code of item.treatment?.taxonomy ?? []) {
      residuals.push(describeRisk(run, item, code, acceptedRisks));
    }
  }
  return residuals;
}

function describeRisk(run, item, code, acceptedRisks) {
  const source = classifyRiskSource(item, code);
  const matchingPolicy = acceptedRisks.filter((risk) => risk.code === code);
  const acceptedChecks = matchingPolicy.map((risk) => risk.check);
  const acceptedEverywhere = ["eval.dryRun", "eval.materialized"].every((check) => acceptedChecks.includes(check) || acceptedChecks.includes("*"));
  return {
    caseId: item.id,
    task: item.task,
    fixture: item.fixture,
    code,
    description: FAILURE_TAXONOMY[code] ?? "Unclassified risk.",
    source,
    blocking: item.treatment.blockingTaxonomy?.includes(code) ?? false,
    baselineSuccess: item.baseline.success,
    treatmentSuccess: item.treatment.success,
    baselineReadiness: item.baseline.readiness,
    treatmentReadiness: item.treatment.readiness,
    commandDrift: item.treatment.commandDrift,
    lintSummary: item.treatment.lintSummary,
    acceptedChecks,
    acceptedEverywhere,
    decisionOptions: decisionOptionsForRisk(item, code, source, run)
  };
}

function classifyRiskSource(item, code) {
  if (code === "command_drift" && item.treatment.commandDrift?.ci > 0 && item.treatment.commandDrift?.readme === 0) {
    return "ci_command_drift";
  }
  if (code === "command_drift" && item.treatment.commandDrift?.readme > 0) {
    return "readme_command_drift";
  }
  return "residual_treatment_taxonomy";
}

function decisionOptionsForRisk(item, code, source, run) {
  if (code === "command_drift" && source === "ci_command_drift") {
    return [
      {
        id: "defer_policy_apply",
        label: "Defer policy application",
        consequence: "Keep the decision open; do not apply accepted-risk policy, fix the fixture, or reclassify the taxonomy yet."
      },
      {
        id: "fix_fixture_or_ci",
        label: "Fix the CI command drift",
        consequence: "Remove the residual risk by making the fixture CI command match package scripts."
      },
      {
        id: "reclassify_non_agent_blocking",
        label: "Keep as non-blocking residual taxonomy",
        consequence: "Default check remains advisory, while strict CI still requires an explicit policy."
      },
      {
        id: "accept_known_risk",
        label: "Accept the known residual risk",
        consequence: `Add accepted-risk entries for eval.dryRun and eval.materialized for run ${run.runId}.`
      }
    ];
  }
  return [
    {
      id: "investigate",
      label: "Investigate the residual risk",
      consequence: `Inspect ${item.fixture} and decide whether to fix, reclassify, or accept ${code}.`
    }
  ];
}

function buildAcceptanceSnippet(residuals) {
  const entries = [];
  const seen = new Set();
  for (const item of residuals) {
    if (item.acceptedEverywhere) continue;
    for (const check of ["eval.dryRun", "eval.materialized"]) {
      const key = `${check}:${item.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        check,
        code: item.code,
        count: 1,
        reason: `${item.caseId} fixture intentionally preserves ${item.source} for decision visibility.`
      });
    }
  }
  if (!entries.length) return null;
  return {
    qualityGates: {
      acceptedRisks: entries
    }
  };
}

function previewAcceptance(residuals, snippet) {
  const entries = snippet?.qualityGates?.acceptedRisks ?? [];
  const uncovered = [];
  for (const item of residuals) {
    const coveredChecks = new Set(item.acceptedChecks);
    for (const entry of entries) {
      if (entry.code !== item.code) continue;
      coveredChecks.add(entry.check);
    }
    const missingChecks = ["eval.dryRun", "eval.materialized"].filter((check) => !coveredChecks.has(check) && !coveredChecks.has("*"));
    if (missingChecks.length) {
      uncovered.push({
        caseId: item.caseId,
        code: item.code,
        missingChecks
      });
    }
  }
  return {
    suggestedPolicies: entries.length,
    wouldCoverAllRisks: uncovered.length === 0,
    uncovered
  };
}

function renderRiskReport(report) {
  const lines = [
    "# Agent-Ready Risk Decision Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Run ID: ${report.runId}`,
    `- Mode: ${report.mode}`,
    `- Residual treatment risks: ${report.summary.residualTreatmentRisks}`,
    `- Cases with residual risks: ${report.summary.casesWithResidualRisks}`,
    `- Accepted risk policies: ${report.summary.acceptedRiskPolicies}`,
    `- Decision required: ${report.summary.decisionRequired}`,
    `- Acceptance preview covers all risks: ${report.acceptancePreview.wouldCoverAllRisks}`,
    "",
    "## Residual Risks",
    ""
  ];
  if (!report.residuals.length) {
    lines.push("- No residual treatment risks.");
  }
  for (const item of report.residuals) {
    lines.push(`- ${item.caseId}/${item.code}: ${item.description}`);
    lines.push(`  - Source: ${item.source}`);
    lines.push(`  - Blocking: ${item.blocking}`);
    lines.push(`  - Treatment success: ${item.treatmentSuccess}`);
    lines.push(`  - Command drift: readme ${item.commandDrift?.readme ?? 0}, ci ${item.commandDrift?.ci ?? 0}, total ${item.commandDrift?.total ?? 0}`);
    lines.push(`  - Accepted checks: ${item.acceptedChecks.length ? item.acceptedChecks.join(", ") : "none"}`);
    lines.push("  - Decision options:");
    for (const option of item.decisionOptions) {
      lines.push(`    - ${option.id}: ${option.label}. ${option.consequence}`);
    }
  }
  lines.push("", "## Acceptance Snippet", "");
  if (report.acceptanceSnippet) {
    lines.push("```json");
    lines.push(JSON.stringify(report.acceptanceSnippet, null, 2));
    lines.push("```");
  } else {
    lines.push("- No acceptance snippet needed.");
  }
  lines.push("", "## Acceptance Preview", "");
  lines.push(`- Suggested policies: ${report.acceptancePreview.suggestedPolicies}`);
  lines.push(`- Would cover all residual risks: ${report.acceptancePreview.wouldCoverAllRisks}`);
  if (report.acceptancePreview.uncovered.length) {
    for (const item of report.acceptancePreview.uncovered) {
      lines.push(`- Uncovered: ${item.caseId}/${item.code}; missing checks ${item.missingChecks.join(", ")}`);
    }
  } else {
    lines.push("- Uncovered residual risks after applying snippet: none");
  }
  lines.push("", "## Interpretation", "");
  lines.push("- This report does not accept risk by itself.");
  lines.push("- Apply an accepted-risk policy only after deciding not to fix or reclassify the residual risk.");
  return `${lines.join("\n")}\n`;
}

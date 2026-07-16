import path from "node:path";
import { DOCTOR_PLAN_CLASSES, doctorProject } from "./doctor.js";
import { writeJsonFile, writeTextFile } from "./fs-utils.js";
import { runTask } from "./runtime/index.js";

const RISK_ORDER = Object.freeze({ high: 0, medium: 1, low: 2 });

const DEFAULT_FILES = Object.freeze({
  commands: ["agent.project.yaml", "package.json"],
  docs: [],
  contract: ["agent.project.yaml"],
  adapters: ["agent.project.yaml"],
  validation: ["agent.project.yaml", "package.json"],
  boundaries: ["agent.project.yaml"]
});

const INTENDED_CHANGES = Object.freeze({
  commands: "Align package scripts, contract commands, and package-manager syntax with the diagnosed repository evidence.",
  docs: "Synchronize user-facing and agent-facing command guidance with executable repository facts.",
  contract: "Repair the project contract shape and required values without expanding its supported schema behavior.",
  adapters: "Regenerate only enabled, agent-ready-owned adapter surfaces after the source contract is valid.",
  validation: "Define a deterministic validation plan whose commands exist and can be reviewed in dry-run mode.",
  boundaries: "Align generated, readonly, sensitive, and path-rule declarations with scanned repository paths."
});

const VALIDATION_COMMANDS = Object.freeze({
  commands: ["node bin/agent-ready.js lint", "node bin/agent-ready.js verify --dry-run"],
  docs: ["node bin/agent-ready.js lint"],
  contract: ["node bin/agent-ready.js lint", "node bin/agent-ready.js verify --dry-run"],
  adapters: ["node bin/agent-ready.js lint"],
  validation: ["node bin/agent-ready.js lint", "node bin/agent-ready.js verify --dry-run"],
  boundaries: ["node bin/agent-ready.js lint"]
});

const ROLLBACK = Object.freeze({
  commands: "Restore only the reviewed package and contract command changes from the pre-change diff, then rerun the dry-run plan.",
  docs: "Restore the previous documentation text without changing package scripts or the project contract.",
  contract: "Restore the previous project contract before regenerating any dependent adapter surfaces.",
  adapters: "Restore only files with an agent-ready ownership header, then regenerate them from the previous valid contract if needed.",
  validation: "Restore the previous validation entries and rerun verification in dry-run mode before executing commands.",
  boundaries: "Restore the previous boundary declarations and recheck generated, readonly, and sensitive path coverage."
});

export async function optimizeProject(root, options = {}) {
  const resolvedRoot = path.resolve(root);
  const doctor = options.doctor
    ? await options.doctor
    : await doctorProject(resolvedRoot, { strict: Boolean(options.strict || options.ci) });
  const report = buildOptimizationPlan(doctor, {
    readiness: options.readiness ?? null,
    only: options.only
  });
  if (options.out) await writeReport(resolvedRoot, options.out, report);
  return report;
}

export async function optimizeProjectWithAgent(root, options = {}) {
  const resolvedRoot = path.resolve(root);
  const deterministicPlan = await optimizeProject(resolvedRoot, { ...options, out: undefined });
  const run = await runTask(resolvedRoot, {
    taskId: "deep-optimize",
    input: { deterministicPlan },
    providerId: options.providerId,
    timeoutMs: options.timeoutMs,
    providers: options.providers,
    provider: options.provider
  });
  if (run.status !== "completed") {
    const detail = run.error?.message ?? run.error ?? "Agent Runtime did not complete the read-only task.";
    throw new Error(`Agent-assisted optimization failed (${run.runId ?? "unknown run"}, ${run.status}): ${detail}`);
  }
  const report = buildAgentOptimizationPlan(deterministicPlan, run);
  if (options.out) await writeReport(resolvedRoot, options.out, report);
  return report;
}

export function buildAgentOptimizationPlan(deterministicPlan, run) {
  if (!deterministicPlan || deterministicPlan.kind !== "agent-ready-optimization-plan") {
    throw new TypeError("buildAgentOptimizationPlan requires an agent-ready deterministic optimization plan.");
  }
  if (!run || run.kind !== "agent-ready-runtime-run") {
    throw new TypeError("buildAgentOptimizationPlan requires an agent-ready Runtime run envelope.");
  }
  const agentSupplement = run.output ?? null;
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-agent-optimization-plan",
    root: deterministicPlan.root,
    deterministicPlan,
    agentSupplement,
    run,
    summary: {
      deterministicItems: finiteNumber(deterministicPlan.summary?.total, 0),
      agentRecommendations: Array.isArray(agentSupplement?.recommendations) ? agentSupplement.recommendations.length : 0,
      runId: stringOrNull(run.runId ?? run.id),
      runStatus: stringOrNull(run.status)
    }
  };
  return { ...report, markdown: renderAgentOptimizationMarkdown(report) };
}

export function renderAgentOptimizationMarkdown(report) {
  const runId = display(report.summary?.runId);
  const runStatus = display(report.summary?.runStatus);
  const deterministicMarkdown = String(report.deterministicPlan?.markdown ?? "").trim();
  const supplement = JSON.stringify(report.agentSupplement ?? null, null, 2);
  return `# Agent-Assisted Optimization Plan

- Root: ${code(report.root)}
- Applies changes: no
- Runtime run: ${code(runId)}
- Runtime status: ${code(runStatus)}
- Deterministic items: ${report.summary.deterministicItems}
- Agent recommendations: ${report.summary.agentRecommendations}

## Deterministic Plan

${deterministicMarkdown}

## Agent Supplement

\`\`\`json
${supplement}
\`\`\`
`;
}

export function buildOptimizationPlan(doctor, readinessOrOptions = null, options = undefined) {
  if (!doctor || !Array.isArray(doctor.findings)) {
    throw new TypeError("buildOptimizationPlan requires a doctor report with a findings array.");
  }

  const planOptions = normalizePlanArguments(readinessOrOptions, options);
  const selectedPlanClasses = normalizeOnly(planOptions.only);
  const selectedSet = selectedPlanClasses ? new Set(selectedPlanClasses) : null;
  const actionable = doctor.findings.filter((finding) => ["error", "warning"].includes(finding?.severity));
  const allSupported = actionable.filter((finding) => DOCTOR_PLAN_CLASSES.includes(finding?.planClass));
  const supported = selectedSet
    ? allSupported.filter((finding) => selectedSet.has(finding.planClass))
    : allSupported;
  const unsupportedFindings = actionable.length - allSupported.length;
  const filteredFindings = allSupported.length - supported.length;
  const hasContractErrors = allSupported.some((finding) => finding.planClass === "contract" && finding.severity === "error");
  const hasValidationGap = allSupported.some((finding) => ["validation.plan.empty", "agent.usability.test.missing"].includes(finding.id));
  const items = [];

  for (const planClass of DOCTOR_PLAN_CLASSES) {
    const findings = supported.filter((finding) => finding.planClass === planClass);
    if (!findings.length) continue;
    items.push(buildPlanItem(planClass, findings, { hasContractErrors, hasValidationGap }));
  }

  const readinessSummary = normalizeReadiness(planOptions.readiness);
  const doctorSummary = normalizeDoctorSummary(doctor.summary);
  const summary = summarizePlan(
    items,
    unsupportedFindings,
    filteredFindings,
    readinessSummary,
    selectedPlanClasses ?? [...DOCTOR_PLAN_CLASSES]
  );
  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-optimization-plan",
    root: String(doctor.root ?? "."),
    doctorSummary,
    readiness: readinessSummary,
    items,
    summary
  };
  return { ...report, markdown: renderOptimizationMarkdown(report) };
}

export function renderOptimizationMarkdown(report) {
  const lines = [
    "# Agent-Ready Optimization Plan",
    "",
    `- Root: ${code(report.root)}`,
    "- Applies changes: no",
    `- Plan items: ${report.summary.total}`,
    `- High risk: ${report.summary.highRisk}`,
    `- Requires approval: ${report.summary.requiresApproval}`,
    `- Blocked items: ${report.summary.blocked}`,
    `- Unsupported doctor findings: ${report.summary.unsupportedFindings}`,
    `- Filtered doctor findings: ${report.summary.filteredFindings}`,
    `- Selected plan classes: ${report.summary.selectedPlanClasses.join(", ") || "none"}`,
    "",
    "## Doctor Context",
    "",
    `- Errors: ${report.doctorSummary.errors}`,
    `- Warnings: ${report.doctorSummary.warnings}`,
    `- Strict mode: ${report.doctorSummary.strict ? "enabled" : "disabled"}`,
    `- Doctor exit decision: ${report.doctorSummary.exitCode}`,
    "",
    "## Readiness Context",
    ""
  ];

  if (!report.readiness) {
    lines.push("No readiness report supplied.", "");
  } else {
    lines.push(
      `- Kind: ${code(display(report.readiness.kind))}`,
      `- Level: ${code(display(report.readiness.level))}`,
      `- Ready: ${displayBoolean(report.readiness.ok)}`,
      `- Blocked signals: ${display(report.readiness.blocked)}`,
      `- Warning signals: ${display(report.readiness.warnings)}`,
      ""
    );
  }

  lines.push("## Plan", "");
  if (!report.items.length) {
    lines.push("No supported optimization items were produced. The planner made no repository changes.", "");
    return `${lines.join("\n")}\n`;
  }

  for (const item of report.items) {
    lines.push(
      `### ${item.id}`,
      "",
      `- Risk: ${item.risk}`,
      `- Requires approval: ${item.requiresApproval ? "yes" : "no"}`,
      `- Blocked reason: ${item.blockedReason ?? "none"}`,
      "- Evidence:"
    );
    for (const evidence of item.evidence) lines.push(`  - ${evidence}`);
    lines.push("- Files:");
    for (const file of item.files) lines.push(`  - ${code(file)}`);
    lines.push("- Intended changes:");
    for (const change of item.intendedChanges) lines.push(`  - ${change}`);
    lines.push("- Validation commands:");
    for (const command of item.validationCommands) lines.push(`  - ${code(command)}`);
    lines.push(`- Rollback: ${item.rollback}`, "");
  }

  return `${lines.join("\n")}\n`;
}

function buildPlanItem(planClass, findings, context) {
  const evidence = uniqueSorted(findings.flatMap((finding) => {
    const entries = Array.isArray(finding.evidence) ? finding.evidence : [];
    return entries.map((entry) => `${finding.id}: ${compactText(entry)}`);
  }));
  const files = filesForPlanClass(planClass, findings);
  const requiresApproval = files.some(isApprovalRequiredPath)
    || findings.some((finding) => /explicit approval/i.test(String(finding.recommendation ?? "")));
  let blockedReason = null;
  if (requiresApproval) {
    blockedReason = "The proposed file set includes an approval-gated surface; obtain explicit approval before implementation.";
  } else if (context.hasValidationGap) {
    blockedReason = "The repository lacks a reliable test or validation command; establish reviewable validation before implementing any plan item.";
  } else if (findings.some((finding) => finding.id === "adapter.checksum.missing")) {
    blockedReason = "Adapter ownership is unclear because the source checksum is missing; obtain explicit ownership confirmation before regeneration.";
  } else if (planClass === "adapters" && context.hasContractErrors) {
    blockedReason = "Resolve contract errors before regenerating adapter surfaces.";
  }
  const risk = requiresApproval || blockedReason || findings.some((finding) => finding.severity === "error")
    ? "high"
    : findings.some((finding) => finding.severity === "warning") ? "medium" : "low";
  const intendedChanges = uniqueSorted([
    INTENDED_CHANGES[planClass],
    ...findings.map((finding) => compactText(finding.recommendation)).filter(Boolean)
  ]);

  return {
    id: planClass,
    risk,
    evidence,
    files,
    intendedChanges,
    validationCommands: [...VALIDATION_COMMANDS[planClass]],
    rollback: ROLLBACK[planClass],
    requiresApproval,
    blockedReason
  };
}

function filesForPlanClass(planClass, findings) {
  const detected = findings.flatMap((finding) => [
    ...extractRelativeFiles(finding.subject),
    ...(Array.isArray(finding.evidence) ? finding.evidence.flatMap(extractRelativeFiles) : [])
  ]);
  const relevantDetected = detected.filter((file) => fileMatchesPlanClass(file, planClass));
  const files = uniqueSorted([
    ...DEFAULT_FILES[planClass],
    ...relevantDetected
  ]);
  return planClass === "docs" && !files.length ? ["README.md"] : files;
}

function fileMatchesPlanClass(file, planClass) {
  if (planClass === "docs") return file.endsWith(".md") || file.startsWith(".github/workflows/");
  if (planClass === "adapters") {
    return file === "AGENTS.md"
      || file === "CLAUDE.md"
      || file === "GEMINI.md"
      || file === ".aider.conf.yml"
      || file.startsWith(".github/")
      || file.startsWith(".clinerules/");
  }
  if (planClass === "commands") {
    return file === "package.json"
      || file === "agent.project.yaml"
      || ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"].includes(file)
      || file.endsWith(".md")
      || file.startsWith(".github/workflows/");
  }
  return file === "agent.project.yaml" || file === "package.json";
}

function extractRelativeFiles(value) {
  const text = String(value ?? "");
  const matches = text.match(/[A-Za-z0-9_@./-]+\.(?:md|json|ya?ml|toml|lockb|lock)/gi) ?? [];
  return matches
    .map((candidate) => candidate.replace(/[),.;:]+$/, "").replace(/\\/g, "/").replace(/^\.\//, ""))
    .filter((candidate) => candidate && !candidate.includes("://") && !candidate.startsWith("../") && !path.isAbsolute(candidate));
}

function normalizeDoctorSummary(summary) {
  return {
    errors: finiteNumber(summary?.errors, 0),
    warnings: finiteNumber(summary?.warnings, 0),
    infos: finiteNumber(summary?.infos, 0),
    strict: Boolean(summary?.strict),
    blockingFindings: finiteNumber(summary?.blockingFindings, 0),
    ok: summary?.ok !== false,
    exitCode: finiteNumber(summary?.exitCode, summary?.ok === false ? 1 : 0)
  };
}

function normalizeReadiness(readiness) {
  if (!readiness || typeof readiness !== "object") return null;
  const summary = readiness.summary?.readinessGates ?? readiness.summary ?? {};
  const product = readiness.product && typeof readiness.product === "object" ? readiness.product : {};
  const diagnostics = readiness.diagnostics && typeof readiness.diagnostics === "object" ? readiness.diagnostics : {};
  const ok = firstBoolean(
    readiness.ok,
    readiness.ready,
    readiness.localReady,
    readiness.completeReady,
    summary.ok,
    summary.ready,
    summary.localReady,
    summary.completeReady,
    product.ready
  );
  const level = stringOrNull(readiness.readinessLevel ?? summary.readinessLevel ?? readiness.level ?? summary.level)
    ?? (typeof product.ready === "boolean" ? product.ready ? "product-ready" : "product-blocked" : null);
  return {
    kind: stringOrNull(readiness.kind),
    level,
    ok,
    blocked: firstFiniteNumber(
      readiness.blocked,
      summary.blocked,
      Array.isArray(product.blockers) ? product.blockers.length : undefined,
      diagnostics.blocking
    ),
    warnings: firstFiniteNumber(readiness.warnings, summary.warnings, diagnostics.warnings),
    strict: firstBoolean(readiness.strict, summary.strict, readiness.ci?.localStrict)
  };
}

function summarizePlan(items, unsupportedFindings, filteredFindings, readiness, selectedPlanClasses) {
  const highRisk = items.filter((item) => item.risk === "high").length;
  const mediumRisk = items.filter((item) => item.risk === "medium").length;
  const lowRisk = items.filter((item) => item.risk === "low").length;
  const requiresApproval = items.filter((item) => item.requiresApproval).length;
  const blocked = items.filter((item) => Boolean(item.blockedReason)).length;
  const readinessBlocked = Boolean(readiness && (readiness.ok === false || Number(readiness.blocked ?? 0) > 0));
  return {
    total: items.length,
    highRisk,
    mediumRisk,
    lowRisk,
    requiresApproval,
    blocked,
    unsupportedFindings,
    filteredFindings,
    selectedPlanClasses,
    readinessBlocked,
    applySupported: false,
    hasPlan: items.length > 0
  };
}

function normalizePlanArguments(readinessOrOptions, options) {
  if (options !== undefined) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("Optimization plan options must be an object when supplied.");
    }
    return { readiness: readinessOrOptions, only: options.only };
  }
  if (readinessOrOptions && typeof readinessOrOptions === "object" && !Array.isArray(readinessOrOptions)
    && (Object.prototype.hasOwnProperty.call(readinessOrOptions, "only")
      || Object.prototype.hasOwnProperty.call(readinessOrOptions, "readiness"))) {
    return {
      readiness: readinessOrOptions.readiness ?? null,
      only: readinessOrOptions.only
    };
  }
  return { readiness: readinessOrOptions, only: undefined };
}

function normalizeOnly(value) {
  if (value === undefined || value === null) return null;
  const source = typeof value === "string"
    ? value.split(",").map((item) => item.trim()).filter(Boolean)
    : Array.isArray(value) ? value : null;
  if (!source) {
    throw new TypeError("Optimization only filter must be a string or an array of strings.");
  }
  if (typeof value === "string" && !source.length) {
    throw new TypeError("Optimization only filter must name at least one plan class.");
  }
  if (source.some((item) => typeof item !== "string" || !item.trim())) {
    throw new TypeError("Optimization only filter entries must be non-empty strings.");
  }
  const requested = new Set(source.map((item) => item.trim()));
  const unknown = [...requested].filter((item) => !DOCTOR_PLAN_CLASSES.includes(item)).sort(compareStrings);
  if (unknown.length) {
    throw new TypeError(`Unknown optimization plan class: ${unknown.join(", ")}. Supported classes: ${DOCTOR_PLAN_CLASSES.join(", ")}.`);
  }
  return DOCTOR_PLAN_CLASSES.filter((planClass) => requested.has(planClass));
}

function isApprovalRequiredPath(file) {
  return file === ".github/workflows" || file.startsWith(".github/workflows/");
}

function firstBoolean(...values) {
  return values.find((value) => typeof value === "boolean") ?? null;
}

function firstFiniteNumber(...values) {
  const value = values.find((item) => Number.isFinite(Number(item)));
  return value === undefined ? null : Number(value);
}

function finiteNumber(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function stringOrNull(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function uniqueSorted(values) {
  return [...new Set(values.filter((value) => value !== undefined && value !== null).map(compactText).filter(Boolean))].sort(compareStrings);
}

function compareStrings(left, right) {
  const a = String(left ?? "");
  const b = String(right ?? "");
  return a < b ? -1 : a > b ? 1 : 0;
}

function compactText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function display(value) {
  return value === null || value === undefined || value === "" ? "not supplied" : value;
}

function displayBoolean(value) {
  return value === null ? "not supplied" : value ? "yes" : "no";
}

function code(value) {
  return `\`${String(value ?? "").replace(/`/g, "'")}\``;
}

async function writeReport(root, out, report) {
  const outputPath = path.resolve(root, String(out));
  if (path.extname(outputPath).toLowerCase() === ".json") {
    await writeJsonFile(outputPath, report);
    return;
  }
  await writeTextFile(outputPath, report.markdown);
}

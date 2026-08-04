import path from "node:path";
import { writeJsonFile, writeTextFile } from "./fs-utils.js";
import { lintProject } from "./lint.js";
import { loadProject } from "./project.js";
import { scanRepository } from "./scan.js";
import { verifyProject } from "./verify.js";
import { packageManagerFromLockfile, parsePackageCommand } from "./package-command.js";

export const DOCTOR_CATEGORIES = Object.freeze([
  "contract/schema",
  "command-doc drift",
  "validation",
  "adapters",
  "boundaries",
  "structure",
  "agent usability"
]);

export const DOCTOR_PLAN_CLASSES = Object.freeze([
  "commands",
  "docs",
  "contract",
  "adapters",
  "validation",
  "boundaries"
]);

const SEVERITY_ORDER = Object.freeze({ error: 0, warning: 1, info: 2 });
export async function doctorProject(root, options = {}) {
  const resolvedRoot = path.resolve(root);
  const [scanResult, projectResult, lintResult, verificationResult] = await Promise.allSettled([
    scanRepository(resolvedRoot),
    loadProject(resolvedRoot),
    lintProject(resolvedRoot),
    verifyProject(resolvedRoot, { dryRun: true })
  ]);

  const report = buildDoctorReport({
    root: resolvedRoot,
    strict: Boolean(options.strict || options.ci),
    scan: fulfilledValue(scanResult),
    scanError: rejectedMessage(scanResult),
    project: fulfilledValue(projectResult),
    projectError: rejectedMessage(projectResult),
    lintDiagnostics: fulfilledValue(lintResult) ?? [],
    lintError: rejectedMessage(lintResult),
    verification: fulfilledValue(verificationResult),
    verificationError: rejectedMessage(verificationResult)
  });

  if (options.out) await writeReport(resolvedRoot, options.out, report);
  return report;
}

export function buildDoctorReport(input = {}) {
  const root = String(input.root ?? input.scan?.root ?? ".");
  const facts = buildDoctorFacts(input);
  const findings = buildDoctorFindings(input);
  const summary = summarizeDoctorFindings(findings, Boolean(input.strict));
  const report = {
    schemaVersion: "0.2.0",
    kind: "agent-ready-doctor",
    root,
    facts,
    findings,
    summary
  };
  return { ...report, markdown: renderDoctorMarkdown(report) };
}

export function renderDoctorMarkdown(report) {
  const lines = [
    "# Agent-Ready Doctor",
    "",
    `- Root: ${code(report.root)}`,
    `- Status: ${report.summary.ok ? "ready" : "blocked"}`,
    `- Strict mode: ${report.summary.strict ? "enabled" : "disabled"}`,
    `- Exit decision: ${report.summary.exitCode}`,
    `- Findings: ${report.summary.total} (${report.summary.errors} errors, ${report.summary.warnings} warnings, ${report.summary.infos} info)`,
    "",
    "## Repository Facts",
    "",
    `- Repository type: ${code(display(report.facts.repositoryType))}`,
    `- Package manager: ${code(display(report.facts.packageManager))}`,
    `- Package manager source: ${code(display(report.facts.packageManagerSource))}`,
    `- Lockfile: ${code(display(report.facts.lockfile))}`,
    `- Contract present: ${yesNo(report.facts.contractPresent)}`,
    `- Contract loaded: ${yesNo(report.facts.contractLoaded)}`,
    `- README: ${code(display(report.facts.readme))}`,
    `- Files scanned: ${report.facts.filesScanned}`,
    `- Validation commands planned: ${report.facts.validationCommands.length}`,
    "",
    "## Category Summary",
    "",
    "| Category | Findings |",
    "| --- | ---: |",
    ...DOCTOR_CATEGORIES.map((category) => `| ${escapeTable(category)} | ${report.summary.categories[category]} |`),
    "",
    "## Findings",
    ""
  ];

  if (!report.findings.length) {
    lines.push("No findings.", "");
    return `${lines.join("\n")}\n`;
  }

  for (const finding of report.findings) {
    lines.push(
      `### ${finding.severity.toUpperCase()}: ${finding.id}`,
      "",
      `- Category: ${finding.category}`,
      `- Subject: ${code(finding.subject)}`,
      `- Plan class: ${finding.planClass}`,
      "- Evidence:"
    );
    for (const evidence of finding.evidence) lines.push(`  - ${evidence}`);
    lines.push(`- Recommendation: ${finding.recommendation}`, "");
  }
  return `${lines.join("\n")}\n`;
}

function buildDoctorFacts(input) {
  const scan = input.scan ?? null;
  const project = isObject(input.project) ? input.project : null;
  const validationCommands = Array.isArray(input.verification?.results)
    ? input.verification.results
      .filter((item) => typeof item?.id === "string" && typeof item?.command === "string")
      .map((item) => ({ id: item.id, command: item.command }))
      .sort(compareCommandItems)
    : [];
  const existingAgentFiles = stringArray(scan?.existingAgentFiles);
  const enabledAdapters = stringArray(project?.agentSupport?.adapters);

  return {
    repositoryType: stringOrNull(scan?.repoType),
    packageManager: stringOrNull(scan?.packageManager?.name),
    packageManagerSource: stringOrNull(scan?.packageManager?.source),
    lockfile: stringOrNull(scan?.lockfile),
    hasTypeScript: Boolean(scan?.hasTypeScript),
    hasGitHubActions: Boolean(scan?.hasGitHubActions),
    filesScanned: finiteNumber(scan?.filesScanned, 0),
    contractPresent: existingAgentFiles.includes("agent.project.yaml") || Boolean(project),
    contractLoaded: Boolean(project) && !input.projectError,
    readme: stringOrNull(scan?.readme),
    packageScripts: isObject(scan?.packageJson?.scripts) ? Object.keys(scan.packageJson.scripts).sort() : [],
    documentedCommands: uniqueSorted([
      ...stringArray(scan?.readmeCommandHints),
      ...stringArray(scan?.ciCommandHints)
    ]),
    generatedPathHints: stringArray(scan?.generatedPathHints),
    existingAgentFiles,
    enabledAdapters,
    validationCommands
  };
}

function buildDoctorFindings(input) {
  const findings = lintFindings(input.lintDiagnostics);
  const scan = input.scan ?? null;
  const project = isObject(input.project) ? input.project : null;

  if (input.scanError) {
    findings.push(createFinding(
      "doctor.scan.failed",
      "error",
      "structure",
      String(input.root ?? "repository"),
      [input.scanError],
      "Repair the repository read error, then rerun the doctor before planning changes.",
      "contract"
    ));
  }
  if (input.projectError) {
    findings.push(createFinding(
      "project.load.failed",
      "error",
      "contract/schema",
      "agent.project.yaml",
      [input.projectError],
      "Create or repair agent.project.yaml so it can be loaded and validated.",
      "contract"
    ));
  }
  if (input.lintError) {
    findings.push(createFinding(
      "doctor.lint.failed",
      "error",
      "contract/schema",
      "repository lint",
      [input.lintError],
      "Repair the read or parse failure that prevented deterministic lint diagnostics.",
      "contract"
    ));
  }
  if (input.verificationError && !input.projectError) {
    findings.push(createFinding(
      "validation.plan.failed",
      "error",
      "validation",
      "validation.required",
      [input.verificationError],
      "Repair the contract validation plan so a dry run can enumerate commands safely.",
      "validation"
    ));
  }

  if (scan) addStructureFindings(findings, scan);
  if (scan && project) {
    addPackageManagerFindings(findings, scan, project);
    addCommandFindings(findings, scan, project);
    addValidationFindings(findings, scan, project, input.verification);
    addBoundaryFindings(findings, scan, project);
  }

  return coalesceAndSortFindings(findings);
}

function lintFindings(diagnostics) {
  if (!Array.isArray(diagnostics)) return [];
  const grouped = new Map();
  for (const diagnostic of diagnostics) {
    const id = typeof diagnostic?.code === "string" && diagnostic.code.trim()
      ? diagnostic.code.trim()
      : "doctor.lint.unknown";
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(diagnostic);
  }

  return [...grouped.keys()].sort().map((id) => {
    const items = grouped.get(id);
    const meta = classifyLintFinding(id);
    return createFinding(
      id,
      highestSeverity(items.map((item) => item?.severity)),
      meta.category,
      meta.subject,
      items.map((item) => item?.message ?? `Lint diagnostic: ${id}`),
      meta.recommendation,
      meta.planClass
    );
  });
}

function classifyLintFinding(id) {
  if (id === "command.drift") {
    return findingMeta("command-doc drift", "documented commands", "Synchronize documented commands with package scripts and the project contract.", "docs");
  }
  if (id.startsWith("command.")) {
    return findingMeta("command-doc drift", "agent.project.yaml#commands", "Synchronize contract commands with executable package scripts.", "commands");
  }
  if (id.startsWith("validation.")) {
    return findingMeta("validation", "validation.required", "Define valid, deterministic validation commands and verify the dry-run plan.", "validation");
  }
  if (id.startsWith("adapter.") || id === "agents.missing" || id.startsWith("agentSupport.adapters")) {
    return findingMeta("adapters", "generated adapters", "Regenerate enabled adapter surfaces from a valid contract, preserving user-owned files.", "adapters");
  }
  if (id === "agents.too_long" || id === "rule.vague" || id.startsWith("agents.minimal") || id.startsWith("agents.rules")) {
    return findingMeta("agent usability", "AGENTS.md", "Make agent instructions concise, concrete, and directly executable.", "docs");
  }
  if (id.startsWith("paths.") || id.startsWith("rules.")) {
    return findingMeta("boundaries", "agent.project.yaml#boundaries", "Repair generated, readonly, sensitive, and path-rule declarations.", "boundaries");
  }
  if (id.startsWith("commands.")) {
    return findingMeta("contract/schema", "agent.project.yaml#commands", "Repair the command contract shape without inventing new repository behavior.", "contract");
  }
  return findingMeta("contract/schema", "agent.project.yaml", "Repair the project contract and rerun lint before broader changes.", "contract");
}

function addStructureFindings(findings, scan) {
  if (!scan.packageJson) {
    findings.push(createFinding(
      "structure.package.missing",
      "warning",
      "structure",
      "package.json",
      ["No package.json was detected by the repository scan."],
      "Add a package manifest for a JS/TS repository, or document that this is intentionally a docs-only repository.",
      "contract"
    ));
  }
  if (!scan.readme) {
    findings.push(createFinding(
      "structure.readme.missing",
      "warning",
      "structure",
      "README.md",
      ["No repository README was detected by the repository scan."],
      "Add a concise README with install, validation, and project-purpose facts.",
      "docs"
    ));
  }
}

function addPackageManagerFindings(findings, scan, project) {
  const scannedManager = stringOrNull(scan.packageManager?.name);
  const contractManager = stringOrNull(project.environment?.packageManager);
  const lockfileManager = packageManagerFromLockfile(scan.lockfile);

  if (scannedManager && lockfileManager && scannedManager !== lockfileManager) {
    findings.push(createFinding(
      "command.package-manager.lockfile-drift",
      "warning",
      "command-doc drift",
      scan.lockfile,
      [`Detected package manager ${scannedManager}, but ${scan.lockfile} belongs to ${lockfileManager}.`],
      "Choose one package manager and synchronize package.json, the lockfile, and contract commands.",
      "commands"
    ));
  }
  if (scannedManager && contractManager && scannedManager !== contractManager) {
    findings.push(createFinding(
      "command.package-manager.contract-drift",
      "warning",
      "command-doc drift",
      "agent.project.yaml#environment.packageManager",
      [`Repository scan detected ${scannedManager}, but the contract declares ${contractManager}.`],
      "Synchronize the contract package manager and all generated command prefixes with repository evidence.",
      "contract"
    ));
  }
}

function addCommandFindings(findings, scan, project) {
  if (!isObject(project.commands)) return;
  const scripts = isObject(scan.packageJson?.scripts) ? scan.packageJson.scripts : null;
  const expectedManager = stringOrNull(project.environment?.packageManager) ?? stringOrNull(scan.packageManager?.name);
  const managerEvidence = [];
  const missingScriptEvidence = [];

  for (const [id, command] of Object.entries(project.commands).sort(([left], [right]) => compareStrings(left, right))) {
    if (typeof command !== "string" || !command.trim()) continue;
    const parsed = parsePackageCommand(command);
    if (parsed.manager && expectedManager && parsed.manager !== expectedManager) {
      managerEvidence.push(`Contract command ${JSON.stringify(id)} uses ${parsed.manager}: ${command}`);
    }
    if (scripts && parsed.script && !Object.prototype.hasOwnProperty.call(scripts, parsed.script)) {
      missingScriptEvidence.push(`Contract command ${JSON.stringify(id)} references missing package script ${JSON.stringify(parsed.script)}.`);
    }
  }

  if (managerEvidence.length) {
    findings.push(createFinding(
      "command.package-manager.command-drift",
      "warning",
      "command-doc drift",
      "agent.project.yaml#commands",
      managerEvidence,
      "Use the declared package manager consistently for install and package-script commands.",
      "commands"
    ));
  }
  if (missingScriptEvidence.length) {
    findings.push(createFinding(
      "command.script.missing",
      "error",
      "command-doc drift",
      "agent.project.yaml#commands",
      missingScriptEvidence,
      "Remove stale contract commands or add the intended package scripts, then synchronize documentation.",
      "commands"
    ));
  }
}

function addValidationFindings(findings, scan, project, verification) {
  const plan = Array.isArray(verification?.results) ? verification.results : [];
  if (!plan.length) {
    findings.push(createFinding(
      "validation.plan.empty",
      "warning",
      "validation",
      "validation.required",
      ["The validation dry run produced no commands."],
      "Declare at least one deterministic validation command that exists in the repository.",
      "validation"
    ));
  }

  const hasTestCommand = typeof project.commands?.test === "string" && project.commands.test.trim()
    || plan.some((item) => item?.id === "test" && typeof item?.command === "string" && item.command.trim());
  if (scan.packageJson && !hasTestCommand) {
    findings.push(createFinding(
      "agent.usability.test.missing",
      "warning",
      "agent usability",
      "repository validation",
      ["No test command is exposed through project.commands.test or validation.required."],
      "Expose the repository's smallest reliable test command, or document why no automated test exists.",
      "validation"
    ));
  }
}

function addBoundaryFindings(findings, scan, project) {
  const generated = stringArray(project.paths?.generated);
  const readonly = stringArray(project.paths?.readonly);
  const sensitive = stringArray(project.paths?.sensitive);
  const pathRulePatterns = Array.isArray(project.rules?.pathRules)
    ? project.rules.pathRules.flatMap((rule) => stringArray(rule?.paths))
    : [];
  const generatedProtection = [...generated, ...pathRulePatterns];
  const uncoveredGenerated = stringArray(scan.generatedPathHints)
    .filter((hint) => !generatedProtection.some((pattern) => pathPatternCovers(pattern, hint)));

  if (uncoveredGenerated.length) {
    findings.push(createFinding(
      "boundaries.generated.uncovered",
      "warning",
      "boundaries",
      "agent.project.yaml#paths.generated",
      uncoveredGenerated.map((hint) => `Scanned generated path is not covered by paths.generated: ${hint}`),
      "Add the scanned generated paths, or a reviewed parent pattern, to the generated boundary list.",
      "boundaries"
    ));
  }
  if (scan.packageJson && !readonly.some((pattern) => pathPatternCovers(pattern, "node_modules/**"))) {
    findings.push(createFinding(
      "boundaries.dependencies.unprotected",
      "warning",
      "boundaries",
      "agent.project.yaml#paths.readonly",
      ["node_modules/** is not covered by paths.readonly."],
      "Mark installed dependencies readonly so agents do not edit vendored package content.",
      "boundaries"
    ));
  }
  if (scan.hasGitHubActions && !sensitive.some((pattern) => pathPatternCovers(pattern, ".github/workflows/**"))) {
    findings.push(createFinding(
      "boundaries.workflows.unprotected",
      "warning",
      "boundaries",
      "agent.project.yaml#paths.sensitive",
      ["GitHub Actions workflows exist but .github/workflows/** is not covered by paths.sensitive."],
      "Mark workflow files sensitive so future changes require explicit review and approval.",
      "boundaries"
    ));
  }
  const uncoveredEnvFiles = stringArray(scan.envFiles).filter((file) => !sensitive.some((pattern) => envPatternCovers(pattern, file)));
  if (uncoveredEnvFiles.length) {
    findings.push(createFinding(
      "boundaries.env.unprotected",
      "warning",
      "boundaries",
      "agent.project.yaml#paths.sensitive",
      [`Sensitive environment files are not covered by paths.sensitive: ${uncoveredEnvFiles.join(", ")}.`],
      "Cover root .env* and nested **/.env* files so future reads and changes require explicit review and approval.",
      "boundaries"
    ));
  }
  if (project.agentSupport?.profile !== "minimal" && Array.isArray(project.rules?.prohibitions) && !project.rules.prohibitions.length) {
    findings.push(createFinding(
      "boundaries.prohibitions.empty",
      "warning",
      "boundaries",
      "agent.project.yaml#rules.prohibitions",
      ["rules.prohibitions is empty."],
      "Record the repository's concrete no-write, sensitive-path, and generated-file boundaries.",
      "boundaries"
    ));
  }
}

function summarizeDoctorFindings(findings, strict) {
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.filter((finding) => finding.severity === "warning").length;
  const infos = findings.filter((finding) => finding.severity === "info").length;
  const blockingFindings = errors + (strict ? warnings : 0);
  return {
    total: findings.length,
    errors,
    warnings,
    infos,
    strict,
    blockingFindings,
    shouldExitNonZero: blockingFindings > 0,
    exitCode: blockingFindings > 0 ? 1 : 0,
    ok: blockingFindings === 0,
    categories: Object.fromEntries(DOCTOR_CATEGORIES.map((category) => [
      category,
      findings.filter((finding) => finding.category === category).length
    ]))
  };
}

function coalesceAndSortFindings(findings) {
  const coalesced = new Map();
  const ordered = [...findings].sort((left, right) => {
    return compareStrings(left.id, right.id)
      || compareStrings(left.subject, right.subject)
      || compareStrings(left.evidence.join("\n"), right.evidence.join("\n"));
  });

  for (const finding of ordered) {
    const current = coalesced.get(finding.id);
    if (!current) {
      coalesced.set(finding.id, { ...finding, evidence: [...finding.evidence] });
      continue;
    }
    current.severity = highestSeverity([current.severity, finding.severity]);
    current.evidence = uniqueSorted([...current.evidence, ...finding.evidence]);
  }

  return [...coalesced.values()].sort((left, right) => {
    return SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
      || DOCTOR_CATEGORIES.indexOf(left.category) - DOCTOR_CATEGORIES.indexOf(right.category)
      || compareStrings(left.id, right.id)
      || compareStrings(left.subject, right.subject);
  });
}

function createFinding(id, severity, category, subject, evidence, recommendation, planClass) {
  return {
    id: String(id),
    severity: normalizeSeverity(severity),
    category: DOCTOR_CATEGORIES.includes(category) ? category : "structure",
    subject: compactText(subject || "repository"),
    evidence: uniqueSorted((Array.isArray(evidence) ? evidence : [evidence]).map(compactText).filter(Boolean)),
    recommendation: compactText(recommendation),
    planClass: DOCTOR_PLAN_CLASSES.includes(planClass) ? planClass : "contract"
  };
}

function findingMeta(category, subject, recommendation, planClass) {
  return { category, subject, recommendation, planClass };
}

function pathPatternCovers(pattern, target) {
  const normalizedPattern = normalizeRelativePath(pattern);
  const normalizedTarget = normalizeRelativePath(target);
  if (!normalizedPattern || !normalizedTarget) return false;
  if (["**", "**/*"].includes(normalizedPattern) || normalizedPattern === normalizedTarget) return true;
  const patternBase = normalizedPattern.replace(/\/\*\*$/, "");
  const targetBase = normalizedTarget.replace(/\/\*\*$/, "");
  return normalizedPattern.endsWith("/**")
    && (targetBase === patternBase || targetBase.startsWith(`${patternBase}/`));
}

function envPatternCovers(pattern, target) {
  const normalizedPattern = normalizeRelativePath(pattern);
  const normalizedTarget = normalizeRelativePath(target);
  if (normalizedPattern === normalizedTarget || normalizedPattern === "**/.env*") return true;
  return normalizedPattern === ".env*" && !normalizedTarget.includes("/") && /^\.env(?:\.|$)/.test(normalizedTarget);
}

function normalizeRelativePath(value) {
  return typeof value === "string" ? value.trim().replace(/\\/g, "/").replace(/^\.\//, "") : "";
}

function highestSeverity(values) {
  return values.map(normalizeSeverity).sort((left, right) => SEVERITY_ORDER[left] - SEVERITY_ORDER[right])[0] ?? "info";
}

function normalizeSeverity(value) {
  return value === "error" || value === "warning" ? value : "info";
}

function fulfilledValue(result) {
  return result.status === "fulfilled" ? result.value : null;
}

function rejectedMessage(result) {
  return result.status === "rejected" ? compactText(result.reason?.message ?? result.reason) : null;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringArray(value) {
  return Array.isArray(value) ? uniqueSorted(value.filter((item) => typeof item === "string")) : [];
}

function stringOrNull(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function finiteNumber(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort(compareStrings);
}

function compareCommandItems(left, right) {
  return compareStrings(left.id, right.id) || compareStrings(left.command, right.command);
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
  return value === null || value === undefined || value === "" ? "not detected" : value;
}

function yesNo(value) {
  return value ? "yes" : "no";
}

function code(value) {
  return `\`${String(value ?? "").replace(/`/g, "'")}\``;
}

function escapeTable(value) {
  return String(value ?? "").replace(/\|/g, "\\|");
}

async function writeReport(root, out, report) {
  const outputPath = path.resolve(root, String(out));
  if (path.extname(outputPath).toLowerCase() === ".json") {
    await writeJsonFile(outputPath, report);
    return;
  }
  await writeTextFile(outputPath, report.markdown);
}

import path from "node:path";
import { pathExists, readText } from "./fs-utils.js";
import { packageManagerFromLockfile, parsePackageCommand } from "./package-command.js";
import { parseProjectText } from "./project.js";
import { scanRepository } from "./scan.js";

const VALIDATION_SCRIPTS = ["test", "build", "lint"];
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const FRICTION_ORDER = { low: 0, medium: 1, high: 2 };

export async function auditRepository(rootOrOptions, maybeOptions = {}) {
  const { root, options } = normalizeAuditInput(rootOrOptions, maybeOptions);
  const scan = options.scan ?? await scanRepository(root);
  const evidence = createEvidenceRegistry();
  const confirmed = [];
  const conflicted = [];
  const unknown = [];

  addRepositoryFacts(scan, evidence, confirmed, unknown);
  addPackageManagerFindings(scan, evidence, confirmed, conflicted, unknown);
  addScriptFindings(scan, evidence, confirmed, conflicted, unknown);
  addEntrypointFindings(scan, evidence, confirmed, unknown);
  await addAgentContractFindings(root, scan, evidence, confirmed, conflicted, unknown);
  addObservedGeneratedPaths(scan, evidence, confirmed);

  const topActions = buildTopActions(conflicted, unknown);
  return {
    kind: "agent-ready-repository-audit",
    schemaVersion: "1.0.0",
    root: scan.root ?? root,
    rootName: scan.rootName ?? path.basename(root),
    repositoryType: scan.repoType ?? "unknown",
    filesScanned: scan.filesScanned ?? 0,
    confirmed,
    conflicted,
    unknown,
    evidence: evidence.items,
    topActions
  };
}

export function renderAuditText(report, options = {}) {
  const compact = options.compact === true;
  const lines = [
    `Repository evidence audit: ${report.rootName}`,
    `Type: ${report.repositoryType} | Files scanned: ${report.filesScanned}`,
    ""
  ];
  appendTextSection(lines, "Confirmed", report.confirmed, compact);
  appendTextSection(lines, "Conflicts", report.conflicted, compact);
  appendTextSection(lines, "Unknown", report.unknown, compact);
  appendActionSection(lines, report.topActions, compact);
  if (!compact) appendEvidenceSection(lines, report.evidence);
  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderAuditMarkdown(report, options = {}) {
  const compact = options.compact === true;
  const lines = [
    `# Repository evidence audit: ${escapeMarkdown(report.rootName)}`,
    "",
    `- Repository type: \`${escapeCode(report.repositoryType)}\``,
    `- Files scanned: ${report.filesScanned}`,
    ""
  ];
  appendMarkdownSection(lines, "Confirmed", report.confirmed, compact);
  appendMarkdownSection(lines, "Conflicts", report.conflicted, compact);
  appendMarkdownSection(lines, "Unknown", report.unknown, compact);
  lines.push("## Top actions", "");
  if (report.topActions.length === 0) {
    lines.push("No evidence-backed action is currently required.", "");
  } else {
    const visibleActions = compact ? report.topActions.slice(0, 5) : report.topActions;
    for (const action of visibleActions) {
      lines.push(`${action.rank}. **${escapeMarkdown(action.title)}** (${action.severity} severity, ${action.friction} friction) — ${escapeMarkdown(action.detail)}`);
    }
    if (visibleActions.length < report.topActions.length) {
      lines.push(`- … ${report.topActions.length - visibleActions.length} more; rerun without \`--compact\` for details.`);
    }
    lines.push("");
  }
  if (!compact) {
    lines.push("## Evidence", "");
    if (report.evidence.length === 0) lines.push("No repository evidence was found.", "");
    for (const item of report.evidence) {
      const pointer = item.pointer ? `\`${escapeCode(item.pointer)}\`` : "file";
      lines.push(`- **${item.id}** — \`${escapeCode(item.path)}\` (${item.kind}, ${pointer})`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function normalizeAuditInput(rootOrOptions, maybeOptions) {
  if (typeof rootOrOptions === "string") {
    return { root: path.resolve(rootOrOptions), options: maybeOptions ?? {} };
  }
  const options = rootOrOptions && typeof rootOrOptions === "object" ? rootOrOptions : {};
  const root = path.resolve(options.root ?? options.path ?? process.cwd());
  return { root, options };
}

function addRepositoryFacts(scan, evidence, confirmed, unknown) {
  if (scan.packageJson) {
    const ids = [evidence.add("package-json", "package.json", null, "package manifest")];
    confirmed.push(fact("repository.manifest", "repository", "Package manifest", "package.json", ids));
    if (typeof scan.packageJson.name === "string" && scan.packageJson.name) {
      confirmed.push(fact(
        "repository.name",
        "repository",
        "Package name",
        scan.packageJson.name,
        [evidence.add("package-json", "package.json", "name", scan.packageJson.name)]
      ));
    }
  } else {
    unknown.push(unknownFinding(
      "repository.manifest.missing",
      "repository",
      "medium",
      "No package.json was found, so JavaScript/TypeScript commands cannot be verified.",
      [],
      "Add or identify the repository's native manifest before generating a contract."
    ));
  }

  if (scan.existingAgentFiles?.length > 0) {
    const ids = scan.existingAgentFiles.map((file) => evidence.add("agent-file", file, null, "agent-facing file"));
    confirmed.push(fact("agent.files", "agent", "Agent-facing files", [...scan.existingAgentFiles], ids));
  }
}

function addPackageManagerFindings(scan, evidence, confirmed, conflicted, unknown) {
  const declaredValue = typeof scan.packageJson?.packageManager === "string" ? scan.packageJson.packageManager : null;
  const declaredManager = declaredValue ? declaredValue.split("@")[0] : null;
  const declaredEvidence = declaredValue
    ? [evidence.add("package-json", "package.json", "packageManager", declaredValue)]
    : [];
  const lockfiles = Array.isArray(scan.lockfiles) ? scan.lockfiles : scan.lockfile ? [scan.lockfile] : [];
  const lockEvidence = lockfiles.map((file) => ({
    file,
    manager: packageManagerFromLockfile(file),
    id: evidence.add("lockfile", file, null, packageManagerFromLockfile(file))
  })).filter((item) => item.manager);
  const lockManagers = [...new Set(lockEvidence.map((item) => item.manager))];
  const allEvidenceIds = [...declaredEvidence, ...lockEvidence.map((item) => item.id)];

  if (lockManagers.length > 1) {
    conflicted.push(conflictFinding(
      "package-manager.multiple-lockfiles",
      "package-manager",
      "high",
      `Multiple package-manager lockfiles were found: ${lockEvidence.map((item) => item.file).join(", ")}.`,
      allEvidenceIds,
      "Keep the lockfile for the selected package manager and remove stale lockfiles."
    ));
    return;
  }

  const lockManager = lockManagers[0] ?? null;
  if (declaredManager && lockManager && declaredManager !== lockManager) {
    conflicted.push(conflictFinding(
      "package-manager.declaration-lockfile",
      "package-manager",
      "high",
      `package.json declares ${declaredManager}, but ${lockEvidence[0].file} indicates ${lockManager}.`,
      allEvidenceIds,
      "Align package.json#packageManager with the repository lockfile."
    ));
    return;
  }

  const manager = declaredManager ?? lockManager;
  if (manager) {
    confirmed.push(fact("package-manager.selected", "package-manager", "Package manager", manager, allEvidenceIds));
  } else {
    unknown.push(unknownFinding(
      "package-manager.unknown",
      "package-manager",
      "high",
      "No package-manager declaration or lockfile was found; a default package manager was not inferred.",
      [],
      "Declare packageManager in package.json or commit the intended lockfile."
    ));
  }
}

function addScriptFindings(scan, evidence, confirmed, conflicted, unknown) {
  const scripts = isObject(scan.packageJson?.scripts) ? scan.packageJson.scripts : {};
  const hints = [
    ...(scan.readmeCommandEvidence ?? []).map((item) => ({ ...item, kind: "readme-command" })),
    ...(scan.ciCommandEvidence ?? []).map((item) => ({ ...item, kind: "ci-command" })),
    ...(scan.agentCommandEvidence ?? []).map((item) => ({ ...item, kind: "agent-command" }))
  ];
  const hintScripts = new Map();
  for (const hint of hints) {
    const evidenceId = evidence.add(hint.kind, hint.path, null, hint.command);
    const parsed = parsePackageCommand(hint.command);
    if (!parsed.script) continue;
    const current = hintScripts.get(parsed.script) ?? [];
    current.push(evidenceId);
    hintScripts.set(parsed.script, current);
  }

  for (const name of Object.keys(scripts).sort()) {
    const value = scripts[name];
    if (typeof value !== "string") continue;
    const packageEvidence = evidence.add("package-script", "package.json", `scripts.${name}`, value);
    confirmed.push(fact(
      `script.${name}`,
      "command",
      `Package script: ${name}`,
      value,
      [packageEvidence, ...(hintScripts.get(name) ?? [])]
    ));
  }

  const undeclared = [...hintScripts.entries()]
    .filter(([script]) => !Object.hasOwn(scripts, script))
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [script, evidenceIds] of undeclared) {
    conflicted.push(conflictFinding(
      `script.${script}.undeclared`,
      "command",
      "high",
      `Repository documentation or CI invokes package script "${script}", but package.json does not declare it.`,
      evidenceIds,
      `Add the "${script}" script or update every stale command reference.`
    ));
  }

  for (const name of VALIDATION_SCRIPTS) {
    if (typeof scripts[name] === "string") continue;
    unknown.push(unknownFinding(
      `script.${name}.unknown`,
      "command",
      name === "test" ? "medium" : "low",
      `No native ${name} script is declared in package.json.`,
      scan.packageJson ? [evidence.add("package-json", "package.json", "scripts", "script absent")] : [],
      `Confirm whether ${name} validation exists; do not generate a command until it is declared.`
    ));
  }
}

function addEntrypointFindings(scan, evidence, confirmed, unknown) {
  const manifest = scan.packageJson;
  if (!manifest) return;
  const entrypoints = [];
  for (const key of ["bin", "main", "module", "exports"]) {
    if (manifest[key] === undefined || manifest[key] === null) continue;
    const value = cloneJsonValue(manifest[key]);
    entrypoints.push({ key, value, evidenceId: evidence.add("package-entrypoint", "package.json", key, value) });
  }
  if (entrypoints.length > 0) {
    confirmed.push(fact(
      "repository.entrypoints",
      "entrypoint",
      "Declared entrypoints",
      Object.fromEntries(entrypoints.map((item) => [item.key, item.value])),
      entrypoints.map((item) => item.evidenceId)
    ));
  } else {
    unknown.push(unknownFinding(
      "repository.entrypoint.unknown",
      "entrypoint",
      "low",
      "package.json does not declare bin, main, module, or exports entrypoints.",
      [evidence.add("package-json", "package.json", null, "entrypoint fields absent")],
      "Confirm the intended entrypoint before adding it to an agent contract."
    ));
  }
}

async function addAgentContractFindings(root, scan, evidence, confirmed, conflicted, unknown) {
  const contractPath = "agent.project.yaml";
  if (!scan.existingAgentFiles?.includes(contractPath) && !pathExists(path.join(root, contractPath))) {
    unknown.push(unknownFinding(
      "agent.contract.unknown",
      "agent",
      "medium",
      "No structured agent.project.yaml contract was found, so declared path boundaries cannot be verified.",
      [],
      "Review the audit, then initialize a structured contract without guessing unknown facts."
    ));
    return;
  }

  const contractEvidence = evidence.add("agent-contract", contractPath, null, "structured agent contract");
  let project;
  try {
    project = parseProjectText(await readText(path.join(root, contractPath)));
  } catch (error) {
    conflicted.push(conflictFinding(
      "agent.contract.invalid",
      "agent",
      "high",
      `agent.project.yaml could not be parsed: ${error.message}`,
      [contractEvidence],
      "Repair the structured contract before regenerating agent-facing files."
    ));
    return;
  }

  for (const kind of ["generated", "readonly", "sensitive"]) {
    const values = Array.isArray(project?.paths?.[kind])
      ? project.paths[kind].filter((item) => typeof item === "string")
      : [];
    if (values.length === 0) continue;
    const ids = values.map((value, index) => evidence.add(
      "agent-contract-boundary",
      contractPath,
      `paths.${kind}[${index}]`,
      value
    ));
    confirmed.push(fact(`boundary.${kind}`, "boundary", `${capitalize(kind)} paths`, values, ids));
  }
}

function addObservedGeneratedPaths(scan, evidence, confirmed) {
  for (const item of scan.generatedPathEvidence ?? []) {
    const ids = item.examples.map((file) => evidence.add("repository-path", file, null, `supports ${item.pattern}`));
    confirmed.push(fact(
      `repository.generated-directory.${slug(item.pattern)}`,
      "repository",
      "Observed generated directory",
      item.pattern,
      ids
    ));
  }
}

function buildTopActions(conflicted, unknown) {
  const conflictedScripts = new Set(conflicted
    .map((item) => item.id.match(/^script\.([^.]+)\.undeclared$/)?.[1])
    .filter(Boolean));
  const actions = [
    ...conflicted.map((item) => ({
      id: `action.${item.id}`,
      severity: item.severity,
      friction: remediationFriction(item.id),
      title: actionTitle(item.id),
      detail: item.remediation,
      relatedIds: [item.id],
      evidenceIds: item.evidenceIds
    })),
    ...unknown.filter((item) => {
      const script = item.id.match(/^script\.([^.]+)\.unknown$/)?.[1];
      return !script || !conflictedScripts.has(script);
    }).map((item) => ({
      id: `action.${item.id}`,
      severity: item.severity,
      friction: remediationFriction(item.id),
      title: actionTitle(item.id),
      detail: item.remediation,
      relatedIds: [item.id],
      evidenceIds: item.evidenceIds
    }))
  ];
  actions.sort((left, right) =>
    SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    || FRICTION_ORDER[left.friction] - FRICTION_ORDER[right.friction]
    || left.id.localeCompare(right.id));
  return actions.slice(0, 8).map((item, index) => ({ rank: index + 1, ...item }));
}

function remediationFriction(id) {
  if (id.includes("declaration-lockfile") || id.includes("multiple-lockfiles") || id.includes("undeclared")) return "low";
  if (id.includes("script.") || id.includes("entrypoint")) return "medium";
  return "low";
}

function actionTitle(id) {
  if (id === "package-manager.multiple-lockfiles") return "Resolve competing lockfiles";
  if (id === "package-manager.declaration-lockfile") return "Align the package-manager declaration";
  if (id === "package-manager.unknown") return "Declare the package manager";
  if (id === "agent.contract.invalid") return "Repair the structured agent contract";
  if (id === "agent.contract.unknown") return "Review and initialize an agent contract";
  if (id.includes(".undeclared")) return "Repair a stale documented command";
  if (id.startsWith("script.")) return "Confirm a missing validation command";
  if (id.includes("entrypoint")) return "Confirm the repository entrypoint";
  if (id.includes("manifest")) return "Identify the native project manifest";
  return "Resolve an evidence gap";
}

function createEvidenceRegistry() {
  const items = [];
  const byKey = new Map();
  return {
    items,
    add(kind, evidencePath, pointer, value) {
      const normalizedPath = normalizeRelativePath(evidencePath);
      const normalizedPointer = pointer || null;
      const normalizedValue = cloneJsonValue(value);
      const key = JSON.stringify([kind, normalizedPath, normalizedPointer, normalizedValue]);
      if (byKey.has(key)) return byKey.get(key);
      const base = `evidence.${slug(kind)}.${slug(normalizedPath)}${normalizedPointer ? `.${slug(normalizedPointer)}` : ""}`;
      let id = base;
      let suffix = 2;
      while (items.some((item) => item.id === id)) {
        id = `${base}.${suffix}`;
        suffix += 1;
      }
      const item = { id, kind, path: normalizedPath };
      if (normalizedPointer) item.pointer = normalizedPointer;
      if (normalizedValue !== undefined) item.value = normalizedValue;
      items.push(item);
      byKey.set(key, id);
      return id;
    }
  };
}

function fact(id, category, label, value, evidenceIds) {
  return { id, category, label, value: cloneJsonValue(value), evidenceIds };
}

function conflictFinding(id, category, severity, message, evidenceIds, remediation) {
  return { id, category, severity, message, evidenceIds, remediation };
}

function unknownFinding(id, category, severity, message, evidenceIds, remediation) {
  return { id, category, severity, message, evidenceIds, remediation };
}

function appendTextSection(lines, title, items, compact) {
  lines.push(`${title} (${items.length})`);
  if (items.length === 0) lines.push("- None");
  const visible = compact ? items.slice(0, 5) : items;
  for (const item of visible) {
    const description = item.label ? `${item.label}: ${displayValue(item.value)}` : item.message;
    lines.push(`- ${description}${compact ? "" : evidenceSuffix(item.evidenceIds)}`);
  }
  if (visible.length < items.length) lines.push(`- ... ${items.length - visible.length} more; rerun without --compact for details.`);
  lines.push("");
}

function appendActionSection(lines, actions, compact) {
  lines.push(`Top actions (${actions.length})`);
  if (actions.length === 0) lines.push("- None");
  const visible = compact ? actions.slice(0, 5) : actions;
  for (const action of visible) {
    lines.push(`${action.rank}. [${action.severity}/${action.friction} friction] ${action.title}: ${action.detail}${compact ? "" : evidenceSuffix(action.evidenceIds)}`);
  }
  if (visible.length < actions.length) lines.push(`- ... ${actions.length - visible.length} more; rerun without --compact for details.`);
  lines.push("");
}

function appendEvidenceSection(lines, items) {
  lines.push(`Evidence (${items.length})`);
  if (items.length === 0) lines.push("- None");
  for (const item of items) {
    lines.push(`- ${item.id}: ${item.path}${item.pointer ? `#${item.pointer}` : ""} (${item.kind})`);
  }
  lines.push("");
}

function appendMarkdownSection(lines, title, items, compact) {
  lines.push(`## ${title}`, "");
  if (items.length === 0) lines.push("None.", "");
  const visible = compact ? items.slice(0, 5) : items;
  for (const item of visible) {
    const description = item.label
      ? `**${escapeMarkdown(item.label)}:** ${escapeMarkdown(displayValue(item.value))}`
      : escapeMarkdown(item.message);
    lines.push(`- ${description}${compact ? "" : escapeMarkdown(evidenceSuffix(item.evidenceIds))}`);
  }
  if (visible.length < items.length) lines.push(`- … ${items.length - visible.length} more; rerun without \`--compact\` for details.`);
  if (items.length > 0) lines.push("");
}

function evidenceSuffix(ids) {
  return ids?.length ? ` [evidence: ${ids.join(", ")}]` : "";
}

function displayValue(value) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function normalizeRelativePath(value) {
  return String(value ?? "unknown").replaceAll("\\", "/").replace(/^\.\//, "");
}

function cloneJsonValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function slug(value) {
  return String(value ?? "unknown")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "unknown";
}

function capitalize(value) {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function escapeMarkdown(value) {
  return String(value).replace(/([\\`*_{}[\]()#+\-.!|>])/g, "\\$1");
}

function escapeCode(value) {
  return String(value).replaceAll("`", "\\`");
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

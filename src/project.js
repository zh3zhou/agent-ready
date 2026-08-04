import path from "node:path";
import { PROJECT_FILE, pathExists, readText, writeJsonFile } from "./fs-utils.js";
import { parseStructuredText } from "./structured-config.js";

export const ADAPTERS = ["agents", "claude", "gemini", "copilot", "cline", "aider"];
export const GENERATION_PROFILES = ["minimal", "complete"];

const LEGACY_LAB_CONFIG_KEYS = ["suite", "path", "goldenTraces", "agentTraces"];

export function parseProjectText(text) {
  return parseStructuredText(text, PROJECT_FILE);
}

export async function loadProject(root) {
  const filePath = path.join(root, PROJECT_FILE);
  if (!pathExists(filePath)) {
    throw new Error(`Missing ${PROJECT_FILE}. Run "agent-ready init" first.`);
  }
  return parseProjectText(await readText(filePath));
}

export async function saveProject(root, project) {
  await writeJsonFile(path.join(root, PROJECT_FILE), project);
}

export function validateProject(project) {
  const diagnostics = [];
  if (!isObject(project)) {
    return [{ severity: "error", code: "project.invalid", message: "Project contract is not an object." }];
  }
  diagnostics.push(...validateRequiredString(project, "schemaVersion", "project.schemaVersion", "schemaVersion"));
  if (!isObject(project.project)) {
    diagnostics.push(error("project.section.invalid", "project section is required and must be an object."));
  } else {
    diagnostics.push(...validateRequiredString(project.project, "name", "project.name"));
    diagnostics.push(...validateRequiredString(project.project, "type", "project.type"));
    diagnostics.push(...validateRequiredString(project.project, "summary", "project.summary"));
    for (const field of ["name", "type", "summary", "primaryLanguage"]) {
      if (project.project[field] !== undefined && !isSafeInlineContractString(project.project[field])) {
        diagnostics.push(error(`project.${field}.unsafe`, `project.${field} must be a safe single-line string.`));
      }
    }
    if (project.project.entrypoints !== undefined && (
      !Array.isArray(project.project.entrypoints)
      || project.project.entrypoints.some((entrypoint) => !isSafeRepositoryEntrypoint(entrypoint))
    )) {
      diagnostics.push(error(
        "project.entrypoints.invalid",
        "project.entrypoints must contain safe, non-empty repository-relative paths without control characters, backticks, or parent traversal."
      ));
    }
  }
  diagnostics.push(...validateEnvironment(project.environment));
  diagnostics.push(...validateCommands(project.commands));
  diagnostics.push(...validateRequiredCommands(project.validation));
  diagnostics.push(...validatePaths(project.paths));
  diagnostics.push(...validateRules(project.rules));
  diagnostics.push(...validateAgentSupport(project.agentSupport));
  diagnostics.push(...validateAgentRuntime(project.agentRuntime));
  diagnostics.push(...validateEvals(project.evals));
  diagnostics.push(...validateAcceptedRisks(project.qualityGates?.acceptedRisks));
  return diagnostics;
}

function validateEnvironment(environment) {
  if (!isObject(environment)) {
    return [error("environment.invalid", "environment section is required and must be an object.")];
  }
  const diagnostics = validateRequiredString(environment, "packageManager", "environment.packageManager");
  if (environment.runtime !== undefined && !isObject(environment.runtime)) {
    diagnostics.push(error("environment.runtime.invalid", "environment.runtime must be an object when present."));
  } else if (environment.runtime?.node !== undefined && typeof environment.runtime.node !== "string") {
    diagnostics.push(error("environment.runtime.node.invalid", "environment.runtime.node must be a string when present."));
  }
  return diagnostics;
}

function validateCommands(commands) {
  if (!isObject(commands)) {
    return [error("commands.invalid", "commands section is required and must be an object.")];
  }
  const diagnostics = [];
  for (const [id, command] of Object.entries(commands)) {
    if (command !== null && (typeof command !== "string" || !isSafeInlineContractString(command))) {
      diagnostics.push(error("commands.command.invalid", `commands.${id} must be a safe single-line string or null.`));
    }
  }
  return diagnostics;
}

function validateRequiredString(object, key, codePrefix, label = codePrefix) {
  const value = object[key];
  if (value === undefined || value === null || value === "") {
    return [error(`${codePrefix}.missing`, `${label} is required.`)];
  }
  if (typeof value !== "string") {
    return [error(`${codePrefix}.invalid`, `${label} must be a string.`)];
  }
  if (!value.trim()) {
    return [error(`${codePrefix}.missing`, `${label} is required.`)];
  }
  return [];
}

function validateRequiredCommands(validation) {
  if (validation === undefined) return [];
  if (!isObject(validation)) {
    return [error("validation.invalid", "validation must be an object when present.")];
  }
  if (validation.required === undefined) return [];
  if (!Array.isArray(validation.required)) {
    return [error("validation.required.invalid", "validation.required must be an array when present.")];
  }
  const diagnostics = [];
  const ids = new Set();
  validation.required.forEach((item, index) => {
    const prefix = `validation.required[${index}]`;
    if (!isObject(item)) {
      diagnostics.push(error("validation.required.item.invalid", `${prefix} must be an object.`));
      return;
    }
    diagnostics.push(...validateRequiredString(item, "id", "validation.required.id", `${prefix}.id`));
    diagnostics.push(...validateRequiredString(item, "command", "validation.required.command", `${prefix}.command`));
    if (typeof item.id === "string" && !isSafeInlineContractString(item.id)) {
      diagnostics.push(error("validation.required.id.unsafe", `${prefix}.id must be a safe single-line string.`));
    }
    if (typeof item.command === "string" && !isSafeInlineContractString(item.command)) {
      diagnostics.push(error("validation.required.command.unsafe", `${prefix}.command must be a safe single-line string.`));
    }
    if (typeof item.id === "string" && item.id.trim()) {
      if (ids.has(item.id)) diagnostics.push(error("validation.required.id.duplicate", `validation.required id must be unique: ${item.id}.`));
      ids.add(item.id);
    }
  });
  return diagnostics;
}

function validateRules(rules) {
  if (!isObject(rules)) {
    return [error("rules.invalid", "rules section is required and must be an object.")];
  }
  const diagnostics = [];
  for (const key of ["facts", "prohibitions"]) {
    if (!Array.isArray(rules[key]) || rules[key].some((item) => !isSafeInlineContractString(item))) {
      diagnostics.push(error(`rules.${key}.invalid`, `rules.${key} must be an array of safe single-line strings.`));
    }
  }
  if (!Array.isArray(rules.pathRules)) {
    diagnostics.push(error("rules.pathRules.invalid", "rules.pathRules must be an array."));
  } else {
    rules.pathRules.forEach((item, index) => {
      if (!isObject(item)) {
        diagnostics.push(error("rules.pathRules.item.invalid", `rules.pathRules[${index}] must be an object.`));
        return;
      }
      if (!Array.isArray(item.paths) || item.paths.some((entry) => !isSafeInlineContractString(entry))) {
        diagnostics.push(error("rules.pathRules.paths.invalid", `rules.pathRules[${index}].paths must be an array of safe single-line strings.`));
      }
      diagnostics.push(...validateRequiredString(item, "guidance", "rules.pathRules.guidance", `rules.pathRules[${index}].guidance`));
      if (typeof item.guidance === "string" && !isSafeInlineContractString(item.guidance)) {
        diagnostics.push(error("rules.pathRules.guidance.unsafe", `rules.pathRules[${index}].guidance must be a safe single-line string.`));
      }
    });
  }
  return diagnostics;
}

function validatePaths(paths) {
  if (!isObject(paths)) {
    return [error("paths.invalid", "paths section is required and must be an object.")];
  }
  const diagnostics = [];
  for (const key of ["generated", "readonly", "sensitive"]) {
    const value = paths[key];
    if (!Array.isArray(value) || value.some((item) => !isSafeInlineContractString(item))) {
      diagnostics.push(error(`paths.${key}.invalid`, `paths.${key} must be an array of safe single-line strings.`));
    }
  }
  return diagnostics;
}

function validateAgentSupport(agentSupport) {
  if (!isObject(agentSupport)) {
    return [error("agentSupport.invalid", "agentSupport section is required and must be an object.")];
  }
  const diagnostics = validateRequiredString(agentSupport, "defaultMode", "agentSupport.defaultMode");
  if (agentSupport.profile !== undefined && !GENERATION_PROFILES.includes(agentSupport.profile)) {
    diagnostics.push(error(
      "agentSupport.profile.invalid",
      'agentSupport.profile must be either "minimal" or "complete" when present.'
    ));
  }
  if (agentSupport.agentsOwnership !== undefined && !["managed", "user"].includes(agentSupport.agentsOwnership)) {
    diagnostics.push(error(
      "agentSupport.agentsOwnership.invalid",
      'agentSupport.agentsOwnership must be either "managed" or "user" when present.'
    ));
  }
  const adapters = agentSupport.adapters;
  if (adapters === undefined || adapters === null) {
    diagnostics.push(warn("agentSupport.adapters.missing", "No adapter targets configured."));
    return diagnostics;
  }
  if (!Array.isArray(adapters) || adapters.some((adapter) => typeof adapter !== "string")) {
    diagnostics.push(error("agentSupport.adapters.invalid", "agentSupport.adapters must be an array of strings."));
    return diagnostics;
  }
  if (!adapters.length) {
    diagnostics.push(warn("agentSupport.adapters.missing", "No adapter targets configured."));
    return diagnostics;
  }
  const seen = new Set();
  for (const adapter of adapters) {
    if (!ADAPTERS.includes(adapter)) diagnostics.push(error("agentSupport.adapters.unknown", `Unknown adapter target: ${adapter}.`));
    if (seen.has(adapter)) diagnostics.push(error("agentSupport.adapters.duplicate", `Adapter targets must be unique: ${adapter}.`));
    seen.add(adapter);
  }
  return diagnostics;
}

function validateEvals(evals) {
  if (evals === undefined) return [];
  if (!isObject(evals)) {
    return [error("evals.invalid", "evals must be an object when present.")];
  }
  if (evals.enabled !== undefined && typeof evals.enabled !== "boolean") {
    return [error("evals.enabled.invalid", "evals.enabled must be a boolean when present.")];
  }
  return [];
}

function validateAgentRuntime(agentRuntime) {
  if (agentRuntime === undefined) return [];
  if (!isObject(agentRuntime)) {
    return [error("agentRuntime.invalid", "agentRuntime must be an object when present.")];
  }

  const diagnostics = [];
  const allowedRuntimeKeys = new Set([
    "enabled", "taskDir", "runsDir", "workspacesDir",
    "defaultProvider", "providers", "defaultPolicy"
  ]);
  for (const key of Object.keys(agentRuntime)) {
    if (!allowedRuntimeKeys.has(key)) {
      diagnostics.push(error("agentRuntime.property.unknown", `Unknown agentRuntime property: ${key}.`));
    }
  }
  const enabled = agentRuntime.enabled === true;
  if (agentRuntime.enabled !== undefined && typeof agentRuntime.enabled !== "boolean") {
    diagnostics.push(error("agentRuntime.enabled.invalid", "agentRuntime.enabled must be a boolean when present."));
  }

  for (const key of ["taskDir", "runsDir", "workspacesDir"]) {
    diagnostics.push(...validateRuntimePath(agentRuntime[key], key, enabled));
  }
  const configuredDirectories = ["taskDir", "runsDir", "workspacesDir"]
    .map((key) => ({ key, value: agentRuntime[key] }))
    .filter((item) => validateRuntimePath(item.value, item.key, false).length === 0 && typeof item.value === "string")
    .map((item) => ({ key: item.key, value: item.value.replace(/\\/g, "/").replace(/\/+$/, "") }));
  for (let left = 0; left < configuredDirectories.length; left += 1) {
    for (let right = left + 1; right < configuredDirectories.length; right += 1) {
      const a = configuredDirectories[left];
      const b = configuredDirectories[right];
      if (a.value === b.value || a.value.startsWith(`${b.value}/`) || b.value.startsWith(`${a.value}/`)) {
        diagnostics.push(error(
          "agentRuntime.paths.overlap",
          `agentRuntime.${a.key} and agentRuntime.${b.key} must not overlap.`
        ));
      }
    }
  }

  if (agentRuntime.defaultProvider === undefined || agentRuntime.defaultProvider === null || agentRuntime.defaultProvider === "") {
    if (enabled) diagnostics.push(error("agentRuntime.defaultProvider.missing", "agentRuntime.defaultProvider is required when the runtime is enabled."));
  } else if (typeof agentRuntime.defaultProvider !== "string" || !agentRuntime.defaultProvider.trim()) {
    diagnostics.push(error("agentRuntime.defaultProvider.invalid", "agentRuntime.defaultProvider must be a non-empty string."));
  }

  const providers = agentRuntime.providers;
  if (providers === undefined) {
    if (enabled) diagnostics.push(error("agentRuntime.providers.missing", "agentRuntime.providers is required when the runtime is enabled."));
  } else if (!Array.isArray(providers)) {
    diagnostics.push(error("agentRuntime.providers.invalid", "agentRuntime.providers must be an array when present."));
  } else {
    if (enabled && providers.length === 0) {
      diagnostics.push(error("agentRuntime.providers.missing", "agentRuntime.providers must contain at least one provider when the runtime is enabled."));
    }
    const providerIds = new Set();
    providers.forEach((provider, index) => {
      const label = `agentRuntime.providers[${index}]`;
      if (!isObject(provider)) {
        diagnostics.push(error("agentRuntime.providers.item.invalid", `${label} must be an object.`));
        return;
      }
      const allowedProviderKeys = new Set(["id", "kind", "executable", "args", "timeoutMs", "maxOutputBytes"]);
      for (const key of Object.keys(provider)) {
        if (!allowedProviderKeys.has(key)) {
          diagnostics.push(error("agentRuntime.providers.property.unknown", `Unknown ${label} property: ${key}.`));
        }
      }
      diagnostics.push(...validateRequiredString(provider, "id", "agentRuntime.providers.id", `${label}.id`));
      diagnostics.push(...validateRequiredString(provider, "kind", "agentRuntime.providers.kind", `${label}.kind`));
      diagnostics.push(...validateRequiredString(provider, "executable", "agentRuntime.providers.executable", `${label}.executable`));

      if (typeof provider.id === "string" && provider.id.trim()) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(provider.id)) {
          diagnostics.push(error("agentRuntime.providers.id.invalid", `${label}.id may contain only letters, numbers, dots, underscores, and hyphens.`));
        }
        if (providerIds.has(provider.id)) {
          diagnostics.push(error("agentRuntime.providers.id.duplicate", `agentRuntime provider ids must be unique: ${provider.id}.`));
        }
        providerIds.add(provider.id);
      }
      if (typeof provider.kind === "string" && provider.kind.trim() && provider.kind !== "codex-cli") {
        diagnostics.push(error("agentRuntime.providers.kind.unsupported", `${label}.kind must be "codex-cli".`));
      }
      if (!Array.isArray(provider.args) || provider.args.some((item) => typeof item !== "string" || item.includes("\0"))) {
        diagnostics.push(error("agentRuntime.providers.args.invalid", `${label}.args must be an array of strings.`));
      } else if (!validRuntimeProviderArgs(provider.args)) {
        diagnostics.push(error(
          "agentRuntime.providers.args.unsafe",
          `${label}.args may be empty or exactly --model/-m followed by one safe model id in Runtime v1.`
        ));
      }
      if (typeof provider.executable === "string" && provider.executable.includes("\0")) {
        diagnostics.push(error("agentRuntime.providers.executable.invalid", `${label}.executable cannot contain a null byte.`));
      }
      for (const key of ["timeoutMs", "maxOutputBytes"]) {
        if (provider[key] !== undefined && (!Number.isSafeInteger(provider[key]) || provider[key] <= 0)) {
          diagnostics.push(error(`agentRuntime.providers.${key}.invalid`, `${label}.${key} must be a positive safe integer when present.`));
        }
      }
      if (Object.hasOwn(provider, "command") || Object.hasOwn(provider, "shell")) {
        diagnostics.push(error("agentRuntime.providers.shell.invalid", `${label} must use executable plus args; shell command strings are not supported.`));
      }
    });

    if (typeof agentRuntime.defaultProvider === "string"
      && agentRuntime.defaultProvider.trim()
      && !providerIds.has(agentRuntime.defaultProvider)) {
      diagnostics.push(error(
        "agentRuntime.defaultProvider.unknown",
        `agentRuntime.defaultProvider must reference a configured provider: ${agentRuntime.defaultProvider}.`
      ));
    }
  }

  diagnostics.push(...validateRuntimeDefaultPolicy(agentRuntime.defaultPolicy, enabled));
  return diagnostics;
}

function validRuntimeProviderArgs(args) {
  if (args.length === 0) return true;
  return args.length === 2
    && ["--model", "-m"].includes(args[0])
    && Boolean(args[1]?.trim())
    && !args[1].startsWith("-")
    && !/[\u0000-\u001f\u007f]/.test(args[1]);
}

function validateRuntimePath(value, key, required) {
  const label = `agentRuntime.${key}`;
  if (value === undefined || value === null || value === "") {
    return required ? [error(`${label}.missing`, `${label} is required when the runtime is enabled.`)] : [];
  }
  if (typeof value !== "string" || value !== value.trim() || !value.trim()) {
    return [error(`${label}.invalid`, `${label} must be a non-empty project-relative path.`)];
  }
  const normalized = value.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (normalized === "."
    || path.posix.isAbsolute(normalized)
    || path.win32.isAbsolute(value)
    || /^[A-Za-z]:/.test(value)
    || segments.includes("..")
    || /[\0-\x1f\x7f*?{}\[\]]/.test(value)
    || !normalized.startsWith(".agent/runtime/")) {
    return [error(`${label}.invalid`, `${label} must be a directory under .agent/runtime/ without traversal, controls, or glob syntax.`)];
  }
  return [];
}

function validateRuntimeDefaultPolicy(policy, required) {
  if (policy === undefined) {
    return required
      ? [error("agentRuntime.defaultPolicy.missing", "agentRuntime.defaultPolicy is required when the runtime is enabled.")]
      : [];
  }
  if (!isObject(policy)) {
    return [error("agentRuntime.defaultPolicy.invalid", "agentRuntime.defaultPolicy must be an object when present.")];
  }
  const diagnostics = [];
  const requiredValues = {
    isolatedWorkspace: true,
    networkAccess: false,
    requireValidation: true,
    requireApprovalForApply: true
  };
  for (const [key, safeValue] of Object.entries(requiredValues)) {
    if (policy[key] === undefined) {
      if (required) diagnostics.push(error(`agentRuntime.defaultPolicy.${key}.missing`, `agentRuntime.defaultPolicy.${key} is required when the runtime is enabled.`));
    } else if (typeof policy[key] !== "boolean") {
      diagnostics.push(error(`agentRuntime.defaultPolicy.${key}.invalid`, `agentRuntime.defaultPolicy.${key} must be a boolean.`));
    } else if (policy[key] !== safeValue) {
      diagnostics.push(error(
        `agentRuntime.defaultPolicy.${key}.unsafe`,
        `agentRuntime.defaultPolicy.${key} must be ${safeValue} in Runtime v1.`
      ));
    }
  }
  for (const key of Object.keys(policy)) {
    if (!Object.hasOwn(requiredValues, key)) {
      diagnostics.push(error("agentRuntime.defaultPolicy.property.unknown", `Unknown agentRuntime.defaultPolicy property: ${key}.`));
    }
  }
  return diagnostics;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateAcceptedRisks(acceptedRisks = []) {
  const diagnostics = [];
  if (!Array.isArray(acceptedRisks)) {
    return [error("qualityGates.acceptedRisks.invalid", "qualityGates.acceptedRisks must be an array when present.")];
  }
  acceptedRisks.forEach((item, index) => {
    const prefix = `qualityGates.acceptedRisks[${index}]`;
    if (!item?.check) diagnostics.push(error("risk_acceptance.check.missing", `${prefix}.check is required.`));
    if (!item?.code) diagnostics.push(error("risk_acceptance.code.missing", `${prefix}.code is required.`));
    if (!Number.isFinite(Number(item?.count)) || Number(item.count) <= 0) {
      diagnostics.push(error("risk_acceptance.count.invalid", `${prefix}.count must be a positive number.`));
    }
    if (!item?.reason) diagnostics.push(error("risk_acceptance.reason.missing", `${prefix}.reason is required.`));
  });
  return diagnostics;
}

export function isLabEnabled(project) {
  const evals = project?.evals;
  if (!isObject(evals)) return false;
  if (Object.hasOwn(evals, "enabled")) return evals.enabled === true;
  return LEGACY_LAB_CONFIG_KEYS.some((key) => typeof evals[key] === "string" && evals[key].trim().length > 0);
}

export function defaultAgentRuntimeConfig() {
  return {
    enabled: true,
    taskDir: ".agent/runtime/tasks",
    runsDir: ".agent/runtime/runs",
    workspacesDir: ".agent/runtime/workspaces",
    defaultProvider: "codex-cli",
    providers: [{
      id: "codex-cli",
      kind: "codex-cli",
      executable: "codex",
      args: [],
      timeoutMs: 300000,
      maxOutputBytes: 1048576
    }],
    defaultPolicy: {
      isolatedWorkspace: true,
      networkAccess: false,
      requireValidation: true,
      requireApprovalForApply: true
    }
  };
}

/**
 * Return a new project contract with the local Agent Runtime enabled.
 * Existing runtime/provider choices are retained and missing defaults are filled.
 *
 * @param {object} project
 * @returns {object}
 */
export function enableAgentRuntime(project) {
  if (!isObject(project)) {
    throw new TypeError("Project contract must be an object.");
  }
  const enabledProject = structuredClone(project);
  const defaults = defaultAgentRuntimeConfig();
  const existing = isObject(enabledProject.agentRuntime) ? enabledProject.agentRuntime : {};
  const providers = Array.isArray(existing.providers) && existing.providers.length > 0
    ? existing.providers
    : defaults.providers;
  const defaultProvider = typeof existing.defaultProvider === "string" && existing.defaultProvider.trim()
    ? existing.defaultProvider
    : providers[0]?.id ?? defaults.defaultProvider;

  enabledProject.schemaVersion = "0.4.0";
  enabledProject.agentRuntime = {
    ...defaults,
    ...existing,
    enabled: true,
    defaultProvider,
    providers,
    defaultPolicy: {
      ...(isObject(existing.defaultPolicy) ? existing.defaultPolicy : {}),
      ...defaults.defaultPolicy
    }
  };

  const paths = isObject(enabledProject.paths) ? enabledProject.paths : {};
  const generated = Array.isArray(paths.generated) ? [...paths.generated] : [];
  for (const directory of [enabledProject.agentRuntime.runsDir, enabledProject.agentRuntime.workspacesDir]) {
    if (validateRuntimePath(directory, "generated", false).length > 0) continue;
    const pattern = `${directory.replace(/\\/g, "/").replace(/\/+$/, "")}/**`;
    if (!generated.includes(pattern)) generated.push(pattern);
  }
  enabledProject.paths = {
    ...paths,
    generated
  };
  return enabledProject;
}

export function defaultProjectFromScan(scan, options = {}) {
  const profile = normalizeGenerationProfile(options.profile);
  const packageManagerConfirmed = hasConfirmedPackageManager(scan);
  const packageManager = profile === "minimal" && !packageManagerConfirmed
    ? "unknown"
    : scan.packageManager?.name ?? "npm";
  const runner = packageManager === "unknown"
    ? null
    : ["pnpm", "yarn", "bun"].includes(packageManager) ? packageManager : "npm";
  const runPrefix = runner ? (["npm", "bun"].includes(runner) ? `${runner} run` : runner) : null;
  const scripts = scan.packageJson?.scripts ?? {};
  const entrypoints = confirmedEntrypoints(scan.packageJson);

  const generatedPaths = [...new Set([
    ...(profile === "complete" ? ["dist/**", "coverage/**"] : []),
    ...(options.withLab === true ? [".agent/evals/fixtures/**"] : []),
    ...(scan.generatedPathHints ?? [])
  ])];

  const project = {
    schemaVersion: "0.4.0",
    project: {
      name: scan.packageJson?.name ?? scan.rootName ?? "agent-ready-project",
      type: scan.repoType ?? "app",
      summary: "Agent-ready repository contract generated from local scan.",
      primaryLanguage: scan.hasTypeScript ? "typescript" : "javascript",
      ...(profile === "minimal" && entrypoints.length ? { entrypoints } : {})
    },
    environment: {
      packageManager,
      runtime: profile === "minimal" && !scan.nodeVersion ? {} : {
        node: scan.nodeVersion ?? ">=20"
      }
    },
    commands: {
      install: runner ? `${runner} install` : null,
      build: scripts.build && runPrefix ? `${runPrefix} build` : null,
      lint: scripts.lint && runPrefix ? `${runPrefix} lint` : null,
      typecheck: scripts.typecheck && runPrefix ? `${runPrefix} typecheck` : null,
      test: scripts.test && runPrefix ? `${runPrefix} test` : null,
      smoke: scripts.dogfood && runPrefix ? `${runPrefix} dogfood` : scripts.verify && runPrefix ? `${runPrefix} verify` : null
    },
    validation: {
      required: Object.entries({
        lint: scripts.lint && runPrefix ? `${runPrefix} lint` : null,
        test: scripts.test && runPrefix ? `${runPrefix} test` : null
      }).filter(([, command]) => Boolean(command)).map(([id, command]) => ({ id, command })),
      localToCiMap: []
    },
    paths: {
      generated: generatedPaths,
      readonly: profile === "minimal"
        ? (scan.packageJson ? ["node_modules/**"] : [])
        : ["node_modules/**"],
      sensitive: profile === "minimal"
        ? [
            ...(scan.envFiles?.some((file) => !file.includes("/")) ? [".env*"] : []),
            ...(scan.envFiles?.some((file) => file.includes("/")) ? ["**/.env*"] : []),
            ...(scan.hasGitHubActions ? [".github/workflows/**"] : [])
          ]
        : [".env*", ".github/workflows/**"]
    },
    rules: {
      facts: profile === "minimal"
        ? (packageManagerConfirmed ? [`Use ${packageManager} for package management.`] : [])
        : [
            `Use ${packageManager} for package management.`,
            "Prefer deterministic CLI commands over ad hoc shell exploration."
          ],
      prohibitions: profile === "minimal" ? [] : [
        "Do not edit generated files unless explicitly requested.",
        "Do not read or print secrets from .env files."
      ],
      pathRules: (scan.generatedPathHints ?? []).map((generatedPath) => ({
        paths: [generatedPath],
        guidance: "Generated output; avoid editing unless explicitly requested."
      }))
    },
    agentSupport: {
      defaultMode: "agent-first-cli-compatible",
      agentsOwnership: "managed",
      profile,
      adapters: ADAPTERS
    },
    evals: {
      enabled: options.withLab === true,
      suite: ".agent/evals/manifest.json",
      goldenTraces: ".agent/evals/golden"
    }
  };
  return options.withRuntime === true ? enableAgentRuntime(project) : project;
}

export function normalizeGenerationProfile(value, fallback = "complete") {
  const profile = value ?? fallback;
  if (!GENERATION_PROFILES.includes(profile)) {
    throw new Error(`Unknown generation profile: ${profile}. Expected one of: ${GENERATION_PROFILES.join(", ")}.`);
  }
  return profile;
}

function confirmedEntrypoints(packageJson) {
  const entrypoints = [];
  const bin = packageJson?.bin;
  if (typeof bin === "string" && bin.trim()) entrypoints.push(bin.trim());
  if (bin && typeof bin === "object" && !Array.isArray(bin)) {
    for (const value of Object.values(bin)) {
      if (typeof value === "string" && value.trim()) entrypoints.push(value.trim());
    }
  }
  for (const key of ["main", "module"]) {
    const value = packageJson?.[key];
    if (typeof value === "string" && value.trim()) entrypoints.push(value.trim());
  }
  return [...new Set(entrypoints.filter(isSafeRepositoryEntrypoint))];
}

function isSafeRepositoryEntrypoint(value) {
  if (!isSafeInlineContractString(value)) return false;
  if (value !== value.trim()) return false;
  const normalized = value.trim().replace(/\\/g, "/");
  if (!normalized || path.posix.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized)) return false;
  return !normalized.split("/").includes("..");
}

function isSafeInlineContractString(value) {
  return typeof value === "string" && Boolean(value.trim()) && !/[`\u0000-\u001f\u007f]/.test(value);
}

function hasConfirmedPackageManager(scan) {
  const source = scan.packageManager?.source;
  if (!scan.packageManager?.name || !source || source === "default") return false;
  const declared = typeof scan.packageJson?.packageManager === "string"
    ? scan.packageJson.packageManager.split("@")[0]
    : null;
  const lockManagers = [...new Set((scan.lockfiles ?? (scan.lockfile ? [scan.lockfile] : []))
    .map((file) => file.startsWith("pnpm") ? "pnpm"
      : file.startsWith("yarn") ? "yarn"
        : file.startsWith("package-lock") ? "npm"
          : file.startsWith("bun") ? "bun" : null)
    .filter(Boolean))];
  if (lockManagers.length > 1) return false;
  return !(declared && lockManagers[0] && declared !== lockManagers[0]);
}

export function projectChecksum(project) {
  const normalized = JSON.parse(JSON.stringify(project));
  delete normalized.generatedAt;
  return normalized;
}

function error(code, message) {
  return { severity: "error", code, message };
}

function warn(code, message) {
  return { severity: "warning", code, message };
}

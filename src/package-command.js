const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NPM_LIFECYCLE_ALIASES = new Set(["restart", "start", "stop", "test"]);
const PNPM_BUILT_INS = new Set([
  "add", "audit", "create", "deploy", "dlx", "env", "exec", "fetch", "help", "import",
  "init", "install", "link", "list", "outdated", "pack", "patch", "prune", "publish",
  "rebuild", "remove", "root", "server", "setup", "store", "unlink", "update", "why"
]);
const YARN_BUILT_INS = new Set([
  "add", "bin", "cache", "config", "constraints", "create", "dedupe", "dlx", "exec", "help",
  "import", "info", "init", "install", "link", "npm", "pack", "patch", "plugin", "rebuild",
  "remove", "search", "set", "stage", "unlink", "up", "upgrade-interactive", "version", "why",
  "workspace", "workspaces"
]);
const BUN_BUILT_INS = new Set([
  "add", "build", "create", "help", "init", "install", "link", "outdated", "publish", "remove",
  "test", "unlink", "update", "upgrade", "x"
]);
const LEGACY_SHORTHAND_BLOCKED = new Set([
  "add", "audit", "create", "exec", "help", "init", "install", "link", "outdated",
  "pack", "publish", "remove", "run", "unlink", "update", "upgrade", "why"
]);
const LEGACY_BUN_BUILT_INS = new Set([...LEGACY_SHORTHAND_BLOCKED, "build", "test"]);

export function parsePackageCommand(command) {
  const parts = String(command ?? "").trim().split(/\s+/).filter(Boolean);
  const manager = PACKAGE_MANAGERS.has(parts[0]) ? parts[0] : null;
  if (!manager) return { manager: null, script: null };
  const args = parts.slice(1);
  if (manager === "npm") return { manager, script: parseNpmScript(args) };
  if (manager === "pnpm") return { manager, script: parsePnpmScript(args) };
  if (manager === "yarn") return { manager, script: parseYarnScript(args) };
  return { manager, script: parseBunScript(args) };
}

function parseNpmScript(args) {
  if (hasWorkspaceSelector(args)) return null;
  if (args[0] === "run" || args[0] === "run-script") return args[1] ?? null;
  return NPM_LIFECYCLE_ALIASES.has(args[0]) ? args[0] : null;
}

function parsePnpmScript(args) {
  const command = commandAfterGlobalOptions(args);
  if (command.workspaceSelected) return null;
  if (command.args[0] === "run") return command.args[1] ?? null;
  const candidate = command.args[0];
  return candidate && !PNPM_BUILT_INS.has(candidate) ? candidate : null;
}

function parseYarnScript(args) {
  const command = commandAfterGlobalOptions(args);
  if (command.workspaceSelected) return null;
  if (command.args[0] === "run") return command.args[1] ?? null;
  const candidate = command.args[0];
  return candidate && !YARN_BUILT_INS.has(candidate) ? candidate : null;
}

function parseBunScript(args) {
  if (args[0]?.startsWith("-")) return null;
  if (args[0] === "run") return args[1] ?? null;
  const candidate = args[0];
  return candidate && !BUN_BUILT_INS.has(candidate) ? candidate : null;
}

function hasWorkspaceSelector(args) {
  return args.some((arg) => arg === "--workspace" || arg === "--workspaces" || arg === "-w" || arg === "-ws" ||
    arg === "--prefix" || arg.startsWith("--workspace=") || arg.startsWith("--prefix="));
}

function commandAfterGlobalOptions(args) {
  let index = 0;
  let workspaceSelected = false;
  while (index < args.length && args[index].startsWith("-")) {
    const option = args[index];
    const takesValue = option === "--filter" || option === "-F" || option === "--dir" || option === "-C" || option === "--cwd";
    if (option === "--filter" || option === "-F" || option === "--recursive" || option === "-r" ||
      option === "--dir" || option === "-C" || option === "--cwd" || option.startsWith("--filter=") ||
      option.startsWith("--dir=") || option.startsWith("--cwd=")) {
      workspaceSelected = true;
    }
    index += takesValue ? 2 : 1;
  }
  return { args: args.slice(index), workspaceSelected };
}

export function extractScriptName(command, options = {}) {
  if (options.compatibility === "eval-0.1") return parseLegacyEvalScript(command);
  return parsePackageCommand(command).script;
}

// The 0.2 and 0.3 laboratory aliases preserve the historical scoring contract.
// Product diagnostics use parsePackageCommand's corrected root-script semantics.
function parseLegacyEvalScript(command) {
  const parts = String(command ?? "").trim().split(/\s+/).filter(Boolean);
  const manager = PACKAGE_MANAGERS.has(parts[0]) ? parts[0] : null;
  if (!manager) return null;
  if (parts[1] === "run") return parts[2] ?? null;
  const blocked = manager === "bun" ? LEGACY_BUN_BUILT_INS : LEGACY_SHORTHAND_BLOCKED;
  return ["pnpm", "yarn", "bun"].includes(manager) && parts[1] && !blocked.has(parts[1]) ? parts[1] : null;
}

export function extractCommandHints(text) {
  const commands = new Set();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    for (const fenced of line.matchAll(/`([^`]+)`/g)) {
      const candidate = normalizeHint(fenced[1]);
      if (looksLikeCommand(candidate)) commands.add(candidate);
    }
    for (const loose of line.matchAll(/\b(?:npm\s+(?:run\s+[A-Za-z0-9:_./-]+|(?:test|start|stop|restart))|(?:pnpm|yarn|bun|node)\s+[A-Za-z0-9:_./-]+)/g)) {
      commands.add(normalizeHint(loose[0]));
    }
  }
  return [...commands];
}

function looksLikeCommand(value) {
  return /^(?:npm\s+(?:run|install|test)\b|pnpm\s+\S+|yarn\s+\S+|bun\s+(?:run\s+)?\S+|node\s+\S+|make(?:\s+\S+)?$)/i.test(value);
}

function normalizeHint(value) {
  return String(value).trim().replace(/[.,;:!?)}\]]+$/, "");
}

export function packageManagerFromLockfile(lockfile) {
  if (typeof lockfile !== "string") return null;
  if (lockfile.startsWith("pnpm")) return "pnpm";
  if (lockfile.startsWith("yarn")) return "yarn";
  if (lockfile.startsWith("package-lock")) return "npm";
  if (lockfile.startsWith("bun")) return "bun";
  return null;
}

export function validationScriptNames(scan) {
  const scripts = scan?.packageJson?.scripts;
  return scripts ? ["lint", "typecheck", "test"].filter((name) => scripts[name]) : [];
}

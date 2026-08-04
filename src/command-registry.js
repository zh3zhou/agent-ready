const PATH = option("string", { aliases: ["cwd"] });
const HELP = option("boolean");
const JSON_OPTION = option("boolean");

export const COMMAND_REGISTRY = Object.freeze({
  help: command("help", "Show the repository contract command guide.", { help: HELP }),
  audit: command("audit", "Report verified, conflicting, and unknown repository facts without writing files.", {
    path: PATH, help: HELP, json: JSON_OPTION, format: option("string"), out: option("string"), compact: option("boolean")
  }, { positional: "legacy-path" }),
  scan: command("scan", "Inspect repository entrypoints, commands, and boundaries.", { path: PATH, help: HELP, json: JSON_OPTION }, { positional: "legacy-path" }),
  init: command("init", "Create the core repository contract and generated adapters.", {
    path: PATH, help: HELP, json: JSON_OPTION, force: option("boolean"),
    preview: option("boolean"), profile: option("string"), adapters: option("string"),
    "preserve-agents": option("boolean", { aliases: ["preserveAgents"] }),
    "with-lab": option("boolean", { aliases: ["withLab"] }),
    "with-runtime": option("boolean", { aliases: ["withRuntime"] })
  }, { positional: "legacy-path" }),
  generate: command("generate", "Regenerate owned adapters from agent.project.yaml.", { path: PATH, help: HELP, json: JSON_OPTION }, { positional: "legacy-path" }),
  doctor: command("doctor", "Diagnose repository readiness without changing files.", {
    path: PATH, help: HELP, json: JSON_OPTION, out: option("string"), strict: option("boolean")
  }, { exitPolicy: "errors-or-strict-warnings", positional: "legacy-path" }),
  optimize: command("optimize", "Build a read-only optimization plan.", {
    path: PATH, help: HELP, json: JSON_OPTION, out: option("string"), strict: option("boolean"),
    plan: option("boolean", { required: true }), only: option("string"), agent: option("boolean")
  }, { positional: "legacy-path" }),
  check: command("check", "Run the local product-readiness gate.", {
    path: PATH, help: HELP, json: JSON_OPTION, strict: option("boolean"), ci: option("boolean"),
    timeoutMs: option("number", { aliases: ["timeout-ms"], min: 1 })
  }, { exitPolicy: "product-not-ready", positional: "legacy-path" }),
  lint: command("lint", "Lint the repository contract.", { path: PATH, help: HELP, json: JSON_OPTION }, { exitPolicy: "contract-errors", positional: "legacy-path" }),
  verify: command("verify", "Run or preview configured validation commands.", {
    path: PATH, help: HELP, json: JSON_OPTION, "dry-run": option("boolean", { aliases: ["dryRun"] }),
    timeoutMs: option("number", { aliases: ["timeout-ms"], min: 1 })
  }, { exitPolicy: "validation-failure", positional: "legacy-path" }),
  runtime: namespace("runtime", "Use command-line Agents as bounded local workers."),
  lab: namespace("lab", "Open the optional evaluation laboratory."),
  eval: Object.freeze({ ...namespace("lab", "Compatibility alias for lab."), alias: true })
});

const RUNTIME_COMMON_OPTIONS = Object.freeze({ path: PATH, help: HELP, json: JSON_OPTION });

export const RUNTIME_COMMAND_REGISTRY = Object.freeze({
  help: command("help", "Show the Agent Runtime command guide.", { help: HELP }),
  init: command("init", "Enable and initialize the local Agent Runtime.", {
    ...RUNTIME_COMMON_OPTIONS,
    force: option("boolean")
  }),
  doctor: command("doctor", "Diagnose Runtime configuration and provider availability.", {
    ...RUNTIME_COMMON_OPTIONS
  }, { exitPolicy: "runtime-not-ready" }),
  tasks: command("tasks", "List registered Agent task contracts.", { ...RUNTIME_COMMON_OPTIONS }),
  run: command("run", "Run one registered task synchronously.", {
    ...RUNTIME_COMMON_OPTIONS,
    input: option("string", { required: true }),
    providerId: option("string", { aliases: ["provider-id", "provider"] }),
    timeoutMs: option("number", { aliases: ["timeout-ms"], min: 1 })
  }, { positional: "taskId", positionalRequired: true, exitPolicy: "runtime-run-status" }),
  inspect: command("inspect", "Inspect one Runtime run artifact.", {
    ...RUNTIME_COMMON_OPTIONS
  }, { positional: "runId", positionalRequired: true }),
  approve: command("approve", "Approve a validated proposal for apply.", {
    ...RUNTIME_COMMON_OPTIONS,
    actor: option("string", { required: true }),
    reason: option("string", { required: true })
  }, { positional: "runId", positionalRequired: true }),
  apply: command("apply", "Apply an approved proposal after revalidation.", {
    ...RUNTIME_COMMON_OPTIONS
  }, { positional: "runId", positionalRequired: true, exitPolicy: "runtime-run-status" }),
  clean: command("clean", "Remove a run workspace while retaining audit artifacts.", {
    ...RUNTIME_COMMON_OPTIONS
  }, { positional: "runId", positionalRequired: true })
});

export function resolveCommand(name) {
  return COMMAND_REGISTRY[name] ?? null;
}

export function parseProductCommandArgs(name, argv) {
  const spec = resolveCommand(name);
  if (!spec || spec.options === null) return null;
  const aliases = new Map();
  for (const [canonical, definition] of Object.entries(spec.options)) {
    aliases.set(canonical, canonical);
    for (const alias of definition.aliases) aliases.set(alias, canonical);
  }

  const parsed = { _: [name] };
  let positional = null;
  let sawOption = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      if (token.startsWith("-")) throw new Error(`Unknown option for ${name}: ${token}.`);
      if (spec.positional !== "legacy-path") throw new Error(`Unexpected positional argument for ${name}: ${token}.`);
      if (sawOption) throw new Error(`Unexpected positional argument for ${name}: ${token}. Put the legacy repository path before options, or use --path.`);
      if (positional !== null) throw new Error(`Too many positional arguments for ${name}. Use --path <repo>.`);
      positional = token;
      parsed._.push(token);
      continue;
    }
    sawOption = true;
    if (token.includes("=")) throw new Error(`Option ${token.split("=")[0]} does not support = syntax.`);
    const supplied = token.slice(2);
    const canonical = aliases.get(supplied);
    if (!canonical) throw new Error(`Option --${supplied} is not valid for ${name}.`);
    const definition = spec.options[canonical];
    if (parsed[canonical] !== undefined) throw new Error(`Option --${canonical} was provided more than once.`);
    if (definition.type === "boolean") {
      const next = argv[index + 1];
      if (next && !next.startsWith("--")) throw new Error(`Option --${supplied} does not take a value.`);
      parsed[canonical] = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Option --${supplied} requires a value.`);
    if (definition.type === "number") {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) throw new Error(`Option --${supplied} requires a finite number.`);
      if (definition.min !== null && numeric < definition.min) throw new Error(`Option --${supplied} must be at least ${definition.min}.`);
      parsed[canonical] = numeric;
    } else {
      parsed[canonical] = value;
    }
    index += 1;
  }

  if (positional !== null) {
    if (parsed.path !== undefined) throw new Error(`Repository path was provided twice for ${name}. Use only --path <repo>.`);
    parsed.path = positional;
    parsed.legacyPathWarning = true;
  }
  for (const [canonical, definition] of Object.entries(spec.options)) {
    if (definition.required && parsed[canonical] === undefined && !parsed.help) {
      throw new Error(`Option --${canonical} is required for ${name}.`);
    }
  }
  return parsed;
}

export function parseRuntimeCommandArgs(argv) {
  const requested = argv[0] ?? "help";
  if (requested === "--help") return { _: ["runtime", "help"], help: true };
  if (requested.startsWith("-")) throw new Error(`Unknown Agent Runtime command: ${requested}.`);
  const spec = RUNTIME_COMMAND_REGISTRY[requested];
  if (!spec) throw new Error(`Unknown Agent Runtime command: ${requested}.`);

  const aliases = new Map();
  for (const [canonical, definition] of Object.entries(spec.options)) {
    aliases.set(canonical, canonical);
    for (const alias of definition.aliases) aliases.set(alias, canonical);
  }

  const parsed = { _: ["runtime", requested] };
  let positional = null;
  let sawOption = false;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      if (token.startsWith("-")) throw new Error(`Unknown option for runtime ${requested}: ${token}.`);
      if (spec.positional === "none") throw new Error(`Unexpected positional argument for runtime ${requested}: ${token}.`);
      if (sawOption) {
        throw new Error(`Unexpected positional argument for runtime ${requested}: ${token}. Put the task or run id before options.`);
      }
      if (positional !== null) throw new Error(`Too many positional arguments for runtime ${requested}.`);
      positional = token;
      parsed._.push(token);
      continue;
    }

    sawOption = true;
    if (token.includes("=")) throw new Error(`Option ${token.split("=")[0]} does not support = syntax.`);
    const supplied = token.slice(2);
    const canonical = aliases.get(supplied);
    if (!canonical) throw new Error(`Option --${supplied} is not valid for runtime ${requested}.`);
    const definition = spec.options[canonical];
    if (parsed[canonical] !== undefined) throw new Error(`Option --${canonical} was provided more than once.`);
    if (definition.type === "boolean") {
      const next = argv[index + 1];
      if (next && !next.startsWith("--")) throw new Error(`Option --${supplied} does not take a value.`);
      parsed[canonical] = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Option --${supplied} requires a value.`);
    if (definition.type === "number") {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) throw new Error(`Option --${supplied} requires a finite number.`);
      if (definition.min !== null && numeric < definition.min) throw new Error(`Option --${supplied} must be at least ${definition.min}.`);
      parsed[canonical] = numeric;
    } else {
      parsed[canonical] = value;
    }
    index += 1;
  }

  if (positional !== null) parsed[spec.positional] = positional;
  if (spec.positionalRequired && positional === null && !parsed.help) {
    throw new Error(`runtime ${requested} requires a ${runtimePositionalLabel(spec.positional)}.`);
  }
  for (const [canonical, definition] of Object.entries(spec.options)) {
    if (definition.required && parsed[canonical] === undefined && !parsed.help) {
      throw new Error(`Option --${canonical} is required for runtime ${requested}.`);
    }
  }
  return parsed;
}

export function renderCoreHelp() {
  return `agent-ready

Verified repository facts compiled into minimal contracts for coding agents.

Usage:
  agent-ready audit [--format text|json|markdown] [--compact] [--out <file>] [--path <repo>]
  agent-ready scan [--json] [--path <repo>]
  agent-ready init [--preview] [--profile minimal|complete] [--adapters agents,claude,...] [--preserve-agents|--force] [--path <repo>]
  agent-ready generate [--path <repo>]
  agent-ready doctor [--strict] [--json] [--out <report.md|report.json>] [--path <repo>]
  agent-ready optimize --plan [--agent] [--only <category>] [--json] [--out <plan.md|plan.json>] [--path <repo>]
  agent-ready check [--ci|--strict] [--json] [--path <repo>]

Compatibility and advanced commands:
  agent-ready lint [--json] [--path <repo>]
  agent-ready verify [--dry-run] [--json] [--path <repo>]
  agent-ready runtime help
  agent-ready lab help

The Agent Runtime and evaluation laboratory are optional. Existing \`agent-ready eval ...\` commands remain lab aliases.
`;
}

export function renderRuntimeHelp() {
  return `agent-ready Agent Runtime

Usage:
  agent-ready runtime init [--force] [--json] [--path <repo>]
  agent-ready runtime doctor [--json] [--path <repo>]
  agent-ready runtime tasks [--json] [--path <repo>]
  agent-ready runtime run <task-id> --input <file|-> [--provider <id>] [--timeout-ms <ms>] [--json] [--path <repo>]
  agent-ready runtime inspect <run-id> [--json] [--path <repo>]
  agent-ready runtime approve <run-id> --actor <id> --reason <text> [--json] [--path <repo>]
  agent-ready runtime apply <run-id> [--json] [--path <repo>]
  agent-ready runtime clean <run-id> [--json] [--path <repo>]

Runtime tasks are synchronous bounded workers. Changes require validation and explicit approval before apply.
`;
}

function command(canonical, description, options, metadata = {}) {
  return Object.freeze({
    canonical,
    description,
    alias: false,
    options: Object.freeze({ ...options }),
    exitPolicy: metadata.exitPolicy ?? "always-zero",
    positional: metadata.positional ?? "none",
    positionalRequired: Boolean(metadata.positionalRequired)
  });
}

function namespace(canonical, description) {
  return Object.freeze({ canonical, description, alias: false, options: null, exitPolicy: "subcommand-defined" });
}

function option(type, metadata = {}) {
  return Object.freeze({
    type,
    aliases: Object.freeze([...(metadata.aliases ?? [])]),
    required: Boolean(metadata.required),
    min: Number.isFinite(metadata.min) ? metadata.min : null
  });
}

function runtimePositionalLabel(positional) {
  if (positional === "taskId") return "task id";
  if (positional === "runId") return "run id";
  return "positional argument";
}

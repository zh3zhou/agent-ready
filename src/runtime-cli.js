import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  applyRun,
  approveRun,
  cleanRun,
  initRuntime,
  inspectRun,
  listRuntimeTasks,
  runTask,
  runtimeDoctor
} from "./runtime/index.js";
import { renderRuntimeHelp } from "./command-registry.js";
import { assertProjectPath } from "./path-policy.js";
import { loadProject } from "./project.js";

const FAILED_RUN_STATUSES = new Set(["failed", "quarantined"]);
const MAX_RUNTIME_INPUT_BYTES = 1024 * 1024;
const SECRET_INPUT_PATTERNS = [
  ".env*", "**/.env*", "**/*.pem", "**/*.key",
  ".npmrc", "**/.npmrc", ".yarnrc", "**/.yarnrc"
];

export async function initializeRuntime(root, options = {}) {
  return initRuntime(root, options);
}

export async function handleRuntime(root, args, output) {
  const subcommand = args._[1] ?? "help";
  if (subcommand === "help") {
    console.log(renderRuntimeHelp());
    return;
  }

  if (subcommand === "init") {
    const result = await initRuntime(root, { force: Boolean(args.force) });
    output(result, args);
    return;
  }

  if (subcommand === "doctor") {
    const result = await runtimeDoctor(root);
    output(result, args);
    if (result?.ok === false) process.exitCode = 1;
    return;
  }

  if (subcommand === "tasks") {
    output(await listRuntimeTasks(root), args);
    return;
  }

  if (subcommand === "run") {
    const input = await readRuntimeInput(root, args.input);
    try {
      const result = await runTask(root, {
        taskId: args.taskId,
        input,
        providerId: args.providerId,
        timeoutMs: args.timeoutMs
      });
      output(result, args);
      setRunExitCode(result);
    } catch (error) {
      if (!error?.run) throw error;
      output(error.run, args);
      process.exitCode = 1;
    }
    return;
  }

  if (subcommand === "inspect") {
    output(await inspectRun(root, { runId: args.runId }), args);
    return;
  }

  if (subcommand === "approve") {
    const result = await approveRun(root, {
      runId: args.runId,
      actor: args.actor,
      reason: args.reason
    });
    output(result, args);
    return;
  }

  if (subcommand === "apply") {
    try {
      const result = await applyRun(root, { runId: args.runId });
      output(result, args);
      setRunExitCode(result);
    } catch (error) {
      if (!error?.run) throw error;
      output(error.run, args);
      process.exitCode = 1;
    }
    return;
  }

  if (subcommand === "clean") {
    output(await cleanRun(root, { runId: args.runId }), args);
    return;
  }

  throw new Error(`Unknown Agent Runtime command: ${subcommand}.`);
}

async function readRuntimeInput(root, inputSource) {
  let raw;
  let label;
  if (inputSource === "-") {
    raw = await readStandardInput();
    label = "standard input";
  } else {
    const inputPath = await assertProjectPath(
      root,
      path.resolve(root, String(inputSource)),
      "Runtime input file",
      { mustExist: true, rejectSymlink: true }
    );
    const project = await loadProject(root);
    const relative = path.relative(root, inputPath).split(path.sep).join("/");
    const sensitivePatterns = [...SECRET_INPUT_PATTERNS, ...(project.paths?.sensitive ?? [])];
    if (sensitivePatterns.some((pattern) => globToRegExp(pattern).test(relative))) {
      throw new Error(`Runtime input file is sensitive and cannot be read: ${relative}. Use a sanitized JSON file or standard input.`);
    }
    const inputSize = (await stat(inputPath)).size;
    if (inputSize > MAX_RUNTIME_INPUT_BYTES) {
      throw new Error(`Runtime input file exceeds the ${MAX_RUNTIME_INPUT_BYTES}-byte limit: ${relative}.`);
    }
    raw = await readFile(inputPath, "utf8").catch((error) => {
      if (error.code === "ENOENT") throw new Error(`Runtime input file not found: ${inputSource}.`);
      throw error;
    });
    if (Buffer.byteLength(raw, "utf8") > MAX_RUNTIME_INPUT_BYTES) {
      throw new Error(`Runtime input file exceeds the ${MAX_RUNTIME_INPUT_BYTES}-byte limit: ${relative}.`);
    }
    label = inputSource;
  }

  if (!raw.trim()) throw new Error(`Runtime input from ${label} is empty.`);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("the top-level value must be an object");
    }
    return parsed;
  } catch (error) {
    throw new Error(`Runtime input from ${label} must be a JSON object: ${error.message}`);
  }
}

async function readStandardInput() {
  process.stdin.setEncoding("utf8");
  let value = "";
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += Buffer.byteLength(chunk, "utf8");
    if (bytes > MAX_RUNTIME_INPUT_BYTES) {
      throw new Error(`Runtime standard input exceeds the ${MAX_RUNTIME_INPUT_BYTES}-byte limit.`);
    }
    value += chunk;
  }
  return value;
}

function globToRegExp(rawPattern) {
  const pattern = String(rawPattern ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
  let expression = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      index += 1;
      if (pattern[index + 1] === "/") {
        index += 1;
        expression += "(?:[^/]+/)*";
      } else {
        expression += ".*";
      }
    } else if (character === "*") {
      expression += "[^/]*";
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += /[\\^$+?.()|{}\[\]]/.test(character) ? `\\${character}` : character;
    }
  }
  return new RegExp(`${expression}$`);
}

function setRunExitCode(result) {
  if (FAILED_RUN_STATUSES.has(result?.status)) process.exitCode = 1;
}

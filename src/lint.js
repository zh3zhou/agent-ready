import path from "node:path";
import { expectedChecksumAdapterFiles, hasAdapter } from "./adapters.js";
import { listFiles, pathExists, readText } from "./fs-utils.js";
import { loadProject, validateProject } from "./project.js";
import { sourceChecksum } from "./render.js";
import { extractCommandHints, extractScriptName } from "./package-command.js";

const BOOTSTRAP_START = "<!-- agent-friendly-bootstrap:start -->";
const BOOTSTRAP_END = "<!-- agent-friendly-bootstrap:end -->";

export async function lintProject(root) {
  const diagnostics = [];
  let project;
  try {
    project = await loadProject(root);
    diagnostics.push(...validateProject(project));
  } catch (error) {
    return [{ severity: "error", code: "project.load.failed", message: error.message }];
  }

  diagnostics.push(...await lintCommands(root, project));
  diagnostics.push(...await lintCommandHints(root));
  diagnostics.push(...await lintAdapters(root, project));
  diagnostics.push(...await lintDocs(root, project));
  return diagnostics;
}

async function lintCommands(root, project) {
  const diagnostics = [];
  const packagePath = path.join(root, "package.json");
  const packageJson = pathExists(packagePath) ? JSON.parse(await readText(packagePath)) : null;
  const scripts = packageJson?.scripts ?? {};

  for (const [id, command] of Object.entries(project.commands ?? {})) {
    if (!command) continue;
    const scriptName = extractScriptName(command);
    if (scriptName && !scripts[scriptName]) {
      diagnostics.push({
        severity: "error",
        code: "command.script.missing",
        message: `Command "${id}" references missing package script "${scriptName}".`
      });
    }
  }
  return diagnostics;
}

async function lintCommandHints(root) {
  const diagnostics = [];
  const packagePath = path.join(root, "package.json");
  if (!pathExists(packagePath)) return diagnostics;
  const packageJson = JSON.parse(await readText(packagePath));
  const scripts = packageJson.scripts ?? {};
  const files = await listFiles(root, { maxFiles: 3000 });
  const candidates = files.filter((file) => /^readme\.md$/i.test(file) || file.startsWith(".github/workflows/"));
  for (const relative of candidates) {
    const text = await readText(path.join(root, relative)).catch(() => "");
    for (const command of extractCommandHints(text)) {
      const script = extractScriptName(command);
      if (script && !scripts[script]) {
        diagnostics.push({
          severity: "error",
          code: "command.drift",
          message: `${relative} references missing package script "${script}" via "${command}".`
        });
      }
    }
  }
  return diagnostics;
}

async function lintAdapters(root, project) {
  const diagnostics = [];
  const expected = sourceChecksum(project);
  const adapterFiles = expectedChecksumAdapterFiles(project);
  for (const relative of adapterFiles) {
    const fullPath = path.join(root, relative);
    if (!pathExists(fullPath)) {
      diagnostics.push({ severity: "error", code: "adapter.missing", message: `${relative} is missing. Run "agent-ready generate".` });
      continue;
    }
    const text = await readText(fullPath);
    const match = text.match(/source_checksum:\s*([a-f0-9]+)/);
    if (!match) {
      diagnostics.push({ severity: "error", code: "adapter.checksum.missing", message: `${relative} has no source checksum, so its facts are not traceable to the contract.` });
    } else if (match[1] !== expected) {
      diagnostics.push({ severity: "error", code: "adapter.drift", message: `${relative} source checksum is stale. Run "agent-ready generate".` });
    }
  }
  return diagnostics;
}

async function lintDocs(root, project) {
  const diagnostics = [];
  const userOwned = project.agentSupport?.agentsOwnership === "user";
  if (!hasAdapter(project, "agents") && !userOwned) return diagnostics;
  const agentsPath = path.join(root, "AGENTS.md");
  if (!pathExists(agentsPath)) {
    diagnostics.push({ severity: "error", code: "agents.missing", message: "AGENTS.md is missing." });
    return diagnostics;
  }
  const text = await readText(agentsPath);
  if (userOwned) diagnostics.push(...await lintUserOwnedAgents(root, text));
  if (!userOwned && project.agentSupport?.profile === "minimal") {
    const lineCount = text.split(/\r?\n/).length;
    const byteCount = Buffer.byteLength(text, "utf8");
    if (lineCount > 50 || byteCount > 3 * 1024) {
      diagnostics.push({
        severity: "error",
        code: "agents.minimal_budget.exceeded",
        message: `Minimal AGENTS.md uses ${lineCount} lines and ${byteCount} bytes; the limit is 50 lines and 3072 bytes.`
      });
    }
    const bullets = text.split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[-*]\s+/.test(line))
      .map((line) => line.replace(/^[-*]\s+/, "").replace(/\s+/g, " ").toLowerCase());
    const duplicateRules = [...new Set(bullets.filter((line, index) => bullets.indexOf(line) !== index))];
    if (duplicateRules.length) {
      diagnostics.push({
        severity: "error",
        code: "agents.rules.duplicate",
        message: `Minimal AGENTS.md repeats ${duplicateRules.length} rule(s): ${duplicateRules.join("; ")}`
      });
    }
    const genericSections = [
      "## What Agents Can Help With",
      "## Agent-Ready Commands",
      "Agent posture: agent-first",
      "This file is both an Agent entrypoint and a user service guide"
    ].filter((phrase) => text.includes(phrase));
    if (genericSections.length) {
      diagnostics.push({
        severity: "error",
        code: "agents.minimal.generic_content",
        message: `Minimal AGENTS.md contains generic or self-referential content: ${genericSections.join(", ")}`
      });
    }
  }
  if (text.length > 12000) {
    diagnostics.push({ severity: userOwned ? "info" : "warning", code: "agents.too_long", message: "AGENTS.md is long; move detail into docs/agent." });
  }
  for (const vague of ["尽量", "最好", "适当", "as appropriate", "if possible"]) {
    if (text.includes(vague)) {
      diagnostics.push({ severity: userOwned ? "info" : "warning", code: "rule.vague", message: `AGENTS.md contains vague wording: ${vague}` });
    }
  }
  return diagnostics;
}

async function lintUserOwnedAgents(root, text) {
  const diagnostics = [];
  const block = bootstrapBlock(text);
  if (block.kind === "invalid") {
    diagnostics.push({
      severity: "error",
      code: "agents.bootstrap_markers.invalid",
      message: `When bootstrap markers are present, user-owned AGENTS.md must contain exactly one ordered ${BOOTSTRAP_START} / ${BOOTSTRAP_END} block.`
    });
    return diagnostics;
  }

  const packagePath = path.join(root, "package.json");
  const packageJson = pathExists(packagePath) ? JSON.parse(await readText(packagePath)) : null;
  const scripts = packageJson?.scripts ?? {};
  if (block.kind === "absent") {
    return missingScriptHintDiagnostics(text, scripts, "info", "agents.external_command.missing");
  }
  diagnostics.push(...missingScriptHintDiagnostics(block.content, scripts, "error", "agents.bootstrap.command.missing"));

  const outside = `${text.slice(0, block.start)}${text.slice(block.end)}`;
  diagnostics.push(...missingScriptHintDiagnostics(outside, scripts, "info", "agents.external_command.missing"));
  return diagnostics;
}

function bootstrapBlock(text) {
  const starts = markerOffsets(text, BOOTSTRAP_START);
  const ends = markerOffsets(text, BOOTSTRAP_END);
  if (starts.length === 0 && ends.length === 0) return { kind: "absent" };
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    starts[0] >= ends[0] ||
    !isStandaloneMarker(text, starts[0], BOOTSTRAP_START) ||
    !isStandaloneMarker(text, ends[0], BOOTSTRAP_END)
  ) return { kind: "invalid" };
  const contentStart = starts[0] + BOOTSTRAP_START.length;
  const end = ends[0] + BOOTSTRAP_END.length;
  return { kind: "valid", start: starts[0], end, content: text.slice(contentStart, ends[0]) };
}

function isStandaloneMarker(text, offset, marker) {
  const beforeIsLineBoundary = offset === 0 || text[offset - 1] === "\n";
  const after = offset + marker.length;
  const afterIsLineBoundary = after === text.length || text[after] === "\n" || (
    text[after] === "\r" && text[after + 1] === "\n"
  );
  return beforeIsLineBoundary && afterIsLineBoundary;
}

function markerOffsets(text, marker) {
  const offsets = [];
  let offset = 0;
  while ((offset = text.indexOf(marker, offset)) !== -1) {
    offsets.push(offset);
    offset += marker.length;
  }
  return offsets;
}

function missingScriptHintDiagnostics(text, scripts, severity, code) {
  const diagnostics = [];
  const seen = new Set();
  for (const command of extractCommandHints(text)) {
    const script = extractScriptName(command);
    if (!script || scripts[script] || seen.has(`${script}:${command}`)) continue;
    seen.add(`${script}:${command}`);
    diagnostics.push({
      severity,
      code,
      message: `AGENTS.md references missing package script "${script}" via "${command}".`
    });
  }
  return diagnostics;
}

export function summarizeDiagnostics(diagnostics) {
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  return { errors, warnings, ok: errors === 0 };
}

import { renderCopilotPathInstructionFiles } from "./render.js";
import { ADAPTERS } from "./project.js";

export function normalizeAdapters(value, fallback = ADAPTERS) {
  const raw = value === undefined || value === null
    ? fallback
    : typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(raw)) {
    throw new TypeError("Adapters must be an array or a comma-separated string.");
  }
  const adapters = raw.map((adapter) => {
    if (typeof adapter !== "string" || !adapter.trim()) {
      throw new TypeError("Adapter targets must be non-empty strings.");
    }
    return adapter.trim();
  });
  const unknown = [...new Set(adapters.filter((adapter) => !ADAPTERS.includes(adapter)))];
  if (unknown.length) {
    throw new Error(`Unknown adapter target${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}.`);
  }
  return [...new Set(adapters)];
}

export function hasAdapter(project, adapter) {
  return new Set(project?.agentSupport?.adapters ?? []).has(adapter);
}

export function expectedAdapterFiles(project) {
  const files = [];
  if (hasAdapter(project, "agents")) files.push("AGENTS.md");
  if (hasAdapter(project, "claude")) files.push("CLAUDE.md");
  if (hasAdapter(project, "gemini")) files.push("GEMINI.md");
  if (hasAdapter(project, "copilot")) {
    files.push(".github/copilot-instructions.md");
    files.push(...Object.keys(renderCopilotPathInstructionFiles(project)));
  }
  if (hasAdapter(project, "cline")) files.push(".clinerules/agent-ready.md");
  if (hasAdapter(project, "aider")) files.push(".aider.conf.yml");
  return [...new Set(files)].sort();
}

export function expectedChecksumAdapterFiles(project) {
  return expectedAdapterFiles(project).filter((file) => (
    file !== "AGENTS.md" || project?.agentSupport?.agentsOwnership !== "user"
  ));
}

export function summarizeAdapterCoverage(scan, expectedFiles) {
  const presentSet = new Set(scan?.existingAgentFiles ?? []);
  const present = expectedFiles.filter((file) => presentSet.has(file));
  const missing = expectedFiles.filter((file) => !presentSet.has(file));
  return {
    expected: expectedFiles,
    expectedCount: expectedFiles.length,
    present,
    presentCount: present.length,
    missing,
    missingCount: missing.length,
    coverageRate: expectedFiles.length ? round(present.length / expectedFiles.length) : null,
    complete: missing.length === 0
  };
}

function round(value) {
  return Math.round(value * 100) / 100;
}

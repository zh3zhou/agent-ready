import { checksum, stableStringify } from "./fs-utils.js";
import { normalizeGenerationProfile } from "./project.js";

export function sourceChecksum(project) {
  return checksum(stableStringify(project));
}

export function renderAgents(project, options = {}) {
  const profile = normalizeGenerationProfile(options.profile, project.agentSupport?.profile ?? "complete");
  if (profile === "minimal") return renderMinimalAgentContract(project, "agents", "# AGENTS.md");
  const commands = commandList(project);
  if (project.evals?.enabled === false) {
    return `${generatedHeader(project, "agents")}# AGENTS.md

## Project
- Name: ${project.project.name}
- Type: ${project.project.type}
- Summary: ${project.project.summary}
- Contract: \`agent.project.yaml\`

## Quick Start
${cliUsageLine(project)}
${commands.install ? `- Install: \`${commands.install}\`` : "- Install: not configured"}
${commands.build ? `- Build: \`${commands.build}\`` : "- Build: not configured"}
${commands.test ? `- Test: \`${commands.test}\`` : "- Test: not configured"}

## Required Verification
${productValidation(project)}

## Working Rules
- Read the contract before changing commands, paths, or generated adapters.
- Keep package scripts, documentation, and the contract synchronized.
- Do not edit generated, readonly, or sensitive paths unless the user and contract allow it.
- Report what changed, which checks ran, and any remaining decision.
${productBullets(project.rules?.facts)}
${productBullets(project.rules?.prohibitions)}
${runtimeAgentsSection(project)}

## Path Boundaries
- Generated: ${productItems(project.paths?.generated).join(", ") || "none listed"}
- Readonly: ${productItems(project.paths?.readonly).join(", ") || "none listed"}
- Sensitive: ${productItems(project.paths?.sensitive).join(", ") || "none listed"}

## Agent-Ready
- Scan: \`agent-ready scan --json\`
- Diagnose: \`agent-ready doctor\`
- Plan improvements: \`agent-ready optimize --plan\`
- Check: \`agent-ready check\`
- Regenerate adapters: \`agent-ready generate\`
- Optional lab: \`agent-ready lab init\`

## Details
- Project map: \`docs/agent/project-map.md\`
- Commands: \`docs/agent/commands.md\`
- Validation: \`docs/agent/validation.md\`
- Safety: \`docs/agent/safety.md\`
`;
  }
  const rendered = `${generatedHeader(project, "agents")}# AGENTS.md

## Project Overview
- Name: ${project.project.name}
- Type: ${project.project.type}
- Summary: ${project.project.summary}
- Agent posture: agent-first, CLI-compatible. Agents should use the documented CLI commands; humans can run the same commands directly.

## Quick Start
${cliUsageLine(project)}
${commands.install ? `- Install: \`${commands.install}\`` : "- Install: not configured"}
${commands.build ? `- Build: \`${commands.build}\`` : "- Build: not configured"}
${commands.test ? `- Test: \`${commands.test}\`` : "- Test: not configured"}

## For Users
- This repository is \`${project.project.name}\`, a ${project.project.type} project: ${project.project.summary}
- This file is both an Agent entrypoint and a user service guide. Use it to understand what the project is, what local commands exist, and what an Agent is allowed to change.
- GitHub or CI integration is optional. The local product path uses \`scan\`, \`doctor\`, \`optimize --plan\`, and \`check\`; the evaluation laboratory is enabled and run separately.
- The Agent should explain the project situation before major edits: scripts found, validation commands, generated paths, readonly paths, sensitive paths, and any risky drift it sees.

## What Agents Can Help With
- Modify configuration values, package scripts, docs, and source files while keeping references synchronized.
- Change paths or folder names only after checking imports, scripts, tests, docs, and generated adapter references.
- Fix command drift between package scripts, CI snippets, README instructions, and Agent docs.
- Add or repair tests and then run the local verification command listed here.
- Avoid generated, readonly, and sensitive paths unless the user explicitly asks and the project contract allows it.
- Produce a short evidence summary: what changed, what commands ran, what failed, and what still needs user decision.

## Required Verification
${requiredValidation(project)}

## Boundaries
${bulletList(project.rules?.facts)}
${bulletList(project.rules?.prohibitions)}
${runtimeAgentsSection(project)}

## Paths
- Generated: ${(project.paths?.generated ?? []).join(", ") || "none listed"}
- Readonly: ${(project.paths?.readonly ?? []).join(", ") || "none listed"}
- Sensitive: ${(project.paths?.sensitive ?? []).join(", ") || "none listed"}

## Agent-Ready Commands
- Scan: \`node bin/agent-ready.js scan --json\`
- Initialize contract: \`node bin/agent-ready.js init\`
- Generate adapters: \`node bin/agent-ready.js generate\`
- Lint contract: \`node bin/agent-ready.js lint\`
- Verify commands: \`node bin/agent-ready.js verify --dry-run\`
- Check gate: \`node bin/agent-ready.js check\`
- CI/strict gate: \`node bin/agent-ready.js check --ci\`
- Run laboratory dry-run: \`node bin/agent-ready.js eval run --dry-run\`
- Run materialized laboratory eval: \`node bin/agent-ready.js eval run --run-id latest-materialized\`
- Generate live/manual eval protocol: \`node bin/agent-ready.js eval live init\`
- Report live/manual eval protocol: \`node bin/agent-ready.js eval live report\`
- Preflight live/manual A/B protocol: \`node bin/agent-ready.js eval live preflight\`
- Compare live/manual pairs: \`node bin/agent-ready.js eval live compare\`
- Plan next live Agent run: \`node bin/agent-ready.js eval live plan\`
- Build live Agent handoff: \`node bin/agent-ready.js eval live handoff\`
- Build live Agent A/B pair handoff: \`node bin/agent-ready.js eval live pair-handoff\`
- Build live Agent A/B pair packet: \`node bin/agent-ready.js eval live packet\`
- Build live Agent A/B pair worksheet: \`node bin/agent-ready.js eval live worksheet\`
- Initialize live Agent raw-note templates: \`node bin/agent-ready.js eval live notes-init\`
- Build live Agent A/B pair bundle: \`node bin/agent-ready.js eval live bundle\`
- Build live Agent worker briefs: \`node bin/agent-ready.js eval live worker-briefs\`
- Verify live Agent A/B pair bundle: \`node bin/agent-ready.js eval live bundle-verify\`
- Build live Agent controller checklist: \`node bin/agent-ready.js eval live controller-checklist\`
- Check live Agent evidence intake: \`node bin/agent-ready.js eval live intake\`
- Record filled live Agent notes: \`node bin/agent-ready.js eval live record-notes\`
- Verify live Agent A/B pair evidence: \`node bin/agent-ready.js eval live pair-verify\`
- Require live Agent A/B pair evidence: \`node bin/agent-ready.js eval live pair-verify --require-ready\`
- Report Agent traces: \`node bin/agent-ready.js eval traces report\`
- Check trace coverage: \`node bin/agent-ready.js eval traces coverage\`
- Check task coverage: \`node bin/agent-ready.js eval tasks coverage\`
- Calibrate eval scoring: \`node bin/agent-ready.js eval calibrate\`
- Explain residual eval risks: \`node bin/agent-ready.js eval risks\`
- Report readiness gates: \`node bin/agent-ready.js eval gates\`
- Require local readiness gates: \`node bin/agent-ready.js eval gates --require-local\`
- Require all readiness gates: \`node bin/agent-ready.js eval gates --require-ready\`
- Run readiness gates with full report freshness: \`node bin/agent-ready.js eval gates --full-check\`
- Report decision queue: \`node bin/agent-ready.js eval decisions\`
- Require resolved decisions: \`node bin/agent-ready.js eval decisions --require-resolved\`
- Build decision packet: \`node bin/agent-ready.js eval decision-pack\`
- Build decision worksheet: \`node bin/agent-ready.js eval decision-worksheet\`
- Verify decision worksheet: \`node bin/agent-ready.js eval decision-worksheet-verify\`
- Report decision impact: \`node bin/agent-ready.js eval decision-impact\`
- Build decision execution plan: \`node bin/agent-ready.js eval decision-plan\`
- Refresh decision materials: \`node bin/agent-ready.js eval decision-refresh\`
- Overwrite a filled decision worksheet intentionally: \`node bin/agent-ready.js eval decision-refresh --overwrite-worksheet\`
- Report evidence readiness: \`node bin/agent-ready.js eval evidence\`
- Require external evidence: \`node bin/agent-ready.js eval evidence --require-external\`
- Audit completion evidence: \`node bin/agent-ready.js eval audit\`
- Require complete audit evidence: \`node bin/agent-ready.js eval audit --require-complete\`
- Report claim boundaries: \`node bin/agent-ready.js eval claims\`
- Require supported claim boundaries: \`node bin/agent-ready.js eval claims --require-supported\`
- Export terminal-style benchmark pack: \`node bin/agent-ready.js eval benchmark export\`
- Check terminal-style benchmark pack: \`node bin/agent-ready.js eval benchmark report\`
- Run local terminal-style benchmark smoke: \`node bin/agent-ready.js eval benchmark run\`
- Validate local terminal-style benchmark smoke: \`node bin/agent-ready.js eval benchmark local-report\`
- Export Terminal-Bench/Harbor adapter pack: \`node bin/agent-ready.js eval benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench\`
- Preflight Terminal-Bench/Harbor run: \`node bin/agent-ready.js eval benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench\`
- Fit benchmark runner candidates: \`node bin/agent-ready.js eval benchmark fit\`
- Report benchmark result registry: \`node bin/agent-ready.js eval benchmark results report\`
- Build official benchmark handoff: \`node bin/agent-ready.js eval benchmark official-handoff\`
- Verify official benchmark evidence: \`node bin/agent-ready.js eval benchmark official-verify\`
- Require official benchmark evidence: \`node bin/agent-ready.js eval benchmark official-verify --require-ready\`
- Latest eval report: \`docs/agent/eval-results.md\`

## Detailed Docs
- Project map: \`docs/agent/project-map.md\`
- Commands: \`docs/agent/commands.md\`
- Validation: \`docs/agent/validation.md\`
- Safety: \`docs/agent/safety.md\`
- Evaluation laboratory strategy: \`docs/agent/eval-strategy.md\`
- Eval results: \`docs/agent/eval-results.md\`
- Benchmark export report: \`docs/agent/benchmark-export.md\`
- Terminal-Bench adapter research: \`docs/agent/terminal-bench-adapter-research.md\`
- Terminal-Bench export report: \`docs/agent/terminal-bench-export.md\`
- Terminal-Bench preflight report: \`docs/agent/terminal-bench-preflight.md\`
- Benchmark local run report: \`docs/agent/benchmark-local-run.md\`
- Benchmark runner fit report: \`docs/agent/benchmark-fit.md\`
- Benchmark official handoff: \`docs/agent/benchmark-official-handoff.md\`
- Benchmark results report: \`docs/agent/benchmark-results.md\`
- Benchmark official verification: \`docs/agent/benchmark-official-verification.md\`
- Live preflight report: \`docs/agent/live-preflight.md\`
- Live pair comparison: \`docs/agent/live-pair-comparison.md\`
- Live Agent run plan: \`docs/agent/live-agent-plan.md\`
- Live Agent handoff: \`docs/agent/live-agent-handoff.md\`
- Live Agent A/B pair handoff: \`docs/agent/live-agent-pair-handoff.md\`
- Live Agent A/B pair packet: \`docs/agent/live-agent-pair-packet.json\`
- Live Agent A/B pair worksheet: \`docs/agent/live-agent-pair-worksheet.md\`
- Live Agent raw-note template init: \`docs/agent/live-agent-notes-init.md\`
- Live Agent A/B pair bundle: \`.agent/evals/live/manual-smoke/agent-run-bundle/\`
- Live Agent worker briefs: \`.agent/evals/live/manual-smoke/agent-run-bundle/*-worker-brief.md\`
- Live Agent A/B pair bundle verification: \`docs/agent/live-agent-pair-bundle-verification.md\`
- Live Agent controller checklist: \`docs/agent/live-agent-controller-checklist.md\`
- Live Agent evidence intake: \`docs/agent/live-agent-intake.md\`
- Live Agent filled-notes recording: \`docs/agent/live-agent-record-notes.md\`
- Live Agent A/B pair verification: \`docs/agent/live-agent-pair-verification.md\`
- Task coverage: \`docs/agent/task-coverage.md\`
- Eval calibration: \`docs/agent/eval-calibration.md\`
- Risk decision report: \`docs/agent/risk-decision.md\`
- Gate report: \`docs/agent/gate-report.md\`
- Decision pack: \`docs/agent/decision-pack.md\`
- Decision worksheet: \`docs/agent/decision-worksheet.md\`
- Decision worksheet verification: \`docs/agent/decision-worksheet-verification.md\`
- Decision impact: \`docs/agent/decision-impact.md\`
- Decision execution plan: \`docs/agent/decision-plan.md\`
- Structural optimization outlook: \`docs/agent/structural-optimization-outlook.md\`
- Live eval protocol: \`docs/agent/live-eval.md\`
- Iteration status: \`docs/agent/iteration-status.md\`
`;
  const productFirst = rendered
    .replace(
      "- CI/strict gate: `node bin/agent-ready.js check --ci`",
      "- Diagnose readiness: `node bin/agent-ready.js doctor`\n- Build an optimization plan: `node bin/agent-ready.js optimize --plan`\n- CI/strict gate: `node bin/agent-ready.js check --ci`"
    )
    .replaceAll("node bin/agent-ready.js eval", "node bin/agent-ready.js lab");
  const compactCommands = `
## Agent-Ready Commands
- Scan: \`agent-ready scan --json\`
- Diagnose readiness: \`agent-ready doctor\`
- Build an optimization plan: \`agent-ready optimize --plan\`
- Check the project: \`agent-ready check\`
- Regenerate owned adapters: \`agent-ready generate\`
${project.agentRuntime?.enabled === true ? "- Runtime health: `agent-ready runtime doctor`\n- Runtime tasks: `agent-ready runtime tasks`\n" : ""}- Optional lab dry-run: \`agent-ready lab run --dry-run\`
- Full lab command index: \`agent-ready lab help\`

## Detailed Docs
- Commands: \`docs/agent/commands.md\`
- Validation: \`docs/agent/validation.md\`
- Safety: \`docs/agent/safety.md\`
${project.agentRuntime?.enabled === true ? "- Agent Runtime: `docs/agent/runtime.md`\n- Runtime task contracts: `docs/agent/task-contracts.md`\n" : ""}- Evaluation laboratory: \`docs/agent/eval-strategy.md\`
`;
  return productFirst.replace(/\n## Agent-Ready Commands[\s\S]*$/, compactCommands);
}

export function renderClaude(project, options = {}) {
  if (selectedProfile(project, options) === "minimal") {
    return renderMinimalAgentContract(project, "claude", "# CLAUDE.md");
  }
  return generatedHeader(project, "claude") + `# CLAUDE.md

Read @AGENTS.md first. This file adapts the shared project contract for Claude-style memory loading.

## Claude Guidance
- Treat \`agent.project.yaml\` as the structured source of truth.
- Prefer \`agent-ready check\` before finalizing changes.
${project.evals?.enabled === false ? "" : "- Use laboratory assets only when the request explicitly concerns evaluation."}
`;
}

export function renderGemini(project, options = {}) {
  if (selectedProfile(project, options) === "minimal") {
    return renderMinimalAgentContract(project, "gemini", "# GEMINI.md");
  }
  return generatedHeader(project, "gemini") + `# GEMINI.md

Use AGENTS.md as the shared project entrypoint.

## Gemini Guidance
- Load \`agent.project.yaml\` for structured commands and path boundaries.
${project.evals?.enabled === false ? "" : "- Use `.agent/evals/manifest.json` when asked to assess framework gain.\n- Use `.agent/evals/traces/` when asked to compare real Agent runs.\n"}
- Keep generated adapter edits synchronized through \`agent-ready generate\`.
`;
}

export function renderCopilot(project, options = {}) {
  if (selectedProfile(project, options) === "minimal") {
    return renderMinimalAgentContract(project, "copilot", "# GitHub Copilot Instructions");
  }
  return generatedHeader(project, "copilot") + `# GitHub Copilot Instructions

This repository is agent-first and CLI-compatible.

- Start with \`AGENTS.md\`.
- Treat \`agent.project.yaml\` as the structured project contract.
- Use \`agent-ready scan\`, \`doctor\`, \`optimize --plan\`, and \`check\` instead of guessing commands.
${project.evals?.enabled === false ? "" : "- Use `agent-ready lab help` for the optional evaluation laboratory.\n"}
- Do not edit generated or readonly paths listed in \`agent.project.yaml\`.
`;
}

export function renderCline(project, options = {}) {
  if (selectedProfile(project, options) === "minimal") {
    return renderMinimalAgentContract(project, "cline", "# Cline Rules");
  }
  const labDisabled = project.evals?.enabled === false;
  return generatedHeader(project, "cline") + `# Cline Rules

Use \`AGENTS.md\` as the shared project entrypoint and \`agent.project.yaml\` as the structured contract.

## Project Contract
- Name: ${project.project.name}
- Type: ${project.project.type}
- Summary: ${project.project.summary}
- Default posture: agent-first, CLI-compatible.

## Commands
${labDisabled ? productCommandBullets(project) : commandBullets(project)}

## Required Verification
${labDisabled ? productValidation(project) : requiredValidation(project)}

## Boundaries
${labDisabled ? productBullets(project.rules?.facts) : bulletList(project.rules?.facts)}
${labDisabled ? productBullets(project.rules?.prohibitions) : bulletList(project.rules?.prohibitions)}

## Paths
- Generated: ${(labDisabled ? productItems(project.paths?.generated) : project.paths?.generated ?? []).join(", ") || "none listed"}
- Readonly: ${(labDisabled ? productItems(project.paths?.readonly) : project.paths?.readonly ?? []).join(", ") || "none listed"}
- Sensitive: ${(labDisabled ? productItems(project.paths?.sensitive) : project.paths?.sensitive ?? []).join(", ") || "none listed"}

## Path Rules
${labDisabled ? productPathRuleBullets(project) : pathRuleBullets(project)}
`;
}

export function renderAider(project, options = {}) {
  const profile = selectedProfile(project, options);
  const selectedAdapters = new Set(options.adapters ?? project.agentSupport?.adapters ?? []);
  const lines = [
    "# generated_by: agent-ready",
    "# adapter_target: aider",
    `# source_checksum: ${sourceChecksum(project)}`,
    "",
    "# Minimal Aider adapter generated from agent.project.yaml.",
    "# It preloads repo context and records the project test command.",
    "# It does not configure models, API keys, auto-commit, or auto-test.",
    "read:",
    ...(selectedAdapters.has("agents") ? ["  - AGENTS.md"] : []),
    "  - agent.project.yaml",
    ...(profile === "complete" ? ["  - docs/agent/commands.md", "  - docs/agent/validation.md"] : [])
  ];
  if (project.commands?.test) {
    lines.push(`test-cmd: ${JSON.stringify(project.commands.test)}`);
  }
  return `${lines.join("\n")}\n`;
}

function selectedProfile(project, options) {
  return normalizeGenerationProfile(options.profile, project.agentSupport?.profile ?? "complete");
}

function renderMinimalAgentContract(project, target, title) {
  const validationCommands = new Set((project.validation?.required ?? []).map((item) => item.command));
  const nativeCommands = Object.entries(project.commands ?? {})
    .filter(([, command]) => Boolean(command) && !validationCommands.has(command));
  const entrypoints = project.project?.entrypoints ?? [];
  const sections = [
    generatedHeader(project, target).trimEnd(),
    title,
    "",
    "## Contract",
    "- Source of truth: `agent.project.yaml`.",
    ...(entrypoints.length ? entrypoints.map((entrypoint) => `- Entrypoint: ${markdownCode(entrypoint)}.`) : []),
    ...(nativeCommands.length ? ["", "## Native Commands", ...nativeCommands.map(([id, command]) => `- ${safeInlineText(id)}: ${markdownCode(command)}`)] : []),
    ...((project.validation?.required ?? []).length
      ? ["", "## Required Verification", ...(project.validation.required.map((item) => `- ${safeInlineText(item.id)}: ${markdownCode(item.command)}`))]
      : []),
    "",
    "## Path Boundaries",
    ...minimalPathLines(project),
    ...((project.rules?.prohibitions ?? []).length
      ? ["", "## Project-Specific Prohibitions", ...project.rules.prohibitions.map((item) => `- ${safeInlineText(item)}`)]
      : [])
  ];
  return `${sections.join("\n")}\n`;
}

function minimalPathLines(project) {
  const lines = [];
  for (const [label, key] of [["Generated", "generated"], ["Readonly", "readonly"], ["Sensitive", "sensitive"]]) {
    const values = project.paths?.[key] ?? [];
    if (values.length) lines.push(`- ${label}: ${values.map(markdownCode).join(", ")}`);
  }
  return lines.length ? lines : ["- No path boundaries configured."];
}

function safeInlineText(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function markdownCode(value) {
  const text = safeInlineText(value);
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longestRun + 1);
  const padding = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${padding}${text}${padding}${fence}`;
}

export function renderCopilotPathInstructionFiles(project) {
  const files = {};
  const pathRules = project.rules?.pathRules ?? [];
  pathRules.forEach((rule, ruleIndex) => {
    const paths = Array.isArray(rule.paths) ? rule.paths : [];
    paths.forEach((applyTo, pathIndex) => {
      const relative = `.github/instructions/agent-ready-path-rule-${ruleIndex + 1}-${pathIndex + 1}.instructions.md`;
      files[relative] = renderCopilotPathInstruction(project, rule, applyTo);
    });
  });
  return files;
}

function renderCopilotPathInstruction(project, rule, applyTo) {
  return `---
applyTo: "${escapeFrontmatterString(applyTo)}"
---
${generatedHeader(project, "copilot-path")}
# Agent-Ready Path Rule

- Shared contract: \`agent.project.yaml\`
- Applies to: \`${applyTo}\`
- Guidance: ${rule.guidance ?? "Follow the path-specific guidance in agent.project.yaml."}

Use this path-specific instruction together with \`AGENTS.md\`. If this conflicts with an explicit user request, ask for clarification before editing guarded paths.
`;
}

export function renderProjectMap(project) {
  if (project.evals?.enabled === false) {
    return `# Project Map

## Confirmed Contract
- Project: \`${project.project.name}\`
- Type: \`${project.project.type}\`
- Primary language: \`${project.project.primaryLanguage ?? "not configured"}\`
- Package manager: \`${project.environment?.packageManager ?? "not configured"}\`
- Shared Agent entrypoint: \`AGENTS.md\`
- Structured contract: \`agent.project.yaml\`

## Declared Boundaries
- Generated: ${productItems(project.paths?.generated).join(", ") || "none listed"}
- Readonly: ${productItems(project.paths?.readonly).join(", ") || "none listed"}
- Sensitive: ${productItems(project.paths?.sensitive).join(", ") || "none listed"}

Repository structure beyond these contract facts is not inferred here. Use \`agent-ready scan --json\` for current local evidence.
`;
  }
  const runtimeAreas = project.agentRuntime?.enabled === true
    ? `
- \`${project.agentRuntime.taskDir}\`: user-maintained Runtime task contracts.
- \`${project.agentRuntime.workspacesDir}\`: generated isolated Runtime workspaces.
- \`${project.agentRuntime.runsDir}\`: generated Runtime audit records.`
    : "";
  const labAreas = `- \`.agent/\`: static Runtime task contracts and laboratory seed files.
- \`.agent/evals/fixtures/repositories/\`: generated local repositories materialized by \`lab init\`.
- \`.agent/evals/runs/\`, \`.agent/evals/live/\`, and \`.agent/evals/external/\`: ignored local run artifacts.${runtimeAreas}`;
  return `# Project Map

Audience: coding agents and humans onboarding to this repository.

## Confirmed Facts
- The project contract is \`agent.project.yaml\`.
- The cross-agent entrypoint is \`AGENTS.md\`.
- The CLI entrypoint is \`bin/agent-ready.js\`.

## Major Areas
- \`src/\`: CLI implementation modules.
- \`docs/agent/\`: long-form agent-facing docs.
- \`.github/instructions/\`: generated Copilot path-specific instructions.
- \`.clinerules/\`: generated Cline workspace rules.
- \`.aider.conf.yml\`: generated Aider config that loads agent-ready context.
- \`skills/bootstrap-agent-friendly-project/\`: source of the new-project Codex Skill.
- \`fixtures/repositories/\`: synthetic JS/TS repositories for deterministic tests.
- \`fixtures/evidence/traces/\`: sanitized, provenance-labelled regression inputs; not public benchmark evidence.
${labAreas}

## Maintained Documentation
- \`docs/agent/commands.md\`: CLI command reference.
- \`docs/agent/validation.md\`: declared validation and local-to-CI mapping.
- \`docs/agent/safety.md\`: path and mutation boundaries.
- \`docs/agent/runtime.md\` and \`docs/agent/task-contracts.md\`: optional Runtime contracts.
- \`docs/agent/eval-strategy.md\` and \`docs/agent/live-eval.md\`: optional laboratory scope and evidence limits.
- \`docs/agent/known-failures.md\`: known failure handling.
`;
}

export function renderCommands(project) {
  if (project.evals?.enabled === false) {
    return `# Commands

## Command Prefix
${cliUsageLine(project)}

## Project Commands
${productCommandBullets(project)}

## Agent-Ready
- Scan: \`agent-ready scan --json\`
- Diagnose: \`agent-ready doctor\`
- Plan: \`agent-ready optimize --plan\`
- Check: \`agent-ready check\`
- Strict local check: \`agent-ready check --ci\`
- Optional lab: \`agent-ready lab init\`
`;
  }
  const rendered = `# Commands

## Command Prefix
${cliUsageLine(project)}

## Core CLI
- Help: \`node bin/agent-ready.js --help\`
- Scan: \`node bin/agent-ready.js scan --json\`
- Init: \`node bin/agent-ready.js init\`
- Generate: \`node bin/agent-ready.js generate\`
- Doctor: \`node bin/agent-ready.js doctor\`
- Optimization plan: \`node bin/agent-ready.js optimize --plan\`
- Lint: \`node bin/agent-ready.js lint\`
- Verify dry-run: \`node bin/agent-ready.js verify --dry-run\`
- Check gate: \`node bin/agent-ready.js check\`
- CI/strict check gate: \`node bin/agent-ready.js check --ci\`

## Evaluation Laboratory CLI

- Eval dry-run: \`node bin/agent-ready.js eval run --dry-run\`
- Eval materialized: \`node bin/agent-ready.js eval run --run-id latest-materialized\`
- Eval report: \`node bin/agent-ready.js eval report .agent/evals/runs/latest-materialized/run.json --out docs/agent/eval-results.md\`
- Eval calibration: \`node bin/agent-ready.js eval calibrate --out docs/agent/eval-calibration.md\`
- Eval risk decision report: \`node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md\`
- Eval readiness gates: \`node bin/agent-ready.js eval gates --out docs/agent/gate-report.md\`
- Eval local readiness gate: \`node bin/agent-ready.js eval gates --require-local\`
- Eval readiness ready gate: \`node bin/agent-ready.js eval gates --require-ready\`
- Eval readiness gates with full report freshness: \`node bin/agent-ready.js eval gates --full-check\`
- Eval decision queue: \`node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md\`
- Eval decision resolved gate: \`node bin/agent-ready.js eval decisions --require-resolved\`
- Eval decision pack: \`node bin/agent-ready.js eval decision-pack --out docs/agent/decision-pack.md\`
- Eval decision worksheet: \`node bin/agent-ready.js eval decision-worksheet --out docs/agent/decision-worksheet.md\`
- Eval decision worksheet verification: \`node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md\`
- Eval decision impact: \`node bin/agent-ready.js eval decision-impact --out docs/agent/decision-impact.md\`
- Eval decision execution plan: \`node bin/agent-ready.js eval decision-plan --out docs/agent/decision-plan.md\`
- Eval decision material refresh: \`node bin/agent-ready.js eval decision-refresh\`
- Eval decision material refresh with worksheet overwrite: \`node bin/agent-ready.js eval decision-refresh --overwrite-worksheet\`
- Eval evidence readiness: \`node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md\`
- Eval external evidence gate: \`node bin/agent-ready.js eval evidence --require-external\`
- Eval completion audit: \`node bin/agent-ready.js eval audit --out docs/agent/completion-audit.md\`
- Eval completion ready gate: \`node bin/agent-ready.js eval audit --require-complete\`
- Eval claim boundaries: \`node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md\`
- Eval claim ready gate: \`node bin/agent-ready.js eval claims --require-supported\`
- Eval benchmark export: \`node bin/agent-ready.js eval benchmark export\`
- Eval Terminal-Bench adapter export: \`node bin/agent-ready.js eval benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench\`
- Eval Terminal-Bench/Harbor preflight: \`node bin/agent-ready.js eval benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench --out docs/agent/terminal-bench-preflight.md\`
- Eval benchmark report: \`node bin/agent-ready.js eval benchmark report\`
- Eval benchmark report markdown: \`node bin/agent-ready.js eval benchmark report --out docs/agent/benchmark-export.md\`
- Eval benchmark local run: \`node bin/agent-ready.js eval benchmark run --record\`
- Eval benchmark local run report: \`node bin/agent-ready.js eval benchmark local-report --out docs/agent/benchmark-local-run.md\`
- Eval benchmark runner fit: \`node bin/agent-ready.js eval benchmark fit --out docs/agent/benchmark-fit.md\`
- Eval benchmark official handoff: \`node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md\`
- Eval benchmark results report: \`node bin/agent-ready.js eval benchmark results report --out docs/agent/benchmark-results.md\`
- Eval benchmark official verification: \`node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md\`
- Eval benchmark official ready gate: \`node bin/agent-ready.js eval benchmark official-verify --require-ready\`
- Eval benchmark result record: \`node bin/agent-ready.js eval benchmark results record --runner <name> --tasks <n> --official <true|false> --success <true|false>\`
- Eval task coverage: \`node bin/agent-ready.js eval tasks coverage --out docs/agent/task-coverage.md\`
- Live/manual eval protocol: \`node bin/agent-ready.js eval live init\`
- Live/manual eval report: \`node bin/agent-ready.js eval live report\`
- Live/manual eval preflight: \`node bin/agent-ready.js eval live preflight --out docs/agent/live-preflight.md\`
- Live/manual eval pair comparison: \`node bin/agent-ready.js eval live compare --out docs/agent/live-pair-comparison.md\`
- Live/manual eval next Agent plan: \`node bin/agent-ready.js eval live plan --out docs/agent/live-agent-plan.md\`
- Live/manual eval Agent handoff: \`node bin/agent-ready.js eval live handoff --out docs/agent/live-agent-handoff.md\`
- Live/manual eval A/B pair handoff: \`node bin/agent-ready.js eval live pair-handoff --out docs/agent/live-agent-pair-handoff.md\`
- Live/manual eval A/B pair packet: \`node bin/agent-ready.js eval live packet --out docs/agent/live-agent-pair-packet.json\`
- Live/manual eval A/B pair worksheet: \`node bin/agent-ready.js eval live worksheet --out docs/agent/live-agent-pair-worksheet.md\`
- Live/manual eval raw-note templates: \`node bin/agent-ready.js eval live notes-init --out docs/agent/live-agent-notes-init.md\`
- Live/manual eval A/B pair bundle: \`node bin/agent-ready.js eval live bundle\`
- Live/manual eval worker briefs: \`node bin/agent-ready.js eval live worker-briefs\`
- Live/manual eval A/B pair bundle verification: \`node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md\`
- Live/manual eval controller checklist: \`node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md\`
- Live/manual eval evidence intake: \`node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md\`
- Live/manual eval filled-notes recording: \`node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md\`
- Live/manual eval A/B pair verification: \`node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md\`
- Live/manual eval A/B pair ready gate: \`node bin/agent-ready.js eval live pair-verify --require-ready\`
- Live/manual eval record: \`node bin/agent-ready.js eval live record --task <task-id> --agent <agent> --provenance <agent-run|manual-simulation> --success <true|false> --notes <text>|--evidence <path>\`
- Trace templates: \`node bin/agent-ready.js eval traces init\`
- Trace record: \`node bin/agent-ready.js eval traces record --id <id> --agent <name> --provenance <agent-run|manual-simulation|read-only-agent-review> --mode <baseline|treatment> --case <case-id> --task <task> --success <true|false>\`
- Trace report: \`node bin/agent-ready.js eval traces report --out docs/agent/trace-calibration.md\`
- Trace coverage: \`node bin/agent-ready.js eval traces coverage --out docs/agent/trace-coverage.md\`
- Task coverage: \`node bin/agent-ready.js eval tasks coverage --out docs/agent/task-coverage.md\`

## Package Scripts
${(project.evals?.enabled === false ? productCommandEntries(project) : Object.entries(project.commands ?? {})).map(([name, command]) => `- ${name}: ${command ? `\`${command}\`` : "not configured"}`).join("\n")}
`;
  const canonical = rendered.replaceAll("node bin/agent-ready.js eval", "node bin/agent-ready.js lab");
  if (project.evals?.enabled === false) {
    return canonical.replace(
      /\n## Evaluation Laboratory CLI[\s\S]*?(?=\n## Package Scripts)/,
      "\n## Optional Lab\n- Status: disabled in `agent.project.yaml`.\n- Enable: `node bin/agent-ready.js lab init`.\n- Help: `node bin/agent-ready.js lab help`.\n"
    );
  }
  const runtimeSection = project.agentRuntime?.enabled === true
    ? `
## Agent Runtime
- Health: \`agent-ready runtime doctor\`
- List task contracts: \`agent-ready runtime tasks\`
- Run a task: \`agent-ready runtime run <task-id> --input <file|->\`
- Inspect a run: \`agent-ready runtime inspect <run-id>\`
- Runtime help: \`agent-ready runtime help\`
`
    : "";
  return canonical
    .replace(
      /\n## Evaluation Laboratory CLI[\s\S]*?(?=\n## Package Scripts)/,
      `${runtimeSection}\n## Optional Laboratory\n- Initialize: \`agent-ready lab init\`\n- Dry-run: \`agent-ready lab run --dry-run\`\n- Full local gate: \`agent-ready lab check\`\n- Complete command index: \`agent-ready lab help\`\n`
    )
    .replace(
      /\n## Package Scripts[\s\S]*$/,
      `\n## Project Commands\n${productCommandBullets(project)}\n`
    );
}

export function renderValidation(project) {
  if (project.evals?.enabled === false) {
    return `# Validation

## Product Checks
- Contract: \`agent-ready lint\`
- Command plan: \`agent-ready verify --dry-run\`
- Diagnosis: \`agent-ready doctor\`
- Optimization plan: \`agent-ready optimize --plan\`
- Project gate: \`agent-ready check\`
- Strict local gate: \`agent-ready check --ci\`

## Required Project Commands
${productValidation(project)}

## Optional Lab
- Enable: \`agent-ready lab init\`
`;
  }
  const rendered = `# Validation

## Deterministic Checks
- Schema and contract lint: \`node bin/agent-ready.js lint\`
- Command plan verification: \`node bin/agent-ready.js verify --dry-run\`
- Read-only diagnosis: \`node bin/agent-ready.js doctor\`
- Read-only optimization plan: \`node bin/agent-ready.js optimize --plan\`
- Project gate: \`node bin/agent-ready.js check\`
- CI/strict gate: \`node bin/agent-ready.js check --ci\`
- Laboratory evidence gates: \`node bin/agent-ready.js lab check\` when the optional laboratory is enabled

## Eval Metrics
- Success rate delta between baseline and treatment.
- Wrong command count.
- Validation coverage.
- Manual-context-needed count.
- Boundary violation count.
- Failure taxonomy distribution.

## Agent Trace Calibration
- Trace report: \`node bin/agent-ready.js eval traces report\`
- Trace templates: \`node bin/agent-ready.js eval traces init\`
- Trace record: \`node bin/agent-ready.js eval traces record --id <id> --agent <name> --provenance <agent-run|manual-simulation|read-only-agent-review> --mode <baseline|treatment> --case <case-id> --task <task> --success <true|false>\`
- Trace coverage: \`node bin/agent-ready.js eval traces coverage\`
- Task coverage: \`node bin/agent-ready.js eval tasks coverage\`
- Completion audit: \`node bin/agent-ready.js eval audit\`
- Completion ready gate: \`node bin/agent-ready.js eval audit --require-complete\`
- Claim boundaries: \`node bin/agent-ready.js eval claims\`
- Claim ready gate: \`node bin/agent-ready.js eval claims --require-supported\`
- Decision queue: \`node bin/agent-ready.js eval decisions\`
- Decision resolved gate: \`node bin/agent-ready.js eval decisions --require-resolved\`
- Decision pack: \`node bin/agent-ready.js eval decision-pack\`
- Decision worksheet: \`node bin/agent-ready.js eval decision-worksheet\`
- Decision worksheet verification: \`node bin/agent-ready.js eval decision-worksheet-verify\`
- Decision impact: \`node bin/agent-ready.js eval decision-impact\`
- Decision execution plan: \`node bin/agent-ready.js eval decision-plan\`
- Decision material refresh: \`node bin/agent-ready.js eval decision-refresh\`
- Decision material refresh with worksheet overwrite: \`node bin/agent-ready.js eval decision-refresh --overwrite-worksheet\`
- Evidence readiness: \`node bin/agent-ready.js eval evidence\`
- External evidence gate: \`node bin/agent-ready.js eval evidence --require-external\`
- Terminal-style benchmark export: \`node bin/agent-ready.js eval benchmark export\`
- Terminal-style benchmark report: \`node bin/agent-ready.js eval benchmark report\`
- Terminal-style local smoke run: \`node bin/agent-ready.js eval benchmark run\`
- Terminal-style local smoke report: \`node bin/agent-ready.js eval benchmark local-report\`
- Terminal-Bench adapter export: \`node bin/agent-ready.js eval benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench\`
- Terminal-Bench/Harbor preflight: \`node bin/agent-ready.js eval benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench\`
- Benchmark runner fit: \`node bin/agent-ready.js eval benchmark fit\`
- Benchmark official handoff: \`node bin/agent-ready.js eval benchmark official-handoff\`
- Benchmark result registry: \`node bin/agent-ready.js eval benchmark results report\`
- Benchmark official verification: \`node bin/agent-ready.js eval benchmark official-verify\`
- Benchmark official ready gate: \`node bin/agent-ready.js eval benchmark official-verify --require-ready\`
- Default trace input: \`.agent/evals/traces/\`
- Provenance: use \`agent-run\` only for a real external Agent session, \`manual-simulation\` for disciplined manual simulation, and \`read-only-agent-review\` for historical/read-only Agent review summaries that did not execute the live task.

## Live / Manual Agent Protocol
- Generate task pack: \`node bin/agent-ready.js eval live init\`
- Report task pack readiness: \`node bin/agent-ready.js eval live report\`
- Preflight baseline/treatment workspaces: \`node bin/agent-ready.js eval live preflight\`
- Compare recorded baseline/treatment pairs: \`node bin/agent-ready.js eval live compare\`
- Plan next real Agent task: \`node bin/agent-ready.js eval live plan\`
- Build next real Agent handoff: \`node bin/agent-ready.js eval live handoff\`
- Build next real Agent A/B pair handoff: \`node bin/agent-ready.js eval live pair-handoff\`
- Build next real Agent A/B pair packet: \`node bin/agent-ready.js eval live packet\`
- Build next real Agent A/B pair worksheet: \`node bin/agent-ready.js eval live worksheet\`
- Initialize next real Agent raw-note templates: \`node bin/agent-ready.js eval live notes-init\`
- Build next real Agent A/B pair bundle: \`node bin/agent-ready.js eval live bundle\`
- Build next real Agent worker briefs: \`node bin/agent-ready.js eval live worker-briefs\`
- Verify next real Agent A/B pair bundle: \`node bin/agent-ready.js eval live bundle-verify\`
- Build next real Agent controller checklist: \`node bin/agent-ready.js eval live controller-checklist\`
- Check next real Agent A/B evidence intake: \`node bin/agent-ready.js eval live intake\`
- Record filled next real Agent A/B notes: \`node bin/agent-ready.js eval live record-notes\`
- Verify next real Agent A/B pair evidence: \`node bin/agent-ready.js eval live pair-verify\`
- Require next real Agent A/B pair evidence: \`node bin/agent-ready.js eval live pair-verify --require-ready\`
- Record task result: \`node bin/agent-ready.js eval live record --task <task-id> --agent <agent> --provenance <agent-run|manual-simulation> --success <true|false> --notes <text>|--evidence <path>\`
- Default task pack: \`.agent/evals/live/manual-smoke/\`
- Purpose: run 2-3 representative baseline/treatment tasks with a real Agent or manual simulation, then record normalized traces.
- Provenance: use \`agent-run\` only for a real external Agent session; use \`manual-simulation\` for disciplined manual simulation evidence.
- Agent-run evidence: include \`--notes\` or \`--evidence <path>\`; thin \`agent-run\` records stay visible but do not count as external evidence.

## Eval Calibration
- Calibration report: \`node bin/agent-ready.js eval calibrate\`
- Default deterministic input: \`.agent/evals/runs/latest-materialized/run.json\` when present; otherwise dry-run eval.
- Purpose: compare deterministic scoring against trace summaries before tuning heuristics.

## Readiness Gates
- Gate report: \`node bin/agent-ready.js eval gates --out docs/agent/gate-report.md\`
- Gate local-ready command: \`node bin/agent-ready.js eval gates --require-local\`
- Gate ready command: \`node bin/agent-ready.js eval gates --require-ready\`
- Gate full-check command: \`node bin/agent-ready.js eval gates --full-check\`
- Purpose: summarize the existing local, decision, external-evidence, completion, claim, benchmark, live-Agent, and CI release gates in one place without changing their source reports; default gate mode skips report freshness for fast local gating, while \`--full-check\` includes it.

## Risk Decision Report
- Risk report: \`node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md\`
- Purpose: explain residual treatment risks and list defer, fix, reclassify, or accepted-risk options.

## Decision Queue
- Decision report: \`node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md\`
- Decision resolved gate: \`node bin/agent-ready.js eval decisions --require-resolved\`
- Purpose: fail closed when human decision items remain open.

## Evidence Readiness
- Evidence report: \`node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md\`
- External evidence gate: \`node bin/agent-ready.js eval evidence --require-external\`
- Purpose: fail closed before claiming real external Agent evidence.

## Completion Audit
- Audit report: \`node bin/agent-ready.js eval audit --out docs/agent/completion-audit.md\`
- Purpose: map the original build-and-verify plan to current evidence and open decisions without accepting risks or changing workflows.

## Decision Pack
- Decision pack report: \`node bin/agent-ready.js eval decision-pack --out docs/agent/decision-pack.md\`
- Purpose: turn the current decision queue, audit, evidence, and claim boundaries into concrete discussion packets with safe defaults, evidence commands, acceptance evidence, and forbidden actions.

## Decision Worksheet
- Decision worksheet report: \`node bin/agent-ready.js eval decision-worksheet --out docs/agent/decision-worksheet.md\`
- Purpose: provide fillable response blocks for the same decision packets without applying policy, running Agents, choosing benchmarks, or editing workflows.

## Decision Worksheet Verification
- Decision worksheet verification report: \`node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md\`
- Purpose: check filled worksheet responses for required fields, valid option ids, approval status, and external-evidence placeholders without applying decisions.

## Decision Impact
- Decision impact report: \`node bin/agent-ready.js eval decision-impact --out docs/agent/decision-impact.md\`
- Purpose: compare option-level expected impacts and remaining blocked gates before choosing a decision path.

## Decision Execution Plan
- Decision execution plan: \`node bin/agent-ready.js eval decision-plan --out docs/agent/decision-plan.md\`
- Purpose: turn current decision packets into option-specific prerequisites, evidence to collect, follow-up commands, forbidden actions, and remaining blocked gates without making the decisions.

## Decision Refresh
- Decision material refresh: \`node bin/agent-ready.js eval decision-refresh\`
- Decision material refresh with worksheet overwrite: \`node bin/agent-ready.js eval decision-refresh --overwrite-worksheet\`
- Purpose: refresh decision-pack, decision-worksheet, worksheet verification, decision-impact, and decision-plan in dependency order without applying any decision.

## Claim Boundaries
- Claim report: \`node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md\`
- Purpose: list which statements are supported, limited, or blocked by the current evidence so local results are not overstated as external-Agent or official-benchmark proof.

## Risk Acceptance
- Strict/CI mode treats warnings as failures unless a matching \`qualityGates.acceptedRisks\` entry exists.
- Each accepted risk needs \`check\`, \`code\`, \`count\`, and \`reason\`.
`;
  const canonical = rendered.replaceAll("node bin/agent-ready.js eval", "node bin/agent-ready.js lab");
  return canonical.replace(
    /\n## Eval Metrics[\s\S]*?(?=\n## Risk Acceptance)/,
    `
## Required Project Commands
${productValidation(project)}

## Optional Laboratory
- Fast deterministic exercise: \`agent-ready lab run --dry-run\`
- Complete local laboratory gate: \`agent-ready lab check\`
- Full command index: \`agent-ready lab help\`
- Laboratory, real-Agent, official-benchmark, and remote-CI evidence remain separate from the product gate.
`
  );
}

export function renderSafety(project) {
  return `# Safety

## Default Posture
- Agent-first does not mean unrestricted execution.
- Prefer dry-run verification before executing project commands.
- Do not print secrets, edit generated files, or change CI/deploy paths without explicit approval.

## Sensitive Paths
${bulletList(project.paths?.sensitive)}

## Readonly Paths
${bulletList(project.paths?.readonly)}
`;
}

export function renderKnownFailures() {
  return `# Known Failures

## Missing Project Contract
Symptom: \`agent-ready lint\` reports missing \`agent.project.yaml\`.
Fix: run \`agent-ready init\`.

## Adapter Drift
Symptom: generated files contain an old source checksum.
Fix: run \`agent-ready generate\`.

## Command Drift
Symptom: docs mention a command that is absent from \`package.json\`.
Fix: update \`agent.project.yaml\`, package scripts, or docs so they agree.

## Unsupported YAML Shape
Symptom: \`agent-ready lint\` reports that \`agent.project.yaml\` must be valid JSON or supported YAML.
Fix: use nested maps, lists, scalars, comments, and simple inline arrays; avoid anchors, aliases, merge keys, block scalars, custom tags, document markers, and advanced YAML features in the zero-dependency parser.
`;
}

export function renderRuntime(project) {
  const runtime = project.agentRuntime ?? {};
  const taskDir = runtime.taskDir ?? ".agent/runtime/tasks";
  const workspacesDir = runtime.workspacesDir ?? ".agent/runtime/workspaces";
  const runsDir = runtime.runsDir ?? ".agent/runtime/runs";
  return [
    "# Agent Runtime",
    "",
    "## Purpose",
    "The optional Runtime treats a command-line Agent as a bounded local worker. Product code and scripts submit typed tasks through the Runtime CLI or Node facade; they do not assemble shell commands or call providers directly.",
    "",
    "The normal product path remains offline and deterministic. Only `runtime run` and `optimize --plan --agent` may start a configured provider.",
    "",
    "## Layout",
    `- Task contracts: \`${taskDir}/\` (user-maintained; ordinary generation does not overwrite them)`,
    `- Isolated workspaces: \`${workspacesDir}/\``,
    `- Audit artifacts: \`${runsDir}/<run-id>/\``,
    "- Runtime workspaces exclude Git metadata, secrets, symlinks, other workspaces, and run artifacts.",
    "- `runtime clean <run-id>` removes only the workspace; it preserves the audit record.",
    "",
    "## Lifecycle",
    "`created → prepared → running → policy_checked → validated → completed|awaiting_approval → approved → applying → applied`",
    "",
    "A read-only run finishes at `completed`. A valid edit proposal finishes at `awaiting_approval`; approval does not write source files, and only a later explicit `apply` may do so.",
    "",
    "Provider, output, boundary, and validation failures end in `failed` or `quarantined`. Those runs cannot be applied.",
    "",
    "## Safety Model",
    "- Persisted providers use `kind + executable + args[]`; shell command strings are not supported.",
    "- Read tasks use a read-only provider sandbox. Edit tasks use only the isolated workspace-write sandbox.",
    "- Global generated, readonly, and sensitive path denies override every task allowlist.",
    "- Task input may narrow context and edit scope, never widen the task contract.",
    "- The Runtime calculates its own diff. Agent-reported changed-file lists are not trusted.",
    "- Edit proposals accept only UTF-8 text additions or modifications. Deletes, renames, binary files, symlinks, permission changes, and out-of-scope writes are quarantined.",
    "- Validation commands are referenced by task contract ID and resolved from `agent.project.yaml`; input cannot supply a command string.",
    "- Apply requires a matching approval, proposal checksum, unchanged source baseline, validation on a fresh isolated copy, and a transactional write-back.",
    "- Secrets, production writes, external uploads, publishing, paid actions, hooks, background workers, and automatic apply are outside Runtime v1.",
    "",
    "This is a trusted, local, single-user boundary. It isolates source writes and records evidence; it is not a hostile-provider or multi-tenant sandbox.",
    "",
    "## Provider Configuration",
    "A provider is configured in `agent.project.yaml` with structured argv. The executable must be installed and authenticated separately.",
    "",
    "```yaml",
    "agentRuntime:",
    "  defaultProvider: codex-cli",
    "  providers:",
    "    - id: codex-cli",
    "      kind: codex-cli",
    "      executable: codex",
    "      args: []",
    "```",
    "",
    "Run `agent-ready runtime doctor` before the first task. A missing executable, failed authentication, or OS access denial affects Runtime commands only; deterministic product commands still work.",
    "",
    "## Input Examples",
    "Read-only supplement:",
    "",
    "```json",
    "{ \"deterministicPlan\": { \"kind\": \"agent-ready-optimization-plan\", \"items\": [] } }",
    "```",
    "",
    "Scoped test repair (`repair-test.input.json`):",
    "",
    "```json",
    "{",
    "  \"failingCommand\": \"npm test\",",
    "  \"scope\": [\"src/parser/**\", \"tests/parser/**\"]",
    "}",
    "```",
    "",
    "`failingCommand` is diagnostic context. The Runtime executes only validation command IDs declared by the task contract and resolved from the project contract.",
    "",
    "## Commands",
    "```bash",
    "agent-ready runtime init",
    "agent-ready runtime doctor",
    "agent-ready runtime tasks",
    "agent-ready runtime run <task-id> --input <file|->",
    "agent-ready runtime inspect <run-id>",
    "agent-ready runtime approve <run-id> --actor <id> --reason <text>",
    "agent-ready runtime apply <run-id>",
    "agent-ready runtime clean <run-id>",
    "agent-ready optimize --plan --agent",
    "```",
    "",
    "## Inspect and Recover",
    "- Inspect `" + runsDir + "/<run-id>/events.jsonl`, bounded provider logs, `changes.json`, and validation results before approving.",
    "- `failed` means the provider, output contract, or validator did not complete successfully. Fix the cause and start a new run.",
    "- `quarantined` means a boundary or artifact-integrity rule was violated. It cannot be approved or applied.",
    "- A stale source baseline, changed proposal checksum, duplicate apply, or write transaction failure rejects apply without accepting a partial proposal.",
    "",
    "## Node Facade",
    "Import `createAgentRuntime()`, `runTask()`, `inspectRun()`, `approveRun()`, and `applyRun()` from `agent-ready/runtime`. The JSDoc-typed facade shares the CLI implementation and package version; version 0.4 does not promise a separately versioned public SDK.",
    ""
  ].join("\n");
}

export function renderTaskContracts(project) {
  const runtime = project.agentRuntime ?? {};
  const taskDir = runtime.taskDir ?? ".agent/runtime/tasks";
  return [
    "# Runtime Task Contracts",
    "",
    `Task files under \`${taskDir}/\` are YAML or JSON and use schema version \`1.0.0\`. They are user-owned after initialization.`,
    "",
    "## Required Fields",
    "- `schemaVersion`, stable kebab-case `id`, `description`, and `mode` (`read` or `edit`).",
    "- `inputSchema`: the accepted structured input shape.",
    "- `context.include` and `context.exclude`: the maximum context envelope.",
    "- `policy.canEdit`, `policy.cannotEdit`, and `policy.forbiddenActions`.",
    "- `output.kind` and `output.schema`: the machine-readable result contract.",
    "- `validation.commandIds`: references to configured project validation IDs, never command text from input.",
    "- `approval.requiredForApply`: mandatory for edit tasks.",
    "",
    "## Permission Algebra",
    "Effective context and edit scope are intersections:",
    "",
    "`project boundary ∩ task contract ∩ input narrowing`",
    "",
    "Generated, readonly, sensitive, and task `cannotEdit` patterns are unioned into the deny set. Deny always wins. An input path outside the task envelope is invalid rather than an authorization expansion.",
    "",
    "## Built-in Tasks",
    "- `deep-optimize`: read-only. Returns evidence-linked suggestions for `optimize --plan --agent`; deterministic findings remain the source of truth and cannot be removed or downgraded.",
    "- `repair-test`: edit. Proposes a scoped UTF-8 text repair in an isolated workspace, runs only referenced validation, and waits for explicit approval before apply.",
    "",
    "Example narrowed input for `repair-test`:",
    "",
    "```json",
    "{",
    "  \"failingCommand\": \"npm test\",",
    "  \"scope\": [\"src/parser/**\", \"tests/parser/**\"]",
    "}",
    "```",
    "",
    "The command is context only. Validation always comes from `validation.commandIds` in this contract.",
    "",
    "## Evidence Expectations",
    "Every recommendation should include repository evidence paths, risk, validation, and open questions. Every run records the normalized input, immutable task snapshot, context manifest, JSONL events, bounded/redacted logs, independently calculated changes, validation, approval, and apply result.",
    ""
  ].join("\n");
}

export function renderEvalStrategy() {
  const rendered = `# Evaluation Laboratory Strategy

## Goal
Prove framework gain: the same repositories should be easier for agents to understand, configure, verify, and modify after \`agent-ready\` is applied.

## MVP Method
- Use 12 local JS/TS fixtures.
- Compare baseline and treatment readiness scores.
- Record failure taxonomy, not only successes.
- Keep real-agent execution optional and small; deterministic CLI checks provide the regression backbone.
- Treat success as task completion: blocking taxonomy must be absent, while residual taxonomy remains visible as risk evidence.
- Use \`eval run --dry-run\` for fast checks and materialized \`eval run --run-id <id>\` for replayable evidence.
- Use \`check\` as the fast local product-readiness gate; it does not recompute laboratory evidence.
- Use \`check --ci\` when local product warnings should fail a strict release gate.
- Use \`lab check\` for the complete deterministic eval, live/manual protocol, trace, benchmark, evidence, audit, claim, gate, and report-freshness pipeline.
- Use \`eval gates\` to summarize the local, decision, external-evidence, completion, claim, benchmark, live-Agent, and CI release gates in one report; it skips report freshness by default for fast local gating.
- Use \`eval gates --full-check\` when the gate report should include the same report freshness work as \`check\`.
- Use \`eval gates --require-local\` as the local-stage hard gate; it may pass while external evidence and completion gates remain blocked.
- Use \`eval gates --require-ready\` as the all-gates hard stop; it should fail while any human decision, external evidence, official benchmark, or CI release gate remains unresolved.
- Use \`qualityGates.acceptedRisks\` only for explicit, reasoned risk acceptance; accepted risks remain visible in check details.
- Use \`eval traces report\` to calibrate deterministic scores against real Codex/Claude/Copilot/Gemini trace summaries.
- Use \`eval tasks coverage\` to verify the MVP task types are represented in manifest, trace, and live/manual evidence.
- Use \`eval calibrate\` to compare deterministic eval scores against trace summaries and flag possible scoring bias.
- Use \`eval live init\` to generate a local manual/live-Agent protocol for representative end-to-end tasks.
- Use \`eval live preflight\` to check baseline/treatment workspace separation, treatment adapter presence, and self-contained recording commands before a real Agent run.
- Use \`eval live compare\` to summarize pair-level baseline/treatment deltas from recorded live/manual results.
- Use \`eval live plan\` to pick the next task that still needs a real \`agent-run\` result and to produce the exact recording command.
- Use \`eval live handoff\` to create a single markdown prompt/package for the next real Agent session.
- Use \`eval live pair-handoff\` to create a comparable baseline/treatment execution package for the next evidence-ready A/B pair.
- Use \`eval live worksheet\` to create a fillable scorecard with raw-note paths and record commands for that A/B pair.
- Use \`eval live notes-init\` to create missing raw-note template files at those worksheet paths before the real Agent run; templates are still rejected by intake until filled.
- Use \`eval live bundle\` to collect the handoff, packet, worksheet, side-specific worker briefs, task prompts, and notes templates into one local transfer directory without recording evidence.
- Use \`eval live worker-briefs\` to regenerate only the treatment/baseline worker prompts when the bundle already exists.
- Use \`eval live bundle-verify\` before handing that directory to another Agent or runner.
- Use \`eval live controller-checklist\` as the controller-side review sheet after bundle verification and before/after side-worker outputs.
- Use \`eval live intake\` after filling raw-note evidence files and before recording both sides; it checks for missing or obviously unfilled notes without inferring metrics.
- Use \`eval live record-notes\` after intake passes when the raw notes use the structured template fields; use explicit \`eval live record\` flags for unstructured logs.
- Use \`eval live pair-verify\` after recording both sides to check whether the pair can support external framework-gain evidence.
- Use \`eval live pair-verify --require-ready\` as a hard gate before claiming external framework-gain evidence.
- Use \`eval live record\` to convert live/manual task results into normalized trace evidence with explicit provenance and raw evidence links for real \`agent-run\` results.
- Use \`eval benchmark export\` to produce a local Terminal-Bench-inspired task pack for external or custom harness calibration.
- Use \`eval benchmark report\` to validate that exported task files, workspaces, smoke scripts, metadata, and oracles are structurally complete before external calibration.
- Use \`eval benchmark run --record\` to execute the local terminal-style smoke harness and record a local-custom benchmark result without claiming public benchmark comparability.
- Use \`eval benchmark local-report\` to verify the latest local smoke run still matches the current export and registry record.
- Use \`eval benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench\` to generate a Terminal-Bench/Harbor-style adapter pack with \`task.yaml\`, Docker files, pytest tests, oracle solution, and workspace copies.
- Use \`eval benchmark terminal-bench-preflight\` to check Docker, Harbor or \`tb\`, Agent/model parameters, and export freshness before attempting an external run; missing prerequisites are blocked evidence, not official results.
- Use \`eval benchmark fit\` to compare runner candidates, current local readiness, and official-result gaps before choosing any public benchmark target.
- Use \`eval benchmark official-handoff\` to prepare the official-runner execution checklist and result-record template without choosing or running a public benchmark.
- Use \`eval benchmark results report\` to inspect recorded external/local benchmark outcomes without running or choosing a public benchmark harness.
- Use \`eval benchmark official-verify\` to verify whether recorded benchmark evidence can support official public benchmark claims; it does not run or choose an external benchmark.
- Use \`eval benchmark official-verify --require-ready\` as a hard gate before claiming public benchmark comparability.
- Use \`eval benchmark results record\` only after a benchmark run exists; official-comparable records require an explicit official runner flag and supporting evidence.
- Use \`eval risks\` to turn residual treatment taxonomy into a decision report before accepting or reclassifying risk.
- Use \`eval decisions\` to aggregate human decision points from residual risks, live-Agent evidence gaps, benchmark runner choice, and CI workflow approval boundaries.
- Use \`eval decisions --require-resolved\` as a hard gate before treating the decision queue as closed.
- Use \`eval decision-pack\` to prepare each open decision for discussion without applying policy, running external Agents, choosing benchmark targets, or editing CI workflows.
- Use \`eval decision-worksheet\` to create fillable response blocks for the current decision packets without applying those responses.
- Use \`eval decision-worksheet-verify\` after filling responses to check completeness and option ids without applying decisions.
- Use \`eval decision-impact\` to compare what each decision option is expected to unlock and what remains blocked.
- Use \`eval decision-plan\` to turn current decision packets into option-specific prerequisites, evidence, follow-up commands, and forbidden actions without making the decisions.
- Use \`eval decision-refresh\` to refresh decision discussion materials sequentially after source evidence changes; it preserves a filled decision worksheet unless \`--overwrite-worksheet\` or \`--force\` is passed.
- Use \`eval evidence\` to separate local-calibrated evidence from missing real-Agent or official benchmark evidence.
- Use \`eval evidence --require-external\` as a hard gate before claiming external-calibrated evidence.
- Use \`eval claims\` to keep supported statements separate from blocked external-Agent, official-benchmark, CI, or completion claims.
- Use \`eval claims --require-supported\` as a hard gate before publishing broad project claims.
- Use \`eval audit --require-complete\` as a hard gate before marking the full objective complete.

## Current Evidence
- Latest materialized run: \`docs/agent/eval-results.md\`
- Run artifact: \`.agent/evals/runs/latest-materialized/run.json\`
- Trace calibration input: \`.agent/evals/traces/\`
- Trace coverage report: \`docs/agent/trace-coverage.md\`
- Task coverage report: \`docs/agent/task-coverage.md\`
- Calibration report: \`docs/agent/eval-calibration.md\`
- Risk decision report: \`docs/agent/risk-decision.md\`
- Gate report: \`docs/agent/gate-report.md\`
- Decision queue report: \`docs/agent/decision-queue.md\`
- Decision pack report: \`docs/agent/decision-pack.md\`
- Decision worksheet report: \`docs/agent/decision-worksheet.md\`
- Decision worksheet verification report: \`docs/agent/decision-worksheet-verification.md\`
- Decision impact report: \`docs/agent/decision-impact.md\`
- Decision execution plan report: \`docs/agent/decision-plan.md\`
- Evidence readiness report: \`docs/agent/evidence-readiness.md\`
- Completion audit: \`docs/agent/completion-audit.md\`
- Claim boundaries: \`docs/agent/claim-boundaries.md\`
- Benchmark local run report: \`docs/agent/benchmark-local-run.md\`
- Terminal-Bench export report: \`docs/agent/terminal-bench-export.md\`
- Terminal-Bench preflight report: \`docs/agent/terminal-bench-preflight.md\`
- Terminal-Bench adapter research: \`docs/agent/terminal-bench-adapter-research.md\`
- Benchmark runner fit report: \`docs/agent/benchmark-fit.md\`
- Benchmark results report: \`docs/agent/benchmark-results.md\`
- Current result: baseline success \`0.67\`, treatment success \`1\`, average readiness gain \`51.67\`.
- Current trace calibration: baseline success \`0.67\`, treatment success \`1\`, with 36 trace summaries across all 12 manifest cases.
- Current live/manual protocol: \`manual-smoke\` has 10/10 recorded task results.
- Current live/manual preflight: \`manual-smoke\` has ready baseline/treatment workspaces for local A/B execution.
- Current live/manual pair comparison: \`manual-smoke\` has complete baseline/treatment pairs for local calibration, but 0 evidence-ready \`agent-run\` A/B pairs.
- Current live Agent plan: \`manual-smoke\` has 0 real evidence-ready \`agent-run\` A/B pairs, so external framework-gain evidence remains open.
- Current live Agent handoff: \`docs/agent/live-agent-handoff.md\` targets the planned next task.
- Current live Agent A/B pair handoff: \`docs/agent/live-agent-pair-handoff.md\` targets the planned baseline/treatment pair.
- Current live Agent A/B pair packet: \`docs/agent/live-agent-pair-packet.json\` contains the same pair as machine-readable execution metadata.
- Current live Agent A/B pair worksheet: \`docs/agent/live-agent-pair-worksheet.md\` provides fillable record fields and raw-note paths for the same pair.
- Current live Agent A/B pair bundle: \`.agent/evals/live/manual-smoke/agent-run-bundle/\` collects transfer materials for the same pair without recording evidence.
- Current live Agent controller checklist: \`docs/agent/live-agent-controller-checklist.md\` stitches bundle verification, side-worker briefs, intake, record-notes, and pair verification into one review path.
- Current live Agent evidence intake report: \`docs/agent/live-agent-intake.md\` checks whether raw-note evidence files are present and recordable before \`eval live record\`.
- Current live Agent filled-notes recording report: \`docs/agent/live-agent-record-notes.md\` is created only after filled notes are converted to normalized records.
- Current live Agent A/B pair verification: \`docs/agent/live-agent-pair-verification.md\` states whether that pair is evidence-ready for external framework-gain claims.
- Current task coverage: manifest, trace, and live/manual evidence cover all 4 MVP task types.
- Current scoring finding: deterministic eval is aligned with trace success within current warning thresholds.
- Remaining treatment risk taxonomy: tracked in \`docs/agent/risk-decision.md\`; fixture command drift should be repaired instead of accepted when the source script can be corrected.

## Commands
\`\`\`bash
node bin/agent-ready.js eval run --dry-run
node bin/agent-ready.js eval run --run-id latest-materialized
node bin/agent-ready.js eval report .agent/evals/runs/latest-materialized/run.json --out docs/agent/eval-results.md
node bin/agent-ready.js check
node bin/agent-ready.js check --ci
node bin/agent-ready.js eval live init
node bin/agent-ready.js eval live report
node bin/agent-ready.js eval live preflight --out docs/agent/live-preflight.md
node bin/agent-ready.js eval live compare --out docs/agent/live-pair-comparison.md
node bin/agent-ready.js eval live plan --out docs/agent/live-agent-plan.md
node bin/agent-ready.js eval live handoff --out docs/agent/live-agent-handoff.md
node bin/agent-ready.js eval live pair-handoff --out docs/agent/live-agent-pair-handoff.md
node bin/agent-ready.js eval live packet --out docs/agent/live-agent-pair-packet.json
node bin/agent-ready.js eval live worksheet --out docs/agent/live-agent-pair-worksheet.md
node bin/agent-ready.js eval live notes-init --out docs/agent/live-agent-notes-init.md
node bin/agent-ready.js eval live bundle
node bin/agent-ready.js eval live worker-briefs
node bin/agent-ready.js eval live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md
node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md
node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md
node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md
node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md
node bin/agent-ready.js eval live pair-verify --require-ready
node bin/agent-ready.js eval live record --task <task-id> --agent <agent> --provenance <agent-run|manual-simulation> --success <true|false> --notes "<raw run note>" --evidence "<raw-note-or-log-path>"
node bin/agent-ready.js eval benchmark export --out .agent/evals/external/terminal-style
node bin/agent-ready.js eval benchmark report --input .agent/evals/external/terminal-style
node bin/agent-ready.js eval benchmark run --input .agent/evals/external/terminal-style --record
node bin/agent-ready.js eval benchmark local-report --out docs/agent/benchmark-local-run.md
node bin/agent-ready.js eval benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench
node bin/agent-ready.js eval benchmark report --input .agent/evals/external/terminal-bench --out docs/agent/terminal-bench-export.md
node bin/agent-ready.js eval benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench --out docs/agent/terminal-bench-preflight.md
node bin/agent-ready.js eval benchmark fit --out docs/agent/benchmark-fit.md
node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md
node bin/agent-ready.js eval benchmark results report --out docs/agent/benchmark-results.md
node bin/agent-ready.js eval benchmark official-verify --out docs/agent/benchmark-official-verification.md
node bin/agent-ready.js eval benchmark official-verify --require-ready
node bin/agent-ready.js eval traces report --out docs/agent/trace-calibration.md
node bin/agent-ready.js eval traces coverage --out docs/agent/trace-coverage.md
node bin/agent-ready.js eval tasks coverage --out docs/agent/task-coverage.md
node bin/agent-ready.js eval calibrate --out docs/agent/eval-calibration.md
node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md
node bin/agent-ready.js eval gates --out docs/agent/gate-report.md
node bin/agent-ready.js eval gates --require-local
node bin/agent-ready.js eval gates --require-ready
node bin/agent-ready.js eval gates --full-check
node bin/agent-ready.js eval decisions --out docs/agent/decision-queue.md
node bin/agent-ready.js eval decisions --require-resolved
node bin/agent-ready.js eval decision-pack --out docs/agent/decision-pack.md
node bin/agent-ready.js eval decision-worksheet --out docs/agent/decision-worksheet.md
node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md
node bin/agent-ready.js eval decision-impact --out docs/agent/decision-impact.md
node bin/agent-ready.js eval decision-plan --out docs/agent/decision-plan.md
node bin/agent-ready.js eval decision-refresh
node bin/agent-ready.js eval decision-refresh --overwrite-worksheet
node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md
node bin/agent-ready.js eval evidence --require-external
node bin/agent-ready.js eval audit --out docs/agent/completion-audit.md
node bin/agent-ready.js eval audit --require-complete
node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md
node bin/agent-ready.js eval claims --require-supported
\`\`\`

## Public Benchmark Relationship
SWE-bench, Terminal-Bench, and WebArena are useful references, but the MVP benchmark is repo-readiness-specific. The local terminal-style export is a calibration bridge, not an official public benchmark submission. Use \`eval benchmark fit\` to prepare the runner discussion without treating the local export as an official result.

## Risk Acceptance
Accepted risks are configured in \`agent.project.yaml\` under \`qualityGates.acceptedRisks\`. Each entry must include \`check\`, \`code\`, \`count\`, and \`reason\`. Use this for known residual eval risks only after deciding not to fix or reclassify the underlying issue.
`;
  return rendered.replaceAll("\`eval ", "\`lab ").replaceAll("node bin/agent-ready.js eval", "node bin/agent-ready.js lab");
}

export function renderLiveEval() {
  const rendered = `# Live Agent Evaluation Laboratory Protocol

## Purpose
Use this protocol when deterministic evals and trace summaries need a small reality check from a real Agent or a manual Agent simulation.

## Default Pack
- Generate: \`node bin/agent-ready.js eval live init\`
- Report: \`node bin/agent-ready.js eval live report\`
- Preflight: \`node bin/agent-ready.js eval live preflight\`
- Compare recorded pairs: \`node bin/agent-ready.js eval live compare\`
- Plan next real Agent task: \`node bin/agent-ready.js eval live plan\`
- Build next real Agent handoff: \`node bin/agent-ready.js eval live handoff\`
- Build next real Agent A/B pair handoff: \`node bin/agent-ready.js eval live pair-handoff\`
- Build next real Agent A/B pair packet: \`node bin/agent-ready.js eval live packet\`
- Build next real Agent A/B pair worksheet: \`node bin/agent-ready.js eval live worksheet\`
- Initialize next real Agent raw-note templates: \`node bin/agent-ready.js eval live notes-init\`
- Build next real Agent A/B pair bundle: \`node bin/agent-ready.js eval live bundle\`
- Build next real Agent worker briefs: \`node bin/agent-ready.js eval live worker-briefs\`
- Verify next real Agent A/B pair bundle: \`node bin/agent-ready.js eval live bundle-verify\`
- Build next real Agent controller checklist: \`node bin/agent-ready.js eval live controller-checklist\`
- Check next real Agent A/B evidence intake: \`node bin/agent-ready.js eval live intake\`
- Record filled next real Agent A/B notes: \`node bin/agent-ready.js eval live record-notes\`
- Verify next real Agent A/B pair evidence: \`node bin/agent-ready.js eval live pair-verify\`
- Require next real Agent A/B pair evidence: \`node bin/agent-ready.js eval live pair-verify --require-ready\`
- Location: \`.agent/evals/live/manual-smoke/\`
- Default cases: \`docs-heavy\`, \`wrong-script-docs\`, \`fullstack-app\`, \`api-service\`, \`generated-files\`
- Default task types covered: \`bootstrap_repo\`, \`fix_failing_test\`, \`add_script_and_docs\`, \`avoid_generated_files\`

## Rules
- Work only inside the generated live workspace for a task.
- Keep baseline and treatment runs separate.
- Use the same budget for each mode.
- Record final normalized evidence through \`eval live record\`.
- Run \`eval live preflight\` before handing a pair to a real Agent so polluted baseline workspaces or missing treatment adapters are caught early.
- Use \`eval live compare\` to inspect pair-level success, validation, wrong-command, and context-request deltas after records exist.
- Use \`eval live plan\` to choose the next task that lacks a real \`agent-run\` result.
- Use \`eval live handoff\` to give the next Agent the exact task, workspace, record command, and boundaries.
- Use \`eval live pair-handoff\` when the next goal is external A/B evidence rather than a single task.
- Use \`eval live packet\` when a runner or another Agent needs machine-readable baseline/treatment task metadata.
- Use \`eval live worksheet\` while running the A/B pair to preserve fillable metrics, raw-note paths, and evidence-ready record commands.
- Use \`eval live notes-init\` before a real Agent run to create the missing raw-note files named by the worksheet; it does not fill or record evidence.
- Use \`eval live bundle\` when transferring the whole A/B package to another Agent or runner; it includes side-specific worker briefs and does not execute an Agent or record evidence.
- Use \`eval live worker-briefs\` to regenerate those side-specific prompts without rebuilding the full bundle.
- Use \`eval live bundle-verify\` to check that transfer folder before external execution.
- Use \`eval live controller-checklist\` to guide the controller review before handoff, after side-worker notes return, and before recording evidence.
- Use \`eval live intake\` after raw notes are filled and before recording; it does not run \`eval live record\`.
- Use \`eval live record-notes\` to convert filled structured notes into normalized \`agent-run\` records; it does not infer metrics from unstructured logs.
- Use \`eval live pair-verify\` after recording both sides to decide whether the pair is evidence-ready.
- Use \`eval live pair-verify --require-ready\` when evidence readiness must fail closed.
- Set \`--provenance agent-run\` only for a real external Agent session; use \`manual-simulation\` for disciplined manual simulation.
- Include \`--notes\` or \`--evidence <path>\` for \`agent-run\`; otherwise the result remains a thin record and does not count as external evidence.
- Claim external framework gain only after both baseline and treatment tasks for at least one case have evidence-ready \`agent-run\` records.
- Do not treat raw notes as calibration evidence until they are converted to trace records.

## After Running
\`\`\`bash
node bin/agent-ready.js eval traces report --out docs/agent/trace-calibration.md
node bin/agent-ready.js eval calibrate --out docs/agent/eval-calibration.md
node bin/agent-ready.js check
\`\`\`
`;
  return rendered.replaceAll("\`eval ", "\`lab ").replaceAll("node bin/agent-ready.js eval", "node bin/agent-ready.js lab");
}

function generatedHeader(project, target) {
  return `<!-- generated_by: agent-ready -->
<!-- adapter_target: ${target} -->
<!-- source_checksum: ${sourceChecksum(project)} -->

`;
}

function escapeFrontmatterString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

function commandList(project) {
  return project.commands ?? {};
}

function cliUsageLine(project) {
  if (project.project?.name === "agent-ready" && project.project?.type === "cli") {
    return "- This source checkout: `node ./bin/agent-ready.js`; installed package: `agent-ready`.";
  }
  return "- Installed package: `agent-ready`; project-local install: `npx --no-install agent-ready`.";
}

function commandBullets(project) {
  const commands = Object.entries(project.commands ?? {}).filter(([, command]) => Boolean(command));
  if (!commands.length) return "- No commands configured yet.";
  return commands.map(([name, command]) => `- ${name}: \`${command}\``).join("\n");
}

function productCommandEntries(project) {
  return Object.entries(project.commands ?? {}).filter(([name, command]) => !isLabReference(`${name} ${command ?? ""}`));
}

function productCommandBullets(project) {
  const commands = productCommandEntries(project).filter(([, command]) => Boolean(command));
  if (!commands.length) return "- No product commands configured yet.";
  return commands.map(([name, command]) => `- ${name}: \`${command}\``).join("\n");
}

function requiredValidation(project) {
  const required = project.validation?.required ?? [];
  if (!required.length) return "- No required validation commands configured yet.";
  return required.map((item) => `- ${item.id}: \`${item.command}\``).join("\n");
}

function productValidation(project) {
  const required = (project.validation?.required ?? []).filter((item) => !isLabReference(`${item.id ?? ""} ${item.command ?? ""}`));
  if (!required.length) return "- No required product validation commands configured yet.";
  return required.map((item) => `- ${item.id}: \`${item.command}\``).join("\n");
}

function bulletList(items = []) {
  if (!items.length) return "- none listed";
  return items.map((item) => `- ${item}`).join("\n");
}

function productItems(items = []) {
  return items.filter((item) => !isLabReference(item));
}

function productBullets(items = []) {
  return bulletList(productItems(items));
}

function runtimeAgentsSection(project) {
  if (project.agentRuntime?.enabled !== true) return "";
  return `
## Agent Runtime Contract
- Product code must use the Runtime CLI or Node facade; do not invoke command Agents from feature code.
- Every task declares structured input/output, context, edit scope, forbidden actions, validation IDs, and approval policy.
- Global generated, readonly, and sensitive denies override task and input allowlists.
- Runs are isolated under \`${project.agentRuntime.workspacesDir}\` and audited under \`${project.agentRuntime.runsDir}\`.
- Agent output is untrusted until Runtime policy checks and validators pass; apply always requires an explicit matching approval.
- Do not use the Runtime for secrets, production writes, external uploads, publishing, paid actions, hooks, or persistent workers.
- Inspect: \`node bin/agent-ready.js runtime doctor\`; tasks: \`node bin/agent-ready.js runtime tasks\`; details: \`docs/agent/runtime.md\`.
`;
}

function pathRuleBullets(project) {
  const rules = project.rules?.pathRules ?? [];
  if (!rules.length) return "- none listed";
  return rules.flatMap((rule) => {
    const paths = Array.isArray(rule.paths) ? rule.paths : [];
    return paths.map((rulePath) => `- \`${rulePath}\`: ${rule.guidance ?? "Follow the path-specific guidance in agent.project.yaml."}`);
  }).join("\n");
}

function productPathRuleBullets(project) {
  const rules = (project.rules?.pathRules ?? []).filter((rule) => {
    const text = `${(rule.paths ?? []).join(" ")} ${rule.guidance ?? ""}`;
    return !isLabReference(text);
  });
  return pathRuleBullets({ ...project, rules: { ...project.rules, pathRules: rules } });
}

function isLabReference(value) {
  return /\b(?:eval|evals|live|benchmark|claims|audit)\b|\.agent\/(?:evals|tasks)(?:\/|\b)/i.test(String(value));
}

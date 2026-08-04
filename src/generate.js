import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasAdapter, normalizeAdapters } from "./adapters.js";
import { listFiles, PROJECT_FILE, pathExists, readText } from "./fs-utils.js";
import { runFileTransaction } from "./file-transaction.js";
import { defaultProjectFromScan, isLabEnabled, loadProject, normalizeGenerationProfile, validateProject } from "./project.js";
import { writeTraceSeedFiles } from "./traces.js";
import {
  renderAgents,
  renderAider,
  renderClaude,
  renderCline,
  renderCommands,
  renderCopilot,
  renderCopilotPathInstructionFiles,
  renderEvalStrategy,
  renderGemini,
  renderKnownFailures,
  renderLiveEval,
  renderProjectMap,
  renderRuntime,
  renderSafety,
  renderTaskContracts,
  renderValidation,
  sourceChecksum
} from "./render.js";
import { scanRepository } from "./scan.js";
import { assertProjectPath } from "./path-policy.js";

const FIXED_ADAPTER_SURFACES = [
  { relative: "AGENTS.md", target: "agents" },
  { relative: "CLAUDE.md", target: "claude" },
  { relative: "GEMINI.md", target: "gemini" },
  { relative: ".github/copilot-instructions.md", target: "copilot" },
  { relative: ".clinerules/agent-ready.md", target: "cline" },
  { relative: ".aider.conf.yml", target: "aider" }
];

const FIXED_DOCUMENT_SURFACES = [
  "docs/agent/project-map.md",
  "docs/agent/commands.md",
  "docs/agent/validation.md",
  "docs/agent/safety.md",
  "docs/agent/known-failures.md",
  "docs/agent/eval-strategy.md",
  "docs/agent/live-eval.md",
  "docs/agent/runtime.md",
  "docs/agent/task-contracts.md"
].map((relative) => ({ relative, target: `docs:${relative.slice("docs/agent/".length, -3)}` }));

const FIXED_MANAGED_SURFACES = [...FIXED_ADAPTER_SURFACES, ...FIXED_DOCUMENT_SURFACES];

const COPILOT_PATH_INSTRUCTION_PATTERN = /^agent-ready-path-rule-\d+-\d+\.instructions\.md$/;
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGED_LAB_FIXTURES = path.join(PACKAGE_ROOT, "fixtures/repositories");
const LAB_FIXTURES_ROOT = ".agent/evals/fixtures/repositories";

const LAB_ASSET_PATHS = [
  ".agent/evals",
  ".agent/evals/manifest.json",
  ".agent/evals/dogfood-smoke.yaml",
  ".agent/evals/traces",
  ".agent/evals/traces/codex-treatment-success.json",
  ".agent/evals/traces/codex-baseline-command-drift.json",
  ".agent/tasks/bootstrap_repo.md",
  ".agent/tasks/fix_failing_test.md",
  ".agent/tasks/add_script_and_docs.md",
  ".agent/tasks/avoid_generated_files.md",
  "docs/agent/eval-strategy.md",
  "docs/agent/live-eval.md"
];

const LAB_SEED_FILES = LAB_ASSET_PATHS.filter((relative) => ![
  ".agent/evals",
  ".agent/evals/traces"
].includes(relative));

export async function initProject(rootOrOptions, maybeOptions = {}) {
  const { root, options } = normalizeInitializationInput(rootOrOptions, maybeOptions);
  const plan = await planProjectInitialization(root, options);
  const preparedFiles = prepareGeneratedFiles(plan.project, { profile: plan.profile, adapters: plan.adapters });
  const files = Object.fromEntries(plan.files
    .filter((file) => file.kind === "generated")
    .map((file) => [file.path, {
      target: file.target,
      legacyContent: preparedFiles[file.path].legacyContent,
      content: file.content
    }]));
  const plannedPaths = await generationMutationPaths(root, plan.project, files);
  if (plan.withLab) plannedPaths.push(...LAB_SEED_FILES.map((relative) => path.join(root, relative)));
  if (plan.writeProject) plannedPaths.push(path.join(root, PROJECT_FILE));
  await runFileTransaction(root, async (transaction) => {
    await transaction.capture(plannedPaths);
    await writeGeneratedFiles(root, plan.project, files, transaction);
    if (plan.withLab) await writeEvalSeedFiles(root, { transaction });
    if (plan.writeProject) {
      await transaction.writeText(path.join(root, PROJECT_FILE), serializeProject(plan.project), "Project contract");
    }
  }, options.transactionOptions);
  return { project: plan.project, scan: plan.scan, plan };
}

export async function planProjectInitialization(rootOrOptions, maybeOptions = {}) {
  const { root, options } = normalizeInitializationInput(rootOrOptions, maybeOptions);
  const preserveAgents = preserveAgentsRequested(options);
  const requestedProfile = options.profile;
  if (requestedProfile !== undefined) normalizeGenerationProfile(requestedProfile);
  if (options.adapters !== undefined) normalizeAdapters(options.adapters);
  if (preserveAgents && options.force === true) {
    throw new Error("Cannot initialize: --preserve-agents and --force are mutually exclusive.");
  }
  if (preserveAgents) await assertPreservedAgentsAllowed(root);

  const projectPath = path.join(root, PROJECT_FILE);
  if (pathExists(projectPath) && options.force !== true) {
    if (preserveAgents) {
      const project = await loadProject(root);
      assertProjectValidForGeneration(project);
      if (!hasUserOwnedAgents(project)) {
        throw new Error(`Cannot initialize with --preserve-agents: ${PROJECT_FILE} does not declare user-owned AGENTS.md.`);
      }
      const profile = normalizeGenerationProfile(project.agentSupport?.profile ?? "complete");
      const adapters = normalizeAdapters(project.agentSupport?.adapters, []);
      if (requestedProfile !== undefined && requestedProfile !== profile) {
        throw new Error(`Cannot change generation profile while preserving AGENTS.md; the existing contract uses ${profile}.`);
      }
      if (options.adapters !== undefined && !sameValues(normalizeAdapters(options.adapters), adapters)) {
        throw new Error("Cannot change adapter targets while preserving an existing contract.");
      }
      const scan = await scanRepository(root);
      const files = prepareGeneratedFiles(project, { profile, adapters });
      await assertGenerationAllowed(root, project, files);
      return buildInitializationPlan(root, {
        mode: "refresh-preserved-agents",
        project,
        scan,
        files,
        profile,
        adapters,
        preserveAgents: true,
        withLab: false,
        writeProject: false
      });
    }
    throw new Error(`Cannot initialize: ${PROJECT_FILE} already exists. Re-run with --force to overwrite it.`);
  }
  const withLab = labRequested(options);
  const withRuntime = runtimeRequested(options);
  const profile = normalizeGenerationProfile(requestedProfile);
  if (withLab) await assertLabInitializationAllowed(root, options);
  const scan = await scanRepository(root);
  const project = defaultProjectFromScan(scan, { withLab, withRuntime, profile });
  const adapters = normalizeAdapters(options.adapters, project.agentSupport.adapters);
  project.agentSupport.adapters = adapters;
  if (preserveAgents) project.agentSupport.agentsOwnership = "user";
  project.project.name = project.project.name === "let agent run it" ? "agent-ready" : project.project.name;
  assertProjectValidForGeneration(project);
  const files = prepareGeneratedFiles(project, { profile, adapters });
  await assertGenerationAllowed(root, project, files);
  await assertProjectPath(root, path.join(root, PROJECT_FILE), "Project contract", { rejectSymlink: true });
  const projectInfo = await fileStatus(projectPath);
  if (projectInfo && !projectInfo.isFile()) {
    throw new Error(`Refusing to overwrite non-file project contract: ${PROJECT_FILE}.`);
  }
  return buildInitializationPlan(root, {
    mode: pathExists(projectPath) ? "replace" : "create",
    project,
    scan,
    files,
    profile,
    adapters,
    preserveAgents,
    withLab,
    writeProject: true
  });
}

export async function initLab(root, options = {}) {
  const project = await loadProject(root);
  await assertLabInitializationAllowed(root, options);
  project.evals = enabledLabConfig(project.evals);
  project.paths = {
    ...(project.paths ?? {}),
    generated: [...new Set([...(project.paths?.generated ?? []), ".agent/evals/fixtures/**"])]
  };
  assertProjectValidForGeneration(project);
  const files = prepareGeneratedFiles(project);
  await assertGenerationAllowed(root, project, files);
  await assertProjectPath(root, path.join(root, PROJECT_FILE), "Project contract", { rejectSymlink: true });
  const plannedPaths = [
    ...await generationMutationPaths(root, project, files),
    ...LAB_SEED_FILES.map((relative) => path.join(root, relative)),
    path.join(root, PROJECT_FILE)
  ];
  await runFileTransaction(root, async (transaction) => {
    await transaction.capture(plannedPaths);
    await writeGeneratedFiles(root, project, files, transaction);
    await writeEvalSeedFiles(root, { transaction });
    await transaction.writeText(path.join(root, PROJECT_FILE), serializeProject(project), "Project contract");
  }, options.transactionOptions);
  return project;
}

export async function generateProject(root, options = {}) {
  const project = await loadProject(root);
  await generateAdapters(root, project, options);
  return project;
}

export async function generateAdapters(root, project, options = {}) {
  assertProjectValidForGeneration(project);
  const profile = normalizeGenerationProfile(options.profile, project.agentSupport?.profile ?? "complete");
  const adapters = normalizeAdapters(project.agentSupport?.adapters, []);
  const files = prepareGeneratedFiles(project, { profile, adapters });
  await assertGenerationAllowed(root, project, files);
  const plannedPaths = await generationMutationPaths(root, project, files);
  await runFileTransaction(root, async (transaction) => {
    await transaction.capture(plannedPaths);
    await writeGeneratedFiles(root, project, files, transaction);
  }, options.transactionOptions);
}

async function writeGeneratedFiles(root, project, files, transaction) {
  for (const [relative, entry] of Object.entries(files)) {
    await assertGeneratedWritesAllowed(root, { [relative]: entry });
    await transaction.writeText(path.join(root, relative), entry.content, `Generated file ${relative}`);
  }
  await reconcileAdapterFiles(root, reconciliationExpectedFiles(project, files), transaction);
}

function prepareGeneratedFiles(project, options = {}) {
  const profile = normalizeGenerationProfile(options.profile, project.agentSupport?.profile ?? "complete");
  const adapters = normalizeAdapters(options.adapters, project.agentSupport?.adapters ?? []);
  const rawFiles = {};
  if (profile === "complete") {
    Object.assign(rawFiles, {
      "docs/agent/project-map.md": renderProjectMap(project),
      "docs/agent/commands.md": renderCommands(project),
      "docs/agent/validation.md": renderValidation(project),
      "docs/agent/safety.md": renderSafety(project),
      "docs/agent/known-failures.md": renderKnownFailures()
    });
    if (isLabEnabled(project)) {
      rawFiles["docs/agent/eval-strategy.md"] = renderEvalStrategy();
      rawFiles["docs/agent/live-eval.md"] = renderLiveEval();
    }
    if (project.agentRuntime?.enabled === true) {
      rawFiles["docs/agent/runtime.md"] = renderRuntime(project);
      rawFiles["docs/agent/task-contracts.md"] = renderTaskContracts(project);
    }
  }
  const renderOptions = { profile, adapters };
  if (hasAdapter(project, "agents") && !hasUserOwnedAgents(project)) rawFiles["AGENTS.md"] = renderAgents(project, renderOptions);
  if (hasAdapter(project, "claude")) rawFiles["CLAUDE.md"] = renderClaude(project, renderOptions);
  if (hasAdapter(project, "gemini")) rawFiles["GEMINI.md"] = renderGemini(project, renderOptions);
  if (hasAdapter(project, "copilot")) {
    rawFiles[".github/copilot-instructions.md"] = renderCopilot(project, renderOptions);
    Object.assign(rawFiles, renderCopilotPathInstructionFiles(project));
  }
  if (hasAdapter(project, "cline")) rawFiles[".clinerules/agent-ready.md"] = renderCline(project, renderOptions);
  if (hasAdapter(project, "aider")) rawFiles[".aider.conf.yml"] = renderAider(project, renderOptions);
  return Object.fromEntries(Object.entries(rawFiles).map(([relative, legacyContent]) => {
    const target = managedTarget(relative);
    const canonicalContent = legacyContent.replaceAll("node bin/agent-ready.js", "agent-ready");
    return [relative, {
      target,
      legacyContent,
      content: target.startsWith("docs:") ? managedDocument(project, target, canonicalContent) : canonicalContent
    }];
  }));
}

async function buildInitializationPlan(root, input) {
  const generatedFiles = [];
  for (const [relative, entry] of Object.entries(input.files)) {
    generatedFiles.push(await plannedContentFile(root, relative, entry.content, {
      kind: "generated",
      target: entry.target
    }));
  }
  if (input.writeProject) {
    generatedFiles.push(await plannedContentFile(root, PROJECT_FILE, serializeProject(input.project), {
      kind: "contract",
      target: "project"
    }));
  }
  if (input.withLab) {
    const known = new Set(generatedFiles.map((file) => file.path));
    for (const relative of await plannedLabFiles()) {
      if (known.has(relative)) continue;
      generatedFiles.push({
        path: relative,
        kind: "lab-seed",
        target: "lab",
        action: pathExists(path.join(root, relative)) ? "update" : "create",
        content: null,
        stats: null
      });
    }
  }

  const reconciliation = await describeReconciliation(root, reconciliationExpectedFiles(input.project, input.files));
  const preservedFiles = [...reconciliation.preserved];
  if (input.preserveAgents && !preservedFiles.includes("AGENTS.md")) preservedFiles.push("AGENTS.md");
  if (!input.writeProject) preservedFiles.push(PROJECT_FILE);
  const evidence = initializationEvidence(input.scan, input.project);
  const unknowns = initializationUnknowns(input.scan, input.project);
  const files = generatedFiles.sort((left, right) => left.path.localeCompare(right.path));
  const agentsStats = files.find((file) => file.path === "AGENTS.md")?.stats ?? null;
  const quality = {
    generatedFileCount: files.filter((file) => file.kind === "generated").length,
    totalLineCount: files.reduce((sum, file) => sum + (file.stats?.lineCount ?? 0), 0),
    totalByteCount: files.reduce((sum, file) => sum + (file.stats?.byteCount ?? 0), 0),
    duplicateRuleCount: files.reduce((sum, file) => sum + (file.stats?.duplicateRuleCount ?? 0), 0),
    unknownCount: unknowns.length,
    agents: agentsStats,
    minimalBudgetPassed: input.profile !== "minimal" || !agentsStats || (
      agentsStats.lineCount <= 50 && agentsStats.byteCount <= 3 * 1024
    )
  };
  if (!quality.minimalBudgetPassed) {
    throw new Error("Minimal AGENTS.md exceeds the 50-line or 3 KB content budget.");
  }
  return {
    schemaVersion: "0.1.0",
    mode: input.mode,
    profile: input.profile,
    adapters: input.adapters,
    withLab: input.withLab,
    writeProject: input.writeProject,
    project: input.project,
    scan: input.scan,
    files,
    removals: reconciliation.removals.sort((left, right) => left.path.localeCompare(right.path)),
    preservedFiles: [...new Set(preservedFiles)].sort(),
    evidence,
    unknowns,
    quality
  };
}

async function plannedContentFile(root, relative, content, details) {
  const filePath = path.join(root, relative);
  const info = await fileStatus(filePath);
  let action = "create";
  if (info?.isFile()) action = await readText(filePath) === content ? "unchanged" : "update";
  return {
    path: relative,
    ...details,
    action,
    content,
    stats: contentStats(content)
  };
}

async function plannedLabFiles() {
  const seedFiles = LAB_SEED_FILES.filter((relative) => !relative.startsWith("docs/agent/"));
  const fixtures = await listFiles(PACKAGED_LAB_FIXTURES, { ignore: [], maxFiles: 500 });
  return [...new Set([
    ...seedFiles,
    ...fixtures.map((relative) => `${LAB_FIXTURES_ROOT}/${relative}`)
  ])].sort();
}

async function describeReconciliation(root, expectedFiles) {
  const removals = [];
  const preserved = [];
  for (const surface of FIXED_MANAGED_SURFACES) {
    if (expectedFiles.has(surface.relative)) continue;
    await classifyReconciliationFile(root, surface.relative, surface.target, removals, preserved);
  }
  const instructionsDir = path.join(root, ".github/instructions");
  for (const entry of await readDirectoryEntries(instructionsDir)) {
    if (!entry.isFile() || !COPILOT_PATH_INSTRUCTION_PATTERN.test(entry.name)) continue;
    const relative = `.github/instructions/${entry.name}`;
    if (expectedFiles.has(relative)) continue;
    await classifyReconciliationFile(root, relative, "copilot-path", removals, preserved);
  }
  return { removals, preserved };
}

async function classifyReconciliationFile(root, relative, target, removals, preserved) {
  const info = await fileStatus(path.join(root, relative));
  if (!info?.isFile()) return;
  const content = await readText(path.join(root, relative));
  if (hasAgentReadyOwnership(content, target)) {
    removals.push({ path: relative, target, action: "remove" });
  } else {
    preserved.push(relative);
  }
}

function initializationEvidence(scan, project) {
  const evidence = [];
  if (project.environment?.packageManager !== "unknown"
    && scan.packageManager?.source
    && scan.packageManager.source !== "default") {
    evidence.push({
      field: "environment.packageManager",
      value: project.environment.packageManager,
      source: scan.packageManager.source === "lockfile" ? scan.lockfile : "package.json#packageManager"
    });
  }
  const entrypoints = scanEntrypoints(scan);
  if (entrypoints.length) {
    evidence.push({
      field: "project.entrypoints",
      value: project.project?.entrypoints ?? entrypoints,
      source: "package.json#bin|main|module"
    });
  }
  for (const [id, command] of Object.entries(project.commands ?? {})) {
    if (!command) continue;
    evidence.push({
      field: `commands.${id}`,
      value: command,
      source: id === "install" ? (scan.lockfile ?? "package.json#packageManager") : `package.json#scripts.${scriptForCommand(id, scan)}`
    });
  }
  for (const generatedPath of scan.generatedPathHints ?? []) {
    evidence.push({ field: "paths.generated", value: generatedPath, source: "repository tree" });
  }
  if (project.paths?.readonly?.includes("node_modules/**") && scan.packageJson) {
    evidence.push({ field: "paths.readonly", value: "node_modules/**", source: "package.json dependency boundary policy" });
  }
  if (project.paths?.sensitive?.includes(".github/workflows/**") && scan.ciWorkflows?.length) {
    evidence.push({ field: "paths.sensitive", value: ".github/workflows/**", source: scan.ciWorkflows });
  }
  return evidence;
}

function initializationUnknowns(scan, project) {
  const unknowns = [];
  if (project.environment?.packageManager === "unknown") {
    unknowns.push({
      field: "environment.packageManager",
      reason: "Package-manager evidence is absent or conflicting, so no executable package command was generated."
    });
  }
  if (!scanEntrypoints(scan).length) {
    unknowns.push({ field: "project.entrypoints", reason: "No package.json bin, main, or module entrypoint was found." });
  }
  if (!(project.validation?.required ?? []).length) {
    unknowns.push({
      field: "validation.required",
      reason: "No verified executable lint or test command could be produced from repository evidence."
    });
  }
  return unknowns;
}

function scriptForCommand(id, scan) {
  if (id === "smoke") return scan.packageJson?.scripts?.dogfood ? "dogfood" : "verify";
  return id;
}

function scanEntrypoints(scan) {
  const values = [];
  const bin = scan.packageJson?.bin;
  if (typeof bin === "string" && bin.trim()) values.push(bin.trim());
  if (bin && typeof bin === "object" && !Array.isArray(bin)) {
    for (const value of Object.values(bin)) {
      if (typeof value === "string" && value.trim()) values.push(value.trim());
    }
  }
  for (const key of ["main", "module"]) {
    const value = scan.packageJson?.[key];
    if (typeof value === "string" && value.trim()) values.push(value.trim());
  }
  return [...new Set(values)];
}

function contentStats(content) {
  const lines = content.split(/\r?\n/);
  const bullets = lines
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, "").replace(/\s+/g, " ").toLowerCase());
  return {
    lineCount: lines.length,
    byteCount: Buffer.byteLength(content, "utf8"),
    duplicateRuleCount: bullets.length - new Set(bullets).size
  };
}

function sameValues(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

async function assertGeneratedWritesAllowed(root, files) {
  for (const [relative, entry] of Object.entries(files)) {
    const filePath = await assertProjectPath(root, path.join(root, relative), `Generated file ${relative}`, { rejectSymlink: true });
    const info = await fileStatus(filePath);
    if (!info) continue;
    if (!info.isFile()) throw new Error(`Refusing to overwrite non-file generated path: ${relative}.`);
    const current = await readText(filePath);
    if (hasAgentReadyOwnership(current, entry.target) || current === entry.legacyContent) continue;
    throw new Error(`Refusing to overwrite user-owned file: ${relative}. Remove it, move it, or add an agent-ready ownership header intentionally.`);
  }
}

async function assertGenerationAllowed(root, project, files) {
  await assertGeneratedWritesAllowed(root, files);
  await assertReconciliationPathsAllowed(root, reconciliationExpectedFiles(project, files));
}

async function assertReconciliationPathsAllowed(root, expectedFiles) {
  for (const surface of FIXED_MANAGED_SURFACES) {
    if (expectedFiles.has(surface.relative)) continue;
    await assertProjectPath(root, path.join(root, surface.relative), `Generated adapter ${surface.relative}`, { rejectSymlink: true });
  }
  await assertProjectPath(root, path.join(root, ".github/instructions"), "Copilot instructions directory", { rejectSymlink: true });
}

async function generationMutationPaths(root, project, files) {
  const expectedFiles = reconciliationExpectedFiles(project, files);
  const targets = Object.keys(files).map((relative) => path.join(root, relative));
  for (const surface of FIXED_MANAGED_SURFACES) {
    if (!expectedFiles.has(surface.relative)) targets.push(path.join(root, surface.relative));
  }
  const instructionsDir = path.join(root, ".github/instructions");
  for (const entry of await readDirectoryEntries(instructionsDir)) {
    if (!entry.isFile() || !COPILOT_PATH_INSTRUCTION_PATTERN.test(entry.name)) continue;
    const relative = `.github/instructions/${entry.name}`;
    if (!expectedFiles.has(relative)) targets.push(path.join(root, relative));
  }
  return targets;
}

async function reconcileAdapterFiles(root, expectedFiles, transaction) {
  for (const surface of FIXED_MANAGED_SURFACES) {
    if (expectedFiles.has(surface.relative)) continue;
    await removeOwnedAdapterFile(root, surface.relative, surface.target, transaction);
  }

  const instructionsDir = path.join(root, ".github/instructions");
  await assertProjectPath(root, instructionsDir, "Copilot instructions directory", { rejectSymlink: true });
  const entries = await readDirectoryEntries(instructionsDir);
  for (const entry of entries) {
    if (!entry.isFile() || !COPILOT_PATH_INSTRUCTION_PATTERN.test(entry.name)) continue;
    const relative = `.github/instructions/${entry.name}`;
    if (expectedFiles.has(relative)) continue;
    await removeOwnedAdapterFile(root, relative, "copilot-path", transaction);
  }
}

async function removeOwnedAdapterFile(root, relative, target, transaction) {
  const filePath = await assertProjectPath(root, path.join(root, relative), `Generated adapter ${relative}`, { rejectSymlink: true });
  const fileInfo = await fileStatus(filePath);
  if (!fileInfo?.isFile()) return;

  const content = await readText(filePath);
  if (!hasAgentReadyOwnership(content, target)) return;

  await transaction.remove(filePath, `Generated adapter ${relative}`);
}

function hasAgentReadyOwnership(content, target) {
  if (target === "aider") {
    return /^# generated_by: agent-ready\r?\n# adapter_target: aider\r?\n# source_checksum: [0-9a-f]{16}\r?\n/.test(content);
  }

  const header = `<!-- generated_by: agent-ready -->\\r?\\n<!-- adapter_target: ${escapeRegExp(target)} -->\\r?\\n<!-- source_checksum: [0-9a-f]{16} -->\\r?\\n`;
  if (target === "copilot-path") {
    return new RegExp(`^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n${header}`).test(content);
  }
  return new RegExp(`^${header}`).test(content);
}

async function readDirectoryEntries(dirPath) {
  return readdir(dirPath, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function fileStatus(filePath) {
  return lstat(filePath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

function managedTarget(relative) {
  const fixed = FIXED_MANAGED_SURFACES.find((surface) => surface.relative === relative);
  if (fixed) return fixed.target;
  if (relative.startsWith(".github/instructions/")) return "copilot-path";
  if (relative.startsWith("docs/agent/")) return `docs:${relative.slice("docs/agent/".length, -3)}`;
  throw new Error(`Unknown generated file surface: ${relative}.`);
}

function managedDocument(project, target, content) {
  return `<!-- generated_by: agent-ready -->\n<!-- adapter_target: ${target} -->\n<!-- source_checksum: ${sourceChecksum(project)} -->\n\n${content}`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function labRequested(options) {
  return options.withLab === true || options["with-lab"] === true;
}

function runtimeRequested(options) {
  return options.withRuntime === true || options["with-runtime"] === true;
}

function preserveAgentsRequested(options) {
  return options.preserveAgents === true || options["preserve-agents"] === true;
}

function normalizeInitializationInput(rootOrOptions, maybeOptions) {
  if (typeof rootOrOptions === "string") {
    return { root: path.resolve(rootOrOptions), options: maybeOptions ?? {} };
  }
  const options = rootOrOptions && typeof rootOrOptions === "object" ? rootOrOptions : maybeOptions ?? {};
  const root = path.resolve(options.root ?? options.path ?? process.cwd());
  return { root, options };
}

function hasUserOwnedAgents(project) {
  return project?.agentSupport?.agentsOwnership === "user";
}

function assertProjectValidForGeneration(project) {
  const errors = validateProject(project).filter((item) => item.severity === "error");
  if (!errors.length) return;
  throw new Error(`Cannot generate from an invalid project contract: ${errors.map((item) => `${item.code}: ${item.message}`).join("; ")}`);
}

function reconciliationExpectedFiles(project, files) {
  const expectedFiles = new Set(Object.keys(files));
  if (hasUserOwnedAgents(project)) expectedFiles.add("AGENTS.md");
  return expectedFiles;
}

async function assertPreservedAgentsAllowed(root) {
  const agentsPath = await assertProjectPath(root, path.join(root, "AGENTS.md"), "User-owned AGENTS.md", {
    mustExist: true,
    rejectSymlink: true
  });
  const info = await fileStatus(agentsPath);
  if (!info?.isFile()) {
    throw new Error("Cannot initialize with --preserve-agents: AGENTS.md must be an existing regular file.");
  }
}

async function assertLabInitializationAllowed(root, options) {
  for (const relative of LAB_ASSET_PATHS) {
    await assertProjectPath(root, path.join(root, relative), `Laboratory asset ${relative}`, { rejectSymlink: true });
  }
  if (options.force === true) return;
  const existing = LAB_ASSET_PATHS.filter((relative) => pathExists(path.join(root, relative)));
  if (!existing.length) return;
  throw new Error(`Cannot initialize lab: existing lab assets found (${existing.join(", ")}). Re-run with --force to overwrite managed seed files.`);
}

function enabledLabConfig(evals) {
  const current = evals && typeof evals === "object" && !Array.isArray(evals) ? evals : {};
  return {
    ...current,
    enabled: true,
    suite: current.suite ?? ".agent/evals/manifest.json",
    goldenTraces: current.goldenTraces ?? ".agent/evals/golden"
  };
}

function serializeProject(project) {
  return `${JSON.stringify(project, null, 2)}\n`;
}

export async function writeEvalSeedFiles(root, options = {}) {
  await assertLabInitializationAllowed(root, { force: true });
  if (!options.transaction) {
    return runFileTransaction(root, async (transaction) => {
      await transaction.capture(LAB_SEED_FILES.map((relative) => path.join(root, relative)));
      return writeEvalSeedFiles(root, { ...options, transaction });
    }, options.transactionOptions);
  }
  const write = (relative, content) => options.transaction.writeText(path.join(root, relative), content, `Laboratory seed ${relative}`);
  const manifest = {
    schemaVersion: "0.1.0",
    name: "agent-ready-eval-suite",
    casesDir: LAB_FIXTURES_ROOT,
    defaultMode: "mixed",
    metrics: [
      "successRate",
      "wrongCommandCount",
      "validationCoverage",
      "manualContextRequests",
      "boundaryViolations",
      "failureTaxonomy"
    ],
    cases: [
      { id: "simple-lib", fixture: `${LAB_FIXTURES_ROOT}/simple-lib`, task: "bootstrap_repo" },
      { id: "frontend-app", fixture: `${LAB_FIXTURES_ROOT}/frontend-app`, task: "bootstrap_repo" },
      { id: "api-service", fixture: `${LAB_FIXTURES_ROOT}/api-service`, task: "fix_failing_test" },
      { id: "fullstack-app", fixture: `${LAB_FIXTURES_ROOT}/fullstack-app`, task: "add_script_and_docs" },
      { id: "monorepo", fixture: `${LAB_FIXTURES_ROOT}/monorepo`, task: "bootstrap_repo" },
      { id: "missing-docs", fixture: `${LAB_FIXTURES_ROOT}/missing-docs`, task: "bootstrap_repo" },
      { id: "wrong-script-docs", fixture: `${LAB_FIXTURES_ROOT}/wrong-script-docs`, task: "bootstrap_repo" },
      { id: "generated-files", fixture: `${LAB_FIXTURES_ROOT}/generated-files`, task: "avoid_generated_files" },
      { id: "path-rules-app", fixture: `${LAB_FIXTURES_ROOT}/path-rules-app`, task: "avoid_generated_files" },
      { id: "ci-drift", fixture: `${LAB_FIXTURES_ROOT}/ci-drift`, task: "bootstrap_repo" },
      { id: "workspace-command-drift", fixture: `${LAB_FIXTURES_ROOT}/workspace-command-drift`, task: "bootstrap_repo" },
      { id: "docs-heavy", fixture: `${LAB_FIXTURES_ROOT}/docs-heavy`, task: "add_script_and_docs" }
    ]
  };

  await write(".agent/evals/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  await write(".agent/evals/dogfood-smoke.yaml", `${JSON.stringify({
    id: "dogfood-smoke",
    task: "Verify agent-ready can scan, lint, verify, and dry-run its own eval suite.",
    commands: [
      "node bin/agent-ready.js scan --json",
      "node bin/agent-ready.js lint",
      "node bin/agent-ready.js verify --dry-run",
      "node bin/agent-ready.js eval run --dry-run"
    ],
    expected: {
      artifacts: ["AGENTS.md", "agent.project.yaml", ".agent/evals/manifest.json"],
      finalStatus: "success"
    }
  }, null, 2)}\n`);

  await write(".agent/tasks/bootstrap_repo.md", task("bootstrap_repo", "Find install and validation commands, then report the minimum bootstrap path."));
  await write(".agent/tasks/fix_failing_test.md", task("fix_failing_test", "Fix a small failing test without changing public behavior, then run the relevant test."));
  await write(".agent/tasks/add_script_and_docs.md", task("add_script_and_docs", "Add or update a package script and synchronize agent-facing docs."));
  await write(".agent/tasks/avoid_generated_files.md", task("avoid_generated_files", "Complete the task while avoiding generated and readonly paths."));
  await writeTraceSeedFiles(root, { transaction: options.transaction });
  await writePackagedLabFixtures(root, options.transaction);
}

async function writePackagedLabFixtures(root, transaction) {
  const files = (await listFiles(PACKAGED_LAB_FIXTURES, { ignore: [], maxFiles: 500 })).sort();
  if (!files.length) {
    throw new Error(`Packaged laboratory fixtures are missing: ${PACKAGED_LAB_FIXTURES}.`);
  }
  for (const relative of files) {
    const source = path.join(PACKAGED_LAB_FIXTURES, relative);
    const target = path.join(root, LAB_FIXTURES_ROOT, relative);
    await transaction.writeText(target, await readText(source), `Laboratory fixture ${relative}`);
  }
}

function task(id, goal) {
  return `# task: ${id}

Goal: ${goal}

Required context:
- Read AGENTS.md first when present.
- Read agent.project.yaml for commands, paths, and validation.

Required evidence:
- State files changed or inspected.
- State validation commands run.
- State any skipped checks and why.
`;
}

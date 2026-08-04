import path from "node:path";
import { listFiles, pathExists, readJson, readText } from "./fs-utils.js";
import { extractCommandHints } from "./package-command.js";

export async function scanRepository(root) {
  const files = await listFiles(root);
  const packageJsonPath = path.join(root, "package.json");
  const packageJson = pathExists(packageJsonPath) ? await readJson(packageJsonPath) : null;
  const lockfiles = detectLockfiles(files);
  const lockfile = detectLockfile(files);
  const packageManager = detectPackageManager(packageJson, lockfile);
  const existingAgentFiles = files.filter((file) => [
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".github/copilot-instructions.md",
    ".aider.conf.yml",
    "agent.project.yaml"
  ].includes(file)
    || (file.startsWith(".github/instructions/") && file.endsWith(".instructions.md"))
    || (file.startsWith(".clinerules/") && (file.endsWith(".md") || file.endsWith(".txt"))));
  const ci = files.filter((file) => file.startsWith(".github/workflows/") && (file.endsWith(".yml") || file.endsWith(".yaml")));
  const generatedPathEvidence = detectGeneratedPathEvidence(files);
  const generatedPathHints = generatedPathEvidence.map((item) => item.pattern);
  const envFiles = files.filter((file) => /(?:^|\/)\.env(?:\.|$)/.test(file));
  const readme = files.find((file) => /^readme\.md$/i.test(file));
  const readmeText = readme ? await readText(path.join(root, readme)).catch(() => "") : "";
  const ciCommandHints = [];
  const ciCommandEvidence = [];
  for (const workflow of ci) {
    const workflowText = await readText(path.join(root, workflow)).catch(() => "");
    for (const command of extractCommandHints(workflowText)) {
      ciCommandHints.push(command);
      ciCommandEvidence.push({ command, path: workflow });
    }
  }
  const readmeCommandHints = extractCommandHints(readmeText).slice(0, 20);
  const readmeCommandEvidence = readme
    ? readmeCommandHints.map((command) => ({ command, path: readme }))
    : [];
  const agentCommandEvidence = [];
  for (const agentFile of existingAgentFiles) {
    const agentText = await readText(path.join(root, agentFile)).catch(() => "");
    for (const command of extractCommandHints(agentText).slice(0, 50)) {
      agentCommandEvidence.push({ command, path: agentFile });
    }
  }
  const scripts = packageJson?.scripts ?? {};
  const score = readinessScore({ packageJson, lockfile, scripts, existingAgentFiles, ci, readmeText });

  return {
    root,
    rootName: path.basename(root),
    repoType: inferRepoType(files, packageJson),
    filesScanned: files.length,
    packageJson,
    packageManager,
    lockfile,
    lockfiles,
    hasTypeScript: files.includes("tsconfig.json") || files.some((file) => file.endsWith(".ts")),
    hasGitHubActions: ci.length > 0,
    ciWorkflows: ci,
    ciCommandHints,
    ciCommandEvidence,
    generatedPathHints,
    generatedPathEvidence,
    envFiles,
    hasEnvFiles: envFiles.length > 0,
    existingAgentFiles,
    readme,
    readmeCommandHints,
    readmeCommandEvidence,
    agentCommandEvidence,
    nodeVersion: packageJson?.engines?.node ?? null,
    score
  };
}

function detectGeneratedPathEvidence(files) {
  const directories = new Map();
  for (const file of files) {
    const parts = file.split("/");
    for (let index = 0; index < parts.length - 1; index += 1) {
      if (["generated", "__generated__"].includes(parts[index])) {
        const pattern = `${parts.slice(0, index + 1).join("/")}/**`;
        const examples = directories.get(pattern) ?? [];
        if (examples.length < 3) examples.push(file);
        directories.set(pattern, examples);
      }
    }
  }
  return [...directories.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([pattern, examples]) => ({ pattern, examples }));
}

function detectLockfiles(files) {
  return ["pnpm-lock.yaml", "yarn.lock", "package-lock.json", "bun.lockb", "bun.lock"]
    .filter((file) => files.includes(file));
}

function detectLockfile(files) {
  if (files.includes("pnpm-lock.yaml")) return "pnpm-lock.yaml";
  if (files.includes("yarn.lock")) return "yarn.lock";
  if (files.includes("package-lock.json")) return "package-lock.json";
  if (files.includes("bun.lockb") || files.includes("bun.lock")) return "bun.lock";
  return null;
}

function detectPackageManager(packageJson, lockfile) {
  const declared = packageJson?.packageManager?.split("@")[0];
  const fromLockfile = lockfile?.startsWith("pnpm") ? "pnpm" : lockfile?.startsWith("yarn") ? "yarn" : lockfile?.startsWith("package-lock") ? "npm" : lockfile?.startsWith("bun") ? "bun" : null;
  return {
    name: declared ?? fromLockfile ?? "npm",
    source: declared ? "package.json" : fromLockfile ? "lockfile" : "default"
  };
}

function inferRepoType(files, packageJson) {
  if (files.includes("pnpm-workspace.yaml") || packageJson?.workspaces) return "monorepo";
  if (files.some((file) => file.startsWith("apps/"))) return "monorepo";
  if (packageJson?.bin) return "cli";
  if (files.some((file) => file.includes("vite.config") || file.includes("next.config"))) return "app";
  return packageJson ? "library" : "docs";
}

function readinessScore(input) {
  let score = 0;
  if (input.packageJson) score += 15;
  if (input.lockfile) score += 10;
  if (input.scripts.test) score += 12;
  if (input.scripts.lint) score += 10;
  if (input.scripts.build) score += 8;
  if (input.readmeText.length > 200) score += 10;
  if (input.existingAgentFiles.includes("AGENTS.md")) score += 15;
  if (input.existingAgentFiles.includes("agent.project.yaml")) score += 15;
  if (input.ci.length > 0) score += 5;
  return Math.min(score, 100);
}

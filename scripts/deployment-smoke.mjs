import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const releaseRoot = path.join(root, "dist", "release");
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "agent-ready-deployment-smoke-"));
const originalNpmCache = process.env.npm_config_cache;
process.env.npm_config_cache = path.join(temporaryRoot, "npm-cache");

try {
  await import("./build-release-assets.mjs");

  const skillName = "bootstrap-agent-friendly-project";
  const skillArchive = path.join(releaseRoot, `${skillName}-${packageJson.version}.zip`);
  const cliArchive = path.join(releaseRoot, `agent-ready-${packageJson.version}.tgz`);
  assert.equal(existsSync(skillArchive), true, "versioned Skill release asset is missing");
  assert.equal(existsSync(cliArchive), true, "versioned CLI release asset is missing");

  const codexHome = path.join(temporaryRoot, "codex-home");
  const skillsRoot = path.join(codexHome, "skills");
  await extractStoredZip(await readFile(skillArchive), skillsRoot);
  const installedSkill = path.join(skillsRoot, skillName);
  const installedSkillFiles = await listFiles(installedSkill);
  const expectedSkillFiles = [
    "SKILL.md",
    "agents/openai.yaml",
    "references/agent-ready-handoff.md",
    "references/project-entry-contract.md"
  ].sort((a, b) => a.localeCompare(b, "en"));
  assert.deepEqual(installedSkillFiles, expectedSkillFiles);
  const skill = await readFile(path.join(installedSkill, "SKILL.md"), "utf8");
  assert.match(skill, /^name:\s*bootstrap-agent-friendly-project$/m);
  assert.match(skill, /new code project|empty project shell|early scaffold/i);
  const skillUi = await readFile(path.join(installedSkill, "agents", "openai.yaml"), "utf8");
  assert.match(skillUi, /default_prompt:\s*"[^"]*\$bootstrap-agent-friendly-project/i);

  const npmPrefix = path.join(temporaryRoot, "npm-prefix");
  runNpm([
    "install", "--global", "--prefix", npmPrefix, "--offline", "--ignore-scripts",
    "--no-audit", "--no-fund", cliArchive
  ], root, 120000);
  const installedPackage = findInstalledPackage(npmPrefix);
  const installedBin = path.join(installedPackage, "bin", "agent-ready.js");
  assert.equal(existsSync(installedBin), true, "globally installed CLI entrypoint is missing");
  const linkedBin = process.platform === "win32"
    ? path.join(npmPrefix, "agent-ready.cmd")
    : path.join(npmPrefix, "bin", "agent-ready");
  assert.equal(existsSync(linkedBin), true, "globally installed agent-ready command is missing");
  assert.match(runInstalledCommand(linkedBin, ["--help"], temporaryRoot), /agent-ready audit/);

  const target = path.join(temporaryRoot, "user-project");
  await mkdir(target, { recursive: true });
  await writeJson(path.join(target, "package.json"), {
    name: "agent-ready-deployment-target",
    private: true,
    version: "1.0.0",
    type: "module",
    scripts: {
      test: "node -e \"process.exit(0)\"",
      lint: "node -e \"process.exit(0)\""
    }
  });
  await writeFile(path.join(target, "README.md"), "# Deployment target\n", "utf8");
  const userAgents = "# User-owned project instructions\n";
  await writeFile(path.join(target, "AGENTS.md"), userAgents, "utf8");

  const scan = runCli(installedBin, target, ["scan", "--json", "--path", target]);
  assert.equal(scan.packageJson.name, "agent-ready-deployment-target");
  const audit = runCli(installedBin, target, ["audit", "--format", "json", "--path", target]);
  assert.equal(audit.kind, "agent-ready-repository-audit");
  runCli(installedBin, target, ["init", "--preserve-agents", "--path", target]);
  const contract = JSON.parse(await readFile(path.join(target, "agent.project.yaml"), "utf8"));
  assert.equal(contract.agentSupport.agentsOwnership, "user");
  assert.equal(contract.agentSupport.profile, "minimal");
  assert.deepEqual(contract.agentSupport.adapters, ["agents"]);
  assert.equal(await readFile(path.join(target, "AGENTS.md"), "utf8"), userAgents);
  assert.equal(existsSync(path.join(target, "CLAUDE.md")), false);
  assert.equal(existsSync(path.join(target, "docs", "agent", "commands.md")), false);
  const doctor = runCli(installedBin, target, ["doctor", "--json", "--path", target]);
  assert.equal(doctor.summary.errors, 0);
  const check = runCli(installedBin, target, ["check", "--json", "--path", target]);
  assert.equal(check.ok, true);

  console.log(JSON.stringify({
    ok: true,
    version: packageJson.version,
    skill: {
      installedAt: `<CODEX_HOME>/skills/${skillName}`,
      files: installedSkillFiles.length,
      discoverable: true
    },
    cli: {
      commandLinked: true,
      helpInvoked: true
    },
    project: {
      initialized: true,
      agentsOwnership: contract.agentSupport.agentsOwnership,
      doctorErrors: doctor.summary.errors,
      checkReady: check.ok
    }
  }, null, 2));
} finally {
  if (originalNpmCache === undefined) delete process.env.npm_config_cache;
  else process.env.npm_config_cache = originalNpmCache;
  await rm(temporaryRoot, { recursive: true, force: true });
}

function findInstalledPackage(prefix) {
  const candidates = [
    path.join(prefix, "node_modules", "agent-ready"),
    path.join(prefix, "lib", "node_modules", "agent-ready")
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  assert.ok(found, "cannot locate the globally installed agent-ready package");
  return found;
}

function runCli(bin, cwd, args) {
  return JSON.parse(run(process.execPath, [bin, ...args], cwd, 120000));
}

function runInstalledCommand(command, args, cwd) {
  if (process.platform !== "win32") return run(command, args, cwd, 30000);
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "Path";
  return run(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "agent-ready", ...args], cwd, 30000, {
    [pathKey]: `${path.dirname(command)};${process.env[pathKey] ?? ""}`
  });
}

function runNpm(args, cwd, timeout = 120000) {
  return run(process.execPath, [resolveNpmCli(), ...args], cwd, timeout);
}

function run(command, args, cwd, timeout, environmentOverrides = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout,
    windowsHide: true,
    env: {
      ...process.env,
      ...environmentOverrides,
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false"
    }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function resolveNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.resolve(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("Cannot locate npm CLI for deployment smoke.");
  return found;
}

async function extractStoredZip(bytes, destinationRoot) {
  let offset = 0;
  while (offset + 4 <= bytes.length) {
    const signature = bytes.readUInt32LE(offset);
    if (signature === 0x02014b50 || signature === 0x06054b50) break;
    assert.equal(signature, 0x04034b50, "Skill archive contains an invalid local header");
    assert.equal(bytes.readUInt16LE(offset + 8), 0, "Skill archive must use stored entries");
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = bytes.subarray(nameStart, nameStart + nameLength).toString("utf8");
    const target = safeArchiveTarget(destinationRoot, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
}

function safeArchiveTarget(rootDirectory, entryName) {
  const normalized = entryName.replaceAll("\\", "/");
  assert.ok(normalized && !normalized.startsWith("/") && !normalized.includes("../"), `Unsafe Skill archive entry: ${entryName}`);
  const rootResolved = path.resolve(rootDirectory);
  const target = path.resolve(rootResolved, ...normalized.split("/"));
  assert.ok(target.startsWith(`${rootResolved}${path.sep}`), `Skill archive entry escaped the destination: ${entryName}`);
  return target;
}

async function listFiles(directory, relativeRoot = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(absolute, relativeRoot));
    else if (entry.isFile()) files.push(path.relative(relativeRoot, absolute).split(path.sep).join("/"));
  }
  return files.sort((a, b) => a.localeCompare(b, "en"));
}

async function writeJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

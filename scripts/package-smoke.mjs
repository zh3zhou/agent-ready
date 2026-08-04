import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = optionValue("--out");
const npmCli = resolveNpmCli();
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "agent-ready-package-smoke-"));

try {
  const artifacts = path.join(temporaryRoot, "artifacts");
  await mkdir(artifacts, { recursive: true });
  const pack = JSON.parse(runNpm(["pack", "--json", "--pack-destination", artifacts], root))[0];
  const packageFiles = new Set(pack.files.map((entry) => entry.path));
  assertPackageBoundary(pack, packageFiles);
  assertReadmeTargets(packageFiles, {
    "README.md": await readFile(path.join(root, "README.md"), "utf8"),
    "README.zh-CN.md": await readFile(path.join(root, "README.zh-CN.md"), "utf8")
  });

  const tarball = path.join(artifacts, pack.filename);
  assert.equal(existsSync(tarball), true, "npm pack did not create the expected tarball");

  const consumer = path.join(temporaryRoot, "consumer");
  await mkdir(consumer, { recursive: true });
  await writeJson(path.join(consumer, "package.json"), {
    name: "agent-ready-package-consumer",
    private: true,
    version: "1.0.0"
  });
  runNpm(["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", tarball], consumer, 120000);

  const installedBin = path.join(consumer, "node_modules/agent-ready/bin/agent-ready.js");
  const linkedBin = path.join(consumer, "node_modules/.bin", process.platform === "win32" ? "agent-ready.cmd" : "agent-ready");
  assert.equal(existsSync(installedBin), true, "installed CLI entrypoint is missing");
  assert.equal(existsSync(linkedBin), true, "installed package bin link is missing");
  const help = run(process.execPath, [installedBin, "--help"], consumer);
  assert.match(help, /agent-ready audit/);
  assert.match(help, /agent-ready scan/);
  assert.match(help, /agent-ready runtime/);
  const rootImport = run(process.execPath, [
    "--input-type=module",
    "-e",
    "import { auditRepository, generateProject, initProject, planProjectInitialization } from 'agent-ready'; console.log(typeof initProject, typeof generateProject, typeof auditRepository, typeof planProjectInitialization);"
  ], consumer);
  assert.equal(rootImport, "function function function function");
  const runtimeImport = run(process.execPath, [
    "--input-type=module",
    "-e",
    "import { createAgentRuntime, runTask } from 'agent-ready/runtime'; console.log(typeof createAgentRuntime, typeof runTask);"
  ], consumer);
  assert.equal(runtimeImport, "function function");

  const productTarget = path.join(temporaryRoot, "product-target");
  await createTargetProject(productTarget, "package-product-target");
  const userAgents = "# Package consumer guidance\n";
  await writeFile(path.join(productTarget, "AGENTS.md"), userAgents, "utf8");
  const scan = runCli(installedBin, productTarget, ["scan", "--path", productTarget, "--json"]);
  assert.equal(scan.packageJson.name, "package-product-target");
  const audit = runCli(installedBin, productTarget, ["audit", "--path", productTarget, "--format", "json"]);
  assert.equal(audit.kind, "agent-ready-repository-audit");
  assert.equal(Object.hasOwn(audit, "score"), false);
  const apiInit = JSON.parse(run(process.execPath, [
    "--input-type=module",
    "-e",
    "import { initProject } from 'agent-ready'; const result = await initProject(process.argv[1], { preserveAgents: true }); console.log(JSON.stringify({ name: result.project.project.name, ownership: result.project.agentSupport.agentsOwnership }));",
    productTarget
  ], consumer, 120000));
  assert.deepEqual(apiInit, { name: "package-product-target", ownership: "user" });
  assert.equal(await readFile(path.join(productTarget, "AGENTS.md"), "utf8"), userAgents);
  const doctor = runCli(installedBin, productTarget, ["doctor", "--path", productTarget, "--json"]);
  assert.equal(doctor.summary.errors, 0);
  const check = runCli(installedBin, productTarget, ["check", "--path", productTarget, "--json"]);
  assert.equal(check.ok, true);
  runCli(installedBin, productTarget, ["runtime", "init", "--path", productTarget, "--json"]);
  const tasks = runCli(installedBin, productTarget, ["runtime", "tasks", "--path", productTarget, "--json"]);
  assert.deepEqual(tasks.tasks.map((task) => task.id), ["deep-optimize", "repair-test"]);
  const generatedAgents = await readFile(path.join(productTarget, "AGENTS.md"), "utf8");
  const generatedRuntime = await readFile(path.join(productTarget, "docs/agent/runtime.md"), "utf8");
  assert.doesNotMatch(generatedAgents, /node bin\/agent-ready\.js/);
  assert.doesNotMatch(generatedRuntime, /node bin\/agent-ready\.js/);
  assert.equal(generatedAgents, userAgents);
  assert.match(generatedRuntime, /agent-ready runtime tasks/);

  const labTarget = path.join(temporaryRoot, "lab-target");
  await createTargetProject(labTarget, "package-lab-target");
  runCli(installedBin, labTarget, ["init", "--with-lab", "--path", labTarget, "--json"]);
  assert.equal(existsSync(path.join(labTarget, ".agent/evals/fixtures/repositories/simple-lib/package.json")), true);
  const labContract = JSON.parse(await readFile(path.join(labTarget, "agent.project.yaml"), "utf8"));
  assert.ok(labContract.paths.generated.includes(".agent/evals/fixtures/**"));
  const lab = runCli(installedBin, labTarget, ["lab", "run", "--dry-run", "--path", labTarget, "--json"]);
  assert.equal(lab.cases.length, 12);
  assert.equal(lab.aggregate.treatmentSuccessRate, 1);

  const summary = {
    schemaVersion: "1.0.0",
    kind: "agent-ready-package-smoke",
    package: {
      filename: pack.filename,
      packageSize: pack.size,
      unpackedSize: pack.unpackedSize,
      entryCount: pack.entryCount
    },
    smoke: {
      installed: true,
      binLinked: true,
      rootImport: true,
      runtimeImport: true,
      productCheck: check.ok,
      runtimeTasks: tasks.tasks.length,
      labCases: lab.cases.length
    },
    artifact: null
  };

  if (outputDirectory) {
    const outputRoot = path.resolve(root, outputDirectory);
    await mkdir(outputRoot, { recursive: true });
    const destination = path.join(outputRoot, pack.filename);
    await copyFile(tarball, destination);
    const digest = createHash("sha256").update(await readFile(destination)).digest("hex");
    await writeFile(`${destination}.sha256`, `${digest}  ${pack.filename}\n`, "utf8");
    summary.artifact = {
      path: path.relative(root, destination).split(path.sep).join("/"),
      sha256: digest
    };
  }

  console.log(JSON.stringify(summary, null, 2));
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}

function assertPackageBoundary(pack, files) {
  for (const required of [
    "LICENSE",
    "SECURITY.md",
    "package.json",
    "README.md",
    "README.zh-CN.md",
    "bin/agent-ready.js",
    "src/index.js",
    "src/cli.js",
    "src/runtime/index.js",
    "schema/agent-project.schema.json",
    "fixtures/repositories/simple-lib/package.json",
    "docs/agent/runtime.md",
    "docs/agent/task-contracts.md"
  ]) {
    assert.equal(files.has(required), true, `package is missing required file: ${required}`);
  }
  const allowedDocs = new Set([
    "docs/agent/runtime.md",
    "docs/agent/task-contracts.md",
    "docs/agent/known-failures.md"
  ]);
  const unexpected = pack.files.map((entry) => entry.path).filter((file) => !(
    file === "package.json"
    || file === "LICENSE"
    || file === "README.md"
    || file === "README.zh-CN.md"
    || file === "SECURITY.md"
    || file.startsWith("bin/")
    || file.startsWith("src/")
    || file.startsWith("schema/")
    || file.startsWith("fixtures/repositories/")
    || file.startsWith("docs/research/")
    || allowedDocs.has(file)
  ));
  assert.deepEqual(unexpected, [], `package contains files outside the release allowlist: ${unexpected.join(", ")}`);
  assert.ok(pack.entryCount <= 130, `package entry count is unexpectedly high: ${pack.entryCount}`);
  assert.ok(pack.unpackedSize <= 2 * 1024 * 1024, `package is unexpectedly large: ${pack.unpackedSize}`);
}

function assertReadmeTargets(files, readmes) {
  for (const [readme, contents] of Object.entries(readmes)) {
    for (const match of contents.matchAll(/\]\((\.\/[^)#?]+)(?:[?#][^)]*)?\)/g)) {
      const target = match[1].replace(/^\.\//, "").replace(/\/$/, "");
      const present = files.has(target) || [...files].some((file) => file.startsWith(`${target}/`));
      assert.equal(present, true, `${readme} links to a path missing from the npm package: ${match[1]}`);
    }
  }
}

async function createTargetProject(directory, name) {
  await mkdir(directory, { recursive: true });
  await writeJson(path.join(directory, "package.json"), {
    name,
    private: true,
    version: "1.0.0",
    type: "module",
    scripts: {
      test: "node -e \"process.exit(0)\"",
      lint: "node -e \"process.exit(0)\""
    }
  });
  await writeFile(path.join(directory, "README.md"), `# ${name}\n`, "utf8");
}

function runCli(bin, cwd, args) {
  return JSON.parse(run(process.execPath, [bin, ...args], cwd, 120000));
}

function runNpm(args, cwd, timeout = 120000) {
  return run(process.execPath, [npmCli, ...args], cwd, timeout);
}

function run(command, args, cwd, timeout = 30000) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout,
    env: {
      ...process.env,
      npm_config_cache: path.join(temporaryRoot, "npm-cache"),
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
  if (!found) throw new Error("Cannot locate npm CLI for package smoke.");
  return found;
}

function optionValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a path.`);
  return value;
}

async function writeJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

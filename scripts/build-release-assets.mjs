import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
assert.match(packageJson.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, "Package version must be valid semantic version text");
assert.equal(packageJson.private, true, "Development preview assets must not be npm-publishable");
assert.equal(packageJson.publishConfig, undefined, "Development preview must not declare npm publication settings");

const output = path.join(root, "dist", "release");
assert.equal(path.relative(root, output).split(path.sep).join("/"), "dist/release", "Release output escaped the repository");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const temporary = await mkdtemp(path.join(os.tmpdir(), "agent-ready-release-"));
try {
  const pack = JSON.parse(runNpm(["pack", "--json", "--pack-destination", temporary]))[0];
  const packed = path.join(temporary, pack.filename);
  const cliVersioned = `agent-ready-${packageJson.version}.tgz`;
  assert.equal(pack.filename, cliVersioned, "npm pack filename does not match package version");
  await copyFile(packed, path.join(output, cliVersioned));
  await copyFile(packed, path.join(output, "agent-ready.tgz"));

  const skillName = "bootstrap-agent-friendly-project";
  const skillRoot = path.join(root, "skills", skillName);
  const zip = createZip(await archiveEntries(skillRoot, skillName));
  const skillVersioned = `${skillName}-${packageJson.version}.zip`;
  await writeFile(path.join(output, skillVersioned), zip);
  await writeFile(path.join(output, `${skillName}.zip`), zip);

  const assets = [cliVersioned, "agent-ready.tgz", skillVersioned, `${skillName}.zip`];
  const result = [];
  for (const asset of assets) {
    const bytes = await readFile(path.join(output, asset));
    const digest = createHash("sha256").update(bytes).digest("hex");
    await writeFile(path.join(output, `${asset}.sha256`), `${digest}  ${asset}\n`, "utf8");
    result.push({ name: asset, bytes: bytes.length, sha256: digest });
  }

  console.log(JSON.stringify({ version: packageJson.version, output: "dist/release", assets: result }, null, 2));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

async function archiveEntries(directory, prefix) {
  const entries = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    const archivePath = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) entries.push(...await archiveEntries(absolute, archivePath));
    else if (entry.isFile()) entries.push({ name: archivePath.replaceAll("\\", "/"), data: await readFile(absolute) });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + entry.data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function runNpm(args) {
  const npmCli = resolveNpmCli();
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    env: {
      ...process.env,
      npm_config_cache: path.join(temporary, "npm-cache"),
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false"
    }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}

function resolveNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.resolve(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("Cannot locate npm CLI for release build.");
  return found;
}

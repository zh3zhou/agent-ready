import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile, cp, rm } from "node:fs/promises";
import path from "node:path";

export const PROJECT_FILE = "agent.project.yaml";

export function toPosix(value) {
  return value.split(path.sep).join("/");
}

export function pathExists(filePath) {
  return existsSync(filePath);
}

export async function readText(filePath) {
  return readFile(filePath, "utf8");
}

export async function readJson(filePath) {
  return JSON.parse(await readText(filePath));
}

export async function ensureDir(dirPath) {
  await mkdir(dirPath, { recursive: true });
}

export async function removeDir(dirPath) {
  await rm(dirPath, { recursive: true, force: true });
}

export async function writeTextFile(filePath, content) {
  await ensureDir(path.dirname(filePath));
  await writeFile(filePath, content, "utf8");
}

export async function writeJsonFile(filePath, value) {
  await writeTextFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function checksum(value) {
  return createHash("sha256").update(typeof value === "string" ? value : stableStringify(value)).digest("hex").slice(0, 16);
}

export async function listFiles(root, options = {}) {
  const ignore = new Set(options.ignore ?? [
    "node_modules",
    ".git",
    "dist",
    "coverage",
    ".agent/evals/runs",
    ".agent/evals/live",
    ".agent/evals/external",
    ".agent/evals/fixtures",
    ".agent/runtime/runs",
    ".agent/runtime/workspaces"
  ]);
  const maxFiles = options.maxFiles ?? 2000;
  const files = [];

  async function walk(dir) {
    if (files.length >= maxFiles) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const fullPath = path.join(dir, entry.name);
      const relative = toPosix(path.relative(root, fullPath));
      if (!relative || ignore.has(relative) || ignore.has(entry.name)) continue;
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else {
        if (files.length >= maxFiles) break;
        files.push(relative);
      }
    }
  }

  await walk(root);
  return files;
}

export async function copyDir(source, target, options = {}) {
  await ensureDir(path.dirname(target));
  await cp(source, target, {
    recursive: true,
    force: true,
    filter: (sourcePath) => {
      const base = path.basename(sourcePath);
      if (["node_modules", ".git", "dist", "coverage"].includes(base)) return false;
      if (options.excludeSensitive && isSensitiveLocalFile(base)) return false;
      return true;
    }
  });
}

function isSensitiveLocalFile(base) {
  return /^\.env(?:\..*)?$/i.test(base)
    || [".npmrc", ".yarnrc"].includes(base.toLowerCase())
    || /\.(?:pem|key)$/i.test(base);
}

export async function fileStat(filePath) {
  return stat(filePath).catch(() => null);
}

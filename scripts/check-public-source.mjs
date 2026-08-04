import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const forbiddenPrefixes = [
  "node_modules/",
  "dist/",
  "coverage/",
  ".agent/evals/runs/",
  ".agent/evals/external/",
  ".agent/evals/fixtures/",
  ".agent/evals/live/",
  ".agent/evals/traces/",
  ".agent/evals/studies/",
  ".agent/evals/tools/",
  ".agent/product-pilot/",
  ".agent/runtime/runs/",
  ".agent/runtime/workspaces/"
];
const privateResearchFiles = new Set([
  "docs/research/claims.json",
  "docs/research/public-case-results.md",
  "docs/research/public-cases.json",
  "docs/research/study-protocol.md",
  "scripts/demo-chalk.mjs",
  "src/codex-study.js",
  "src/formal-pilot.js",
  "src/public-case-runner.js",
  "src/study-network-policy.js"
]);
const sourceFiles = await listSourceFiles();
const errors = [];
const releaseAsset = /(?:^|\/)(?:agent-ready(?:-[0-9]+\.[0-9]+\.[0-9]+)?\.tgz|bootstrap-agent-friendly-project(?:-[0-9]+\.[0-9]+\.[0-9]+)?\.zip)(?:\.sha256)?$/;
const localAbsolutePaths = [
  /\b[A-Za-z]:\\+(?:Users|Documents and Settings|项目文件)\\+/,
  /\/(?:Users|home)\/[A-Za-z0-9._-]+\//
];
const escapedWindowsPathFixture = ["{\"path\":\"E:", "\\\\", "项目文件", "\\\\", "private\"}"].join("");
assert.equal(localAbsolutePaths[0].test(escapedWindowsPathFixture), true, "Escaped Windows paths must be detected");
const likelySecrets = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  new RegExp(`gh${"p"}_[A-Za-z0-9]{36,}`),
  new RegExp(`gh${"o"}_[A-Za-z0-9]{36,}`),
  new RegExp(`${"sk"}-(?:proj-)?[A-Za-z0-9_-]{32,}`),
  new RegExp(`AK${"IA"}[0-9A-Z]{16}`),
  new RegExp(`xo${"xb"}-[A-Za-z0-9-]{20,}`)
];
const textExtensions = new Set([
  "", ".cjs", ".css", ".html", ".js", ".json", ".jsx", ".md", ".mjs",
  ".sh", ".ts", ".tsx", ".txt", ".yaml", ".yml"
]);

for (const file of sourceFiles) {
  const normalized = file.split(path.sep).join("/");
  if (forbiddenPrefixes.some((prefix) => normalized.startsWith(prefix))) {
    errors.push(`${normalized}: generated, runtime, or local-only directory must not be public source`);
  }
  if (privateResearchFiles.has(normalized)
    || /^scripts\/(?:public-case|study-).+\.mjs$/.test(normalized)) {
    errors.push(`${normalized}: unpublished research implementation must remain outside public source history`);
  }
  if (releaseAsset.test(normalized)) {
    errors.push(`${normalized}: release assets belong under ignored dist/release, not public source`);
  }
  if (/^\.env(?:\.|$)/.test(normalized) && normalized !== ".env.example") {
    errors.push(`${normalized}: environment files must not be public source`);
  }

  if (!textExtensions.has(path.extname(normalized).toLowerCase())) continue;
  const contents = await readFile(path.join(root, file), "utf8");
  for (const pattern of localAbsolutePaths) {
    if (pattern.test(contents)) errors.push(`${normalized}: contains a local absolute path`);
  }
  for (const pattern of likelySecrets) {
    if (pattern.test(contents)) errors.push(`${normalized}: contains a likely secret`);
  }
}

const readme = await readFile(path.join(root, "README.md"), "utf8");
assert.match(readme, /fixtures are synthetic local test cases/i, "README.md must identify repository fixtures as synthetic local test cases");
assert.match(readme, /not public benchmark evidence/i, "README.md must state that fixtures are not public benchmark evidence");
assert.match(readme, /Development Preview/i, "README.md must identify the source-only development preview");
assert.match(readme, /git clone --branch preview\/v0\.6 --single-branch/, "README.md must use the preview branch in its source install path");
assert.doesNotMatch(readme, /\bnpx\s+(?:--yes\s+)?agent-ready\b/i, "README.md must not advertise an unpublished npm command");
const fixtureNotice = await readFile(path.join(root, "fixtures", "README.md"), "utf8");
assert.match(fixtureNotice, /synthetic, intentionally small JS\/TS repositories/i, "fixtures/README.md must identify synthetic repository fixtures");
assert.match(fixtureNotice, /not public or external benchmark evidence/i, "fixtures/README.md must bound the trace evidence claim");

const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
assert.equal(packageJson.version, "0.6.0-development-preview.0", "Unexpected development-preview version");
assert.equal(packageJson.private, true, "Development preview must block npm publication");
assert.equal(packageJson.publishConfig, undefined, "Development preview must not declare npm publication settings");
assert.equal(Object.keys(packageJson.scripts).some((name) => name.startsWith("study:") || name.startsWith("cases:")), false, "Public package scripts must not expose private study runners");
assert.equal(packageJson.license, "MIT", "Package license must be MIT");
assert.equal(packageJson.repository?.url, "git+https://github.com/zh3zhou/agent-ready.git", "Repository metadata points to an unexpected remote");
const packageLock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
assert.equal(packageLock.version, packageJson.version, "package-lock.json version must match package.json");
assert.equal(packageLock.packages?.[""]?.version, packageJson.version, "Root lockfile package version must match package.json");

if (errors.length > 0) {
  throw new Error(`Public source check failed:\n- ${errors.join("\n- ")}`);
}

console.log(JSON.stringify({ ok: true, filesChecked: sourceFiles.length }, null, 2));

async function listSourceFiles() {
  const files = new Set(await walk(root));
  try {
    const output = execFileSync("git", ["-C", root, "ls-files", "-z"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    for (const file of output.split("\0").filter(Boolean)) files.add(file);
  } catch {
    // A public-source tree can be checked before its first git init.
  }
  return [...files].sort();
}

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(root, absolute);
    const normalized = relative.split(path.sep).join("/");
    if (entry.isDirectory()) {
      if ([".git", "node_modules", "dist", "coverage"].includes(entry.name)) continue;
      if (forbiddenPrefixes.some((prefix) => `${normalized}/`.startsWith(prefix))) continue;
      files.push(...await walk(absolute));
      continue;
    }
    if (entry.isFile() || (await stat(absolute)).isFile()) files.push(normalized);
  }
  return files;
}

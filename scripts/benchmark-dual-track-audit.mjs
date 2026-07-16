import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? path.join(process.env.TEMP ?? process.env.TMP ?? ".", "agent-ready-harbor-ab-current"));
const entries = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const baselines = entries.filter((name) => name.endsWith("-baseline"));
const findings = [];
const pairs = [];

for (const baselineName of baselines) {
  const caseId = baselineName.slice(0, -"-baseline".length);
  const treatmentName = `${caseId}-treatment`;
  const baselineRoot = path.join(root, baselineName);
  const treatmentRoot = path.join(root, treatmentName);
  if (!entries.includes(treatmentName)) {
    findings.push(`${caseId}: missing treatment task`);
    continue;
  }
  const baselineTest = path.join(baselineRoot, "tests", "test.sh");
  const treatmentTest = path.join(treatmentRoot, "tests", "test.sh");
  const [baselineBytes, treatmentBytes] = await Promise.all([readFile(baselineTest), readFile(treatmentTest)]);
  const testSame = checksum(baselineBytes) === checksum(treatmentBytes);
  const rewardMarker = baselineBytes.includes(Buffer.from("/logs/verifier/reward.txt"));
  const generatedFiles = await existingFiles(treatmentRoot, [
    "environment/workspace/AGENTS.md",
    "environment/workspace/CLAUDE.md",
    "environment/workspace/GEMINI.md",
    "environment/workspace/.github/copilot-instructions.md",
    "environment/workspace/.clinerules/agent-ready.md",
    "environment/workspace/.aider.conf.yml",
    "environment/workspace/docs/agent/commands.md",
    "environment/workspace/docs/agent/project-map.md",
    "environment/workspace/docs/agent/validation.md",
    "environment/workspace/docs/agent/safety.md"
  ]);
  const generatedText = (await Promise.all(generatedFiles.map((file) => readFile(file, "utf8")))).join("\n");
  const labLeak = /(?:\beval run\b|\blive pair\b|\bbenchmark\b|\bclaims\b|\baudit\b|\.agent[\\/]evals)/i.test(generatedText);
  if (!testSame) findings.push(`${caseId}: baseline/treatment verifier mismatch`);
  if (!rewardMarker) findings.push(`${caseId}: verifier does not emit Harbor reward`);
  if (labLeak) findings.push(`${caseId}: lab-only content found in generated treatment surfaces`);
  pairs.push({ caseId, testSame, rewardMarker, labLeak, generatedFiles: generatedFiles.length });
}

if (entries.length !== 24) findings.push(`expected 24 migrated tasks, found ${entries.length}`);
if (pairs.length !== 12) findings.push(`expected 12 complete pairs, found ${pairs.length}`);

const report = {
  kind: "agent-ready-dual-track-ab-audit",
  root,
  tasks: entries.length,
  pairs: pairs.length,
  ready: findings.length === 0,
  findings,
  pairResults: pairs
};
console.log(JSON.stringify(report, null, 2));
if (!report.ready) process.exitCode = 1;

function checksum(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function existingFiles(base, relativePaths) {
  const result = [];
  for (const relativePath of relativePaths) {
    const target = path.join(base, ...relativePath.split("/"));
    try {
      if ((await stat(target)).isFile()) result.push(target);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return result;
}

import path from "node:path";
import { runProductPilot } from "../src/product-pilot.js";

const parsed = parseArgs(process.argv.slice(2));
const report = await runProductPilot(parsed.repositories, {
  outJson: parsed.outJson,
  outMarkdown: parsed.outMarkdown
});
console.log(JSON.stringify({
  kind: report.kind,
  sampleStatus: report.summary.sampleStatus,
  completedRepositories: report.summary.completedRepositories,
  targetRepositories: report.summary.targetRepositories,
  reviewStatus: report.summary.reviewStatus,
  outJson: parsed.outJson ?? null,
  outMarkdown: parsed.outMarkdown ?? null
}, null, 2));

function parseArgs(argv) {
  const result = { repositories: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    const value = argv[index + 1];
    if (!["--repo", "--out-json", "--out-md"].includes(option)) throw new Error(`Unknown product pilot option: ${option}`);
    if (!value || value.startsWith("--")) throw new Error(`${option} requires a value.`);
    if (option === "--repo") result.repositories.push(path.resolve(value));
    if (option === "--out-json") result.outJson = path.resolve(value);
    if (option === "--out-md") result.outMarkdown = path.resolve(value);
    index += 1;
  }
  if (!result.repositories.length) throw new Error("Use --repo <path> at least once.");
  return result;
}

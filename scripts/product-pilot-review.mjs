import path from "node:path";
import { readJson, writeTextFile } from "../src/fs-utils.js";
import { finalizeProductPilot } from "../src/product-pilot.js";

const args = parseArgs(process.argv.slice(2));
const report = finalizeProductPilot(await readJson(args.input));
const json = { ...report };
delete json.markdown;
await writeTextFile(args.outJson, `${JSON.stringify(json, null, 2)}\n`);
await writeTextFile(args.outMarkdown, report.markdown);
console.log(JSON.stringify({
  kind: report.kind,
  reviewStatus: report.summary.reviewStatus,
  strictGatePassed: report.metrics.strictGatePassed,
  outJson: args.outJson,
  outMarkdown: args.outMarkdown
}, null, 2));

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index];
    const value = argv[index + 1];
    if (!["--input", "--out-json", "--out-md"].includes(option)) throw new Error(`Unknown product pilot review option: ${option}`);
    if (!value || value.startsWith("--")) throw new Error(`${option} requires a value.`);
    values[option] = path.resolve(value);
  }
  for (const option of ["--input", "--out-json", "--out-md"]) {
    if (!values[option]) throw new Error(`${option} is required.`);
  }
  return { input: values["--input"], outJson: values["--out-json"], outMarkdown: values["--out-md"] };
}

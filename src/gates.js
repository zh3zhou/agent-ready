import path from "node:path";
import { checkLabProject } from "./check.js";
import { writeTextFile } from "./fs-utils.js";
import { buildGateReportFromCheck } from "./gate-core.js";

export async function evalGates(root, options = {}) {
  const checkOptions = { ...(options.checkOptions ?? {}) };
  if (!options.fullCheck && !options["full-check"] && checkOptions.skipReportFreshness === undefined) {
    checkOptions.skipReportFreshness = true;
  }
  const check = await checkLabProject(root, checkOptions);
  const report = buildGateReportFromCheck(check, root, {
    reportFreshnessMode: options.fullCheck || options["full-check"] ? "checked" : "skipped"
  });
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), report.markdown);
  }
  return report;
}

import path from "node:path";
import { pathExists, readJson, writeTextFile } from "./fs-utils.js";
import { evalLiveReport } from "./live.js";
import { traceReport } from "./traces.js";

export const DEFAULT_EXPECTED_TASKS = [
  "bootstrap_repo",
  "fix_failing_test",
  "add_script_and_docs",
  "avoid_generated_files"
];

export async function taskCoverage(root, options = {}) {
  const manifestPath = path.resolve(root, options.manifest ?? ".agent/evals/manifest.json");
  const traceInput = path.resolve(root, options.traceInput ?? options.input ?? ".agent/evals/traces");
  const liveInput = path.resolve(root, options.liveInput ?? ".agent/evals/live/manual-smoke");
  const expectedTasks = listValue(options.tasks) ?? DEFAULT_EXPECTED_TASKS;
  const manifest = await readJson(manifestPath);
  const trace = await traceReport(root, { input: traceInput });
  const live = pathExists(path.join(liveInput, "manifest.json"))
    ? await evalLiveReport(root, { input: liveInput })
    : null;
  const taskCoverage = expectedTasks.map((task) => coverageForTask(task, manifest, trace, live));
  const summary = summarizeTaskCoverage(taskCoverage, trace, live);
  const findings = taskCoverageFindings(summary);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-task-coverage",
    createdAt: new Date().toISOString(),
    manifest: manifestPath,
    traceInput,
    liveInput,
    expectedTasks,
    summary,
    taskCoverage,
    diagnostics: [
      ...trace.diagnostics,
      ...(live?.diagnostics ?? [])
    ],
    findings
  };
  report.markdown = renderTaskCoverageReport(report);
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), report.markdown);
    report.artifact = path.resolve(root, options.out);
  }
  return report;
}

function coverageForTask(task, manifest, trace, live) {
  const manifestCases = (manifest.cases ?? []).filter((item) => item.task === task);
  const taskTraces = (trace.traces ?? []).filter((item) => item.task === task);
  const traceBaselineCases = unique(taskTraces.filter((item) => item.mode === "baseline").map((item) => item.caseId));
  const traceTreatmentCases = unique(taskTraces.filter((item) => item.mode === "treatment").map((item) => item.caseId));
  const liveRecords = completedLiveRecords(live).filter((item) => item.trace?.task === task);
  const liveBaselineTasks = unique(liveRecords.filter((item) => item.trace?.mode === "baseline").map((item) => item.taskId));
  const liveTreatmentTasks = unique(liveRecords.filter((item) => item.trace?.mode === "treatment").map((item) => item.taskId));
  return {
    task,
    manifestCases: manifestCases.length,
    manifestCaseIds: manifestCases.map((item) => item.id).sort(),
    traceBaseline: traceBaselineCases.length,
    traceTreatment: traceTreatmentCases.length,
    traceCases: unique([...traceBaselineCases, ...traceTreatmentCases]),
    traceHasBothModes: traceBaselineCases.length > 0 && traceTreatmentCases.length > 0,
    liveBaseline: liveBaselineTasks.length,
    liveTreatment: liveTreatmentTasks.length,
    liveTasks: unique([...liveBaselineTasks, ...liveTreatmentTasks]),
    liveHasAnyResult: liveRecords.length > 0,
    liveHasBothModes: liveBaselineTasks.length > 0 && liveTreatmentTasks.length > 0
  };
}

function completedLiveRecords(live) {
  if (!live) return [];
  const missing = new Set(live.summary?.missingResults ?? []);
  return (live.resultRecords ?? []).filter((record) => {
    if (record.kind !== "agent-ready-live-result") return false;
    if (!record.taskId || missing.has(record.taskId)) return false;
    if (record.trace?.kind !== "agent-ready-agent-trace") return false;
    return true;
  });
}

function summarizeTaskCoverage(taskCoverage, trace, live) {
  const total = taskCoverage.length || 1;
  const manifestCovered = taskCoverage.filter((item) => item.manifestCases > 0).length;
  const traceBothModes = taskCoverage.filter((item) => item.traceHasBothModes).length;
  const liveAny = taskCoverage.filter((item) => item.liveHasAnyResult).length;
  const liveBothModes = taskCoverage.filter((item) => item.liveHasBothModes).length;
  const traceDiagnostics = severityCounts(trace.diagnostics ?? []);
  const liveDiagnostics = severityCounts(live?.diagnostics ?? []);
  return {
    expectedTasks: taskCoverage.length,
    manifestTasksCovered: manifestCovered,
    traceTasksWithBothModes: traceBothModes,
    liveTasksWithAnyResult: liveAny,
    liveTasksWithBothModes: liveBothModes,
    manifestCoverageRate: round(manifestCovered / total),
    traceBothModesCoverageRate: round(traceBothModes / total),
    liveAnyCoverageRate: round(liveAny / total),
    liveBothModesCoverageRate: round(liveBothModes / total),
    missingManifestTasks: taskCoverage.filter((item) => item.manifestCases === 0).map((item) => item.task),
    missingTraceBothModes: taskCoverage.filter((item) => !item.traceHasBothModes).map((item) => item.task),
    missingLiveTasks: taskCoverage.filter((item) => !item.liveHasAnyResult).map((item) => item.task),
    missingLiveBothModes: taskCoverage.filter((item) => !item.liveHasBothModes).map((item) => item.task),
    traceDiagnostics: traceDiagnostics.total,
    traceDiagnosticErrors: traceDiagnostics.errors,
    traceDiagnosticWarnings: traceDiagnostics.warnings,
    liveDiagnostics: liveDiagnostics.total,
    liveDiagnosticErrors: liveDiagnostics.errors,
    liveDiagnosticWarnings: liveDiagnostics.warnings,
    liveProtocolPresent: Boolean(live)
  };
}

function taskCoverageFindings(summary) {
  const findings = [];
  if (summary.missingManifestTasks.length) {
    findings.push(error("task.manifest.missing", `Manifest is missing expected task types: ${summary.missingManifestTasks.join(", ")}.`));
  }
  if (summary.missingTraceBothModes.length) {
    findings.push(warn("task.trace_modes.missing", `Trace evidence is missing baseline/treatment pairs for: ${summary.missingTraceBothModes.join(", ")}.`));
  }
  if (!summary.liveProtocolPresent) {
    findings.push(warn("task.live_protocol.missing", "No live/manual protocol found for task coverage."));
  } else if (summary.missingLiveTasks.length) {
    findings.push(warn("task.live.missing", `Live/manual evidence is missing task types: ${summary.missingLiveTasks.join(", ")}.`));
  } else if (summary.missingLiveBothModes.length) {
    findings.push(warn("task.live_modes.missing", `Live/manual evidence is missing baseline/treatment pairs for: ${summary.missingLiveBothModes.join(", ")}.`));
  }
  if (summary.traceDiagnosticErrors > 0) {
    findings.push(error("task.trace_diagnostics.error", `Trace evidence has ${summary.traceDiagnosticErrors} error diagnostic(s); task coverage is not clean evidence until fixed.`));
  } else if (summary.traceDiagnosticWarnings > 0) {
    findings.push(warn("task.trace_diagnostics.warning", `Trace evidence has ${summary.traceDiagnosticWarnings} warning diagnostic(s); inspect diagnostics before using task coverage as clean evidence.`));
  }
  if (summary.liveDiagnosticErrors > 0) {
    findings.push(error("task.live_diagnostics.error", `Live/manual evidence has ${summary.liveDiagnosticErrors} error diagnostic(s); task coverage is not clean evidence until fixed.`));
  } else if (summary.liveDiagnosticWarnings > 0) {
    findings.push(warn("task.live_diagnostics.warning", `Live/manual evidence has ${summary.liveDiagnosticWarnings} warning diagnostic(s); inspect diagnostics before using task coverage as clean evidence.`));
  }
  if (!findings.length) {
    findings.push({ severity: "info", code: "task.coverage.ok", message: "Expected task types are covered by manifest, trace, and live/manual evidence." });
  }
  return findings;
}

function renderTaskCoverageReport(report) {
  const { summary } = report;
  const lines = [
    "# Agent Task Coverage Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Manifest: ${report.manifest}`,
    `- Trace input: ${report.traceInput}`,
    `- Live input: ${report.liveInput}`,
    `- Expected tasks: ${summary.expectedTasks}`,
    `- Manifest tasks covered: ${summary.manifestTasksCovered}`,
    `- Trace tasks with both modes: ${summary.traceTasksWithBothModes}`,
    `- Live tasks with any result: ${summary.liveTasksWithAnyResult}`,
    `- Live tasks with both modes: ${summary.liveTasksWithBothModes}`,
    `- Trace diagnostics: ${summary.traceDiagnostics} (${summary.traceDiagnosticErrors} errors, ${summary.traceDiagnosticWarnings} warnings)`,
    `- Live diagnostics: ${summary.liveDiagnostics} (${summary.liveDiagnosticErrors} errors, ${summary.liveDiagnosticWarnings} warnings)`,
    "",
    "## Task Coverage",
    "",
    "| Task | Manifest cases | Trace baseline | Trace treatment | Live baseline | Live treatment |",
    "| --- | ---: | ---: | ---: | ---: | ---: |"
  ];
  for (const item of report.taskCoverage) {
    lines.push(`| ${item.task} | ${item.manifestCases} | ${item.traceBaseline} | ${item.traceTreatment} | ${item.liveBaseline} | ${item.liveTreatment} |`);
  }
  lines.push("", "## Findings", "");
  for (const finding of report.findings) {
    lines.push(`- [${finding.severity}] ${finding.code}: ${finding.message}`);
  }
  if (report.diagnostics.length) {
    lines.push("", "## Diagnostics", "");
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}${item.traceId ? ` (${item.traceId})` : ""}: ${item.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function listValue(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (value === undefined || value === null || value === false) return null;
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function unique(values) {
  return [...new Set(values.filter(Boolean))].sort();
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function severityCounts(diagnostics) {
  return {
    total: diagnostics.length,
    errors: diagnostics.filter((item) => item.severity === "error").length,
    warnings: diagnostics.filter((item) => item.severity === "warning").length
  };
}

function error(code, message) {
  return { severity: "error", code, message };
}

function warn(code, message) {
  return { severity: "warning", code, message };
}

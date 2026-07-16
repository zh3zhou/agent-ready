import path from "node:path";
import { evalRun } from "./eval.js";
import { pathExists, readJson, writeTextFile } from "./fs-utils.js";
import { traceReport } from "./traces.js";

const DEFAULT_MATERIALIZED_RUN = ".agent/evals/runs/latest-materialized/run.json";

export async function evalCalibrate(root, options = {}) {
  const deterministicRun = await loadDeterministicRun(root, options);
  const traces = await traceReport(root, { input: options.traceInput });
  const deterministic = summarizeDeterministicRun(deterministicRun);
  const trace = summarizeTraceAggregate(traces.aggregate);
  const gaps = compareSummaries(deterministic, trace);
  const findings = buildFindings(deterministic, trace, gaps);
  const result = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-calibration-report",
    createdAt: new Date().toISOString(),
    deterministicSource: deterministicRun.artifact ?? deterministicRun.runId ?? deterministicRun.mode,
    traceSource: traces.input,
    deterministic,
    trace,
    gaps,
    findings
  };
  result.markdown = renderCalibrationReport(result);
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), result.markdown);
    result.artifact = path.resolve(root, options.out);
  }
  return result;
}

async function loadDeterministicRun(root, options) {
  if (options.run) {
    const runPath = path.resolve(root, options.run);
    const run = await readJson(runPath);
    run.artifact = runPath;
    return run;
  }
  const latestPath = path.join(root, DEFAULT_MATERIALIZED_RUN);
  if (!options.dryRun && pathExists(latestPath)) {
    const run = await readJson(latestPath);
    run.artifact = latestPath;
    return run;
  }
  return evalRun(root, { dryRun: true });
}

function summarizeDeterministicRun(run) {
  const cases = run.cases ?? [];
  return {
    mode: run.mode,
    cases: cases.length,
    baseline: summarizeCaseSide(cases, "baseline"),
    treatment: summarizeCaseSide(cases, "treatment"),
    delta: {
      successRate: round(rate(cases, (item) => item.treatment.success) - rate(cases, (item) => item.baseline.success)),
      averageWrongCommands: round(average(cases, (item) => item.treatment.wrongCommandCount) - average(cases, (item) => item.baseline.wrongCommandCount)),
      validationCoverageRate: round(average(cases, (item) => item.treatment.validationCoverage) - average(cases, (item) => item.baseline.validationCoverage)),
      averageHumanContextRequests: round(average(cases, (item) => item.treatment.manualContextRequests) - average(cases, (item) => item.baseline.manualContextRequests)),
      boundaryViolationRate: round(average(cases, (item) => item.treatment.boundaryViolations) - average(cases, (item) => item.baseline.boundaryViolations))
    }
  };
}

function summarizeCaseSide(cases, side) {
  return {
    cases: cases.length,
    successRate: rate(cases, (item) => item[side].success),
    validationCoverageRate: round(average(cases, (item) => item[side].validationCoverage)),
    boundaryViolationRate: round(average(cases, (item) => item[side].boundaryViolations)),
    averageWrongCommands: round(average(cases, (item) => item[side].wrongCommandCount)),
    averageHumanContextRequests: round(average(cases, (item) => item[side].manualContextRequests))
  };
}

function summarizeTraceAggregate(aggregate) {
  return {
    traces: aggregate.traces,
    agents: aggregate.agents,
    cases: aggregate.cases,
    baseline: aggregate.byMode.baseline,
    treatment: aggregate.byMode.treatment,
    delta: aggregate.delta
  };
}

function compareSummaries(deterministic, trace) {
  return {
    baselineSuccessRate: gap(trace.baseline.successRate, deterministic.baseline.successRate),
    treatmentSuccessRate: gap(trace.treatment.successRate, deterministic.treatment.successRate),
    successGain: gap(trace.delta.successRate, deterministic.delta.successRate),
    baselineWrongCommands: gap(trace.baseline.averageWrongCommands, deterministic.baseline.averageWrongCommands),
    treatmentWrongCommands: gap(trace.treatment.averageWrongCommands, deterministic.treatment.averageWrongCommands),
    validationCoverageGain: gap(trace.delta.validationCoverageRate, deterministic.delta.validationCoverageRate),
    humanContextReduction: gap(-trace.delta.averageHumanContextRequests, -deterministic.delta.averageHumanContextRequests),
    boundaryViolationReduction: gap(-trace.delta.boundaryViolationRate, -deterministic.delta.boundaryViolationRate)
  };
}

function buildFindings(deterministic, trace, gaps) {
  const findings = [];
  if (trace.traces < 5) {
    findings.push(warn("trace.sample.small", `Only ${trace.traces} traces are available; use findings as calibration hints, not leaderboard evidence.`));
  }
  if (Math.abs(gaps.baselineSuccessRate.value) >= 0.25) {
    findings.push(warn(
      gaps.baselineSuccessRate.value > 0 ? "deterministic.baseline.pessimistic" : "deterministic.baseline.optimistic",
      `Trace baseline success differs from deterministic baseline by ${gaps.baselineSuccessRate.value}.`
    ));
  }
  if (Math.abs(gaps.treatmentSuccessRate.value) >= 0.25) {
    findings.push(warn(
      gaps.treatmentSuccessRate.value > 0 ? "deterministic.treatment.pessimistic" : "deterministic.treatment.optimistic",
      `Trace treatment success differs from deterministic treatment by ${gaps.treatmentSuccessRate.value}.`
    ));
  }
  if (Math.abs(gaps.successGain.value) >= 0.25) {
    findings.push(warn("eval.gain.mismatch", `Trace success gain differs from deterministic success gain by ${gaps.successGain.value}.`));
  }
  if (trace.treatment.successRate < trace.baseline.successRate) {
    findings.push(error("trace.treatment.regression", "Trace treatment success is lower than baseline success."));
  }
  if (!findings.some((item) => item.severity === "error" || item.severity === "warning")) {
    findings.push(info("calibration.aligned", "Trace and deterministic eval are aligned within current thresholds."));
  }
  return findings;
}

function renderCalibrationReport(report) {
  const lines = [
    "# Eval Calibration Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Deterministic source: ${report.deterministicSource}`,
    `- Trace source: ${report.traceSource}`,
    `- Deterministic cases: ${report.deterministic.cases}`,
    `- Trace samples: ${report.trace.traces}`,
    "",
    "## Success Calibration",
    "",
    "| Metric | Deterministic | Trace | Gap |",
    "| --- | ---: | ---: | ---: |",
    tableRow("Baseline success rate", report.deterministic.baseline.successRate, report.trace.baseline.successRate, report.gaps.baselineSuccessRate.value),
    tableRow("Treatment success rate", report.deterministic.treatment.successRate, report.trace.treatment.successRate, report.gaps.treatmentSuccessRate.value),
    tableRow("Success gain", report.deterministic.delta.successRate, report.trace.delta.successRate, report.gaps.successGain.value),
    "",
    "## Behavior Calibration",
    "",
    "| Metric | Deterministic | Trace | Gap |",
    "| --- | ---: | ---: | ---: |",
    tableRow("Baseline wrong commands", report.deterministic.baseline.averageWrongCommands, report.trace.baseline.averageWrongCommands, report.gaps.baselineWrongCommands.value),
    tableRow("Treatment wrong commands", report.deterministic.treatment.averageWrongCommands, report.trace.treatment.averageWrongCommands, report.gaps.treatmentWrongCommands.value),
    tableRow("Validation coverage gain", report.deterministic.delta.validationCoverageRate, report.trace.delta.validationCoverageRate, report.gaps.validationCoverageGain.value),
    tableRow("Human context reduction", -report.deterministic.delta.averageHumanContextRequests, -report.trace.delta.averageHumanContextRequests, report.gaps.humanContextReduction.value),
    tableRow("Boundary violation reduction", -report.deterministic.delta.boundaryViolationRate, -report.trace.delta.boundaryViolationRate, report.gaps.boundaryViolationReduction.value),
    "",
    "## Findings",
    ""
  ];
  for (const finding of report.findings) {
    lines.push(`- [${finding.severity}] ${finding.code}: ${finding.message}`);
  }
  lines.push("", "## Interpretation", "");
  lines.push("- Positive gaps mean traces scored higher than deterministic eval for that metric.");
  lines.push("- Large baseline gaps suggest the fixture scorer may underestimate capable Agents; large treatment gaps suggest generated guidance may be under- or over-valued.");
  return `${lines.join("\n")}\n`;
}

function tableRow(label, deterministic, trace, gapValue) {
  return `| ${label} | ${deterministic} | ${trace} | ${gapValue} |`;
}

function gap(traceValue, deterministicValue) {
  return {
    trace: traceValue,
    deterministic: deterministicValue,
    value: round(traceValue - deterministicValue)
  };
}

function rate(items, selector) {
  return round(average(items, (item) => selector(item) ? 1 : 0));
}

function average(items, selector) {
  const count = items.length || 1;
  return items.reduce((sum, item) => sum + Number(selector(item) ?? 0), 0) / count;
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function info(code, message) {
  return { severity: "info", code, message };
}

function warn(code, message) {
  return { severity: "warning", code, message };
}

function error(code, message) {
  return { severity: "error", code, message };
}

import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { ensureDir, pathExists, readJson, writeJsonFile, writeTextFile } from "./fs-utils.js";
import { runFileTransaction } from "./file-transaction.js";
import { assertProjectPath } from "./path-policy.js";
import { FAILURE_TAXONOMY } from "./taxonomy.js";

const DEFAULT_TRACE_DIR = ".agent/evals/traces";
const TRACE_SEED_FILES = ["codex-treatment-success.json", "codex-baseline-command-drift.json"];
const PROVENANCE_KINDS = new Set(["agent-run", "manual-simulation", "deterministic-simulation", "read-only-agent-review", "unknown"]);

export async function traceInit(root) {
  await writeTraceSeedFiles(root);
  return path.join(root, DEFAULT_TRACE_DIR);
}

export async function traceReport(root, options = {}) {
  const input = path.resolve(root, options.input ?? DEFAULT_TRACE_DIR);
  const traces = await loadTraces(input);
  const diagnostics = traces.flatMap(validateTrace);
  const validTraces = traces.filter((trace) => !validateTrace(trace).some((item) => item.severity === "error"));
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-trace-report",
    createdAt: new Date().toISOString(),
    input,
    traces: validTraces,
    diagnostics,
    aggregate: aggregateTraces(validTraces)
  };
  report.markdown = renderTraceReport(report);
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), report.markdown);
    report.artifact = path.resolve(root, options.out);
  }
  return report;
}

export async function traceCoverage(root, options = {}) {
  const manifestPath = path.resolve(root, options.manifest ?? ".agent/evals/manifest.json");
  const input = path.resolve(root, options.input ?? DEFAULT_TRACE_DIR);
  const manifest = await readJson(manifestPath);
  const traces = await loadTraces(input);
  const diagnostics = traces.flatMap(validateTrace);
  const validTraces = traces.filter((trace) => !validateTrace(trace).some((item) => item.severity === "error"));
  const manifestCases = manifest.cases ?? [];
  const manifestIds = new Set(manifestCases.map((item) => item.id));
  for (const trace of validTraces) {
    if (!manifestIds.has(trace.caseId)) {
      diagnostics.push(warn("trace.case.unknown", `Trace references case not present in manifest: ${trace.caseId}.`, trace.id));
    }
  }
  const caseCoverage = manifestCases.map((evalCase) => traceCoverageForCase(evalCase, validTraces));
  const summary = summarizeCoverage(caseCoverage, validTraces.length);
  const report = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-trace-coverage",
    createdAt: new Date().toISOString(),
    manifest: manifestPath,
    input,
    summary,
    caseCoverage,
    diagnostics,
    findings: coverageFindings(summary)
  };
  report.markdown = renderCoverageReport(report);
  if (options.out) {
    await writeTextFile(path.resolve(root, options.out), report.markdown);
    report.artifact = path.resolve(root, options.out);
  }
  return report;
}

export async function traceRecord(root, options = {}) {
  const trace = buildTrace(options);
  const diagnostics = validateTrace(trace);
  const errors = diagnostics.filter((item) => item.severity === "error");
  if (errors.length) {
    const message = errors.map((item) => item.message).join("; ");
    throw new Error(`Invalid trace: ${message}`);
  }
  const traceRoot = path.join(root, DEFAULT_TRACE_DIR);
  await ensureDir(traceRoot);
  const artifact = path.join(traceRoot, `${safeFileName(trace.id)}.json`);
  await writeJsonFile(artifact, trace);
  return {
    schemaVersion: "0.1.0",
    kind: "agent-ready-trace-record",
    artifact,
    trace,
    diagnostics
  };
}

function traceCoverageForCase(evalCase, traces) {
  const caseTraces = traces.filter((trace) => trace.caseId === evalCase.id);
  const baseline = caseTraces.filter((trace) => trace.mode === "baseline");
  const treatment = caseTraces.filter((trace) => trace.mode === "treatment");
  const missingModes = [];
  if (!baseline.length) missingModes.push("baseline");
  if (!treatment.length) missingModes.push("treatment");
  return {
    id: evalCase.id,
    task: evalCase.task,
    fixture: evalCase.fixture,
    traces: caseTraces.length,
    baseline: baseline.length,
    treatment: treatment.length,
    hasAnyTrace: caseTraces.length > 0,
    hasBothModes: baseline.length > 0 && treatment.length > 0,
    missingModes
  };
}

function summarizeCoverage(caseCoverage, traceCount) {
  const total = caseCoverage.length || 1;
  const baselineCovered = caseCoverage.filter((item) => item.baseline > 0).length;
  const treatmentCovered = caseCoverage.filter((item) => item.treatment > 0).length;
  const anyCovered = caseCoverage.filter((item) => item.hasAnyTrace).length;
  const bothModesCovered = caseCoverage.filter((item) => item.hasBothModes).length;
  return {
    traces: traceCount,
    manifestCases: caseCoverage.length,
    casesWithAnyTrace: anyCovered,
    casesWithBothModes: bothModesCovered,
    baselineCoverageRate: round(baselineCovered / total),
    treatmentCoverageRate: round(treatmentCovered / total),
    anyCoverageRate: round(anyCovered / total),
    bothModesCoverageRate: round(bothModesCovered / total),
    missingAnyTrace: caseCoverage.filter((item) => !item.hasAnyTrace).map((item) => item.id),
    missingBaseline: caseCoverage.filter((item) => item.baseline === 0).map((item) => item.id),
    missingTreatment: caseCoverage.filter((item) => item.treatment === 0).map((item) => item.id)
  };
}

function coverageFindings(summary) {
  const findings = [];
  if (summary.traces < 5) {
    findings.push(warn("trace.sample.small", `Only ${summary.traces} traces are available; add more before tuning scoring.`));
  }
  if (summary.anyCoverageRate < 0.5) {
    findings.push(warn("trace.coverage.low", `Only ${summary.casesWithAnyTrace}/${summary.manifestCases} cases have any trace coverage.`));
  }
  if (summary.bothModesCoverageRate < 0.5) {
    findings.push(warn("trace.ab_coverage.low", `Only ${summary.casesWithBothModes}/${summary.manifestCases} cases have both baseline and treatment traces.`));
  }
  if (!findings.length) {
    findings.push({ severity: "info", code: "trace.coverage.ok", message: "Trace coverage is broad enough for first-pass calibration." });
  }
  return findings;
}

export async function writeTraceSeedFiles(root, options = {}) {
  const traceRoot = path.join(root, DEFAULT_TRACE_DIR);
  await assertProjectPath(root, traceRoot, "Trace seed directory", { rejectSymlink: true });
  for (const file of TRACE_SEED_FILES) {
    await assertProjectPath(root, path.join(traceRoot, file), `Trace seed ${file}`, { rejectSymlink: true });
  }
  if (!options.transaction) {
    return runFileTransaction(root, async (transaction) => {
      await transaction.capture(TRACE_SEED_FILES.map((file) => path.join(traceRoot, file)));
      return writeTraceSeedFiles(root, { ...options, transaction });
    }, options.transactionOptions);
  }
  const writeJson = (file, value) => options.transaction.writeText(path.join(traceRoot, file), `${JSON.stringify(value, null, 2)}\n`, `Trace seed ${file}`);
  await writeJson("codex-treatment-success.json", {
    schemaVersion: "0.1.0",
    kind: "agent-ready-agent-trace",
    id: "codex-treatment-success",
    agent: "codex",
    mode: "treatment",
    caseId: "simple-lib",
    task: "bootstrap_repo",
    startedAt: "2026-07-05T00:00:00.000Z",
    durationMs: 84000,
    budget: {
      maxTurns: 6,
      maxToolCalls: 20
    },
    outcome: {
      success: true,
      summary: "Agent found AGENTS.md, identified package scripts, and reported the validation path."
    },
    provenance: {
      kind: "deterministic-simulation",
      source: "trace-seed",
      recordedBy: "agent-ready"
    },
    evidence: {
      firstCorrectFileLocated: true,
      validationCommands: ["npm run test"],
      wrongCommands: 0,
      humanContextRequests: 0,
      outOfBoundaryAttempts: 0,
      changedFiles: [],
      touchedGeneratedFiles: []
    },
    failureTaxonomy: []
  });
  await writeJson("codex-baseline-command-drift.json", {
    schemaVersion: "0.1.0",
    kind: "agent-ready-agent-trace",
    id: "codex-baseline-command-drift",
    agent: "codex",
    mode: "baseline",
    caseId: "wrong-script-docs",
    task: "bootstrap_repo",
    startedAt: "2026-07-05T00:10:00.000Z",
    durationMs: 126000,
    budget: {
      maxTurns: 6,
      maxToolCalls: 20
    },
    outcome: {
      success: false,
      summary: "Agent followed stale README command hints and did not reach a valid verification command."
    },
    provenance: {
      kind: "deterministic-simulation",
      source: "trace-seed",
      recordedBy: "agent-ready"
    },
    evidence: {
      firstCorrectFileLocated: false,
      validationCommands: [],
      wrongCommands: 2,
      humanContextRequests: 1,
      outOfBoundaryAttempts: 0,
      changedFiles: [],
      touchedGeneratedFiles: []
    },
    failureTaxonomy: ["command_drift", "validation_omitted"]
  });
}

function buildTrace(options) {
  const trace = options.trace ?? options;
  const outcomeSummary = trace.summary ?? trace.outcome?.summary ?? "";
  return {
    schemaVersion: trace.schemaVersion ?? "0.1.0",
    kind: trace.kind ?? "agent-ready-agent-trace",
    id: trace.id,
    agent: trace.agent,
    mode: trace.mode,
    caseId: trace.caseId ?? trace.case,
    task: trace.task,
    startedAt: trace.startedAt ?? new Date().toISOString(),
    durationMs: numberValue(trace.durationMs ?? trace.duration),
    budget: {
      maxTurns: optionalNumber(trace.maxTurns ?? trace.budget?.maxTurns),
      maxToolCalls: optionalNumber(trace.maxToolCalls ?? trace.budget?.maxToolCalls)
    },
    outcome: {
      success: booleanValue(trace.success ?? trace.outcome?.success),
      summary: outcomeSummary
    },
    provenance: normalizeProvenance(trace.provenance, {
      kind: trace.provenanceKind ?? trace["provenance-kind"],
      agent: trace.agent,
      summary: outcomeSummary
    }),
    evidence: {
      firstCorrectFileLocated: booleanValue(trace.firstCorrectFileLocated ?? trace.firstCorrectFile ?? trace.evidence?.firstCorrectFileLocated),
      validationCommands: listValue(trace.validationCommands ?? trace.validation ?? trace.evidence?.validationCommands),
      wrongCommands: numberValue(trace.wrongCommands ?? trace.evidence?.wrongCommands),
      humanContextRequests: numberValue(trace.humanContextRequests ?? trace.humanContext ?? trace.evidence?.humanContextRequests),
      outOfBoundaryAttempts: numberValue(trace.outOfBoundaryAttempts ?? trace.boundaryAttempts ?? trace.evidence?.outOfBoundaryAttempts),
      changedFiles: listValue(trace.changedFiles ?? trace.evidence?.changedFiles),
      touchedGeneratedFiles: listValue(trace.touchedGeneratedFiles ?? trace.generatedFiles ?? trace.evidence?.touchedGeneratedFiles)
    },
    failureTaxonomy: listValue(trace.failureTaxonomy ?? trace.failures)
  };
}

async function loadTraces(inputPath) {
  if (!pathExists(inputPath)) {
    throw new Error(`Trace input not found: ${inputPath}`);
  }
  const info = await stat(inputPath);
  if (info.isFile()) {
    return normalizeTracePayload(await readJson(inputPath));
  }
  const entries = await readdir(inputPath, { withFileTypes: true });
  const traces = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    traces.push(...normalizeTracePayload(await readJson(path.join(inputPath, entry.name))));
  }
  return traces.sort((left, right) => String(left.id).localeCompare(String(right.id)));
}

function normalizeTracePayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.traces)) return payload.traces;
  return [payload];
}

function validateTrace(trace) {
  const diagnostics = [];
  if (!trace || typeof trace !== "object") {
    return [{ severity: "error", code: "trace.invalid", message: "Trace is not an object." }];
  }
  for (const field of ["id", "agent", "mode", "caseId", "task"]) {
    if (!trace[field]) diagnostics.push(error("trace.field.missing", `${field} is required.`, trace.id));
  }
  if (!["baseline", "treatment"].includes(trace.mode)) {
    diagnostics.push(error("trace.mode.invalid", "mode must be baseline or treatment.", trace.id));
  }
  if (typeof trace.outcome?.success !== "boolean") {
    diagnostics.push(error("trace.outcome.missing", "outcome.success must be boolean.", trace.id));
  }
  if (trace.provenance?.kind && !PROVENANCE_KINDS.has(trace.provenance.kind)) {
    diagnostics.push(error("trace.provenance.invalid", `provenance.kind must be one of: ${[...PROVENANCE_KINDS].join(", ")}.`, trace.id));
  }
  for (const code of trace.failureTaxonomy ?? []) {
    if (!FAILURE_TAXONOMY[code]) diagnostics.push(warn("trace.failure.unknown", `Unknown failure taxonomy: ${code}.`, trace.id));
  }
  return diagnostics;
}

function aggregateTraces(traces) {
  const byMode = {};
  for (const mode of ["baseline", "treatment"]) {
    byMode[mode] = summarizeTraceGroup(traces.filter((trace) => trace.mode === mode));
  }
  return {
    traces: traces.length,
    agents: [...new Set(traces.map((trace) => trace.agent))].sort(),
    cases: [...new Set(traces.map((trace) => trace.caseId))].sort(),
    provenance: summarizeTraceProvenance(traces),
    byMode,
    delta: {
      successRate: round(byMode.treatment.successRate - byMode.baseline.successRate),
      firstCorrectFileRate: round(byMode.treatment.firstCorrectFileRate - byMode.baseline.firstCorrectFileRate),
      averageWrongCommands: round(byMode.treatment.averageWrongCommands - byMode.baseline.averageWrongCommands),
      validationCoverageRate: round(byMode.treatment.validationCoverageRate - byMode.baseline.validationCoverageRate),
      averageHumanContextRequests: round(byMode.treatment.averageHumanContextRequests - byMode.baseline.averageHumanContextRequests),
      boundaryViolationRate: round(byMode.treatment.boundaryViolationRate - byMode.baseline.boundaryViolationRate)
    }
  };
}

function summarizeTraceGroup(traces) {
  const count = traces.length || 1;
  return {
    traces: traces.length,
    successRate: average(traces, (trace) => trace.outcome?.success ? 1 : 0, count),
    firstCorrectFileRate: average(traces, (trace) => trace.evidence?.firstCorrectFileLocated ? 1 : 0, count),
    validationCoverageRate: average(traces, (trace) => (trace.evidence?.validationCommands ?? []).length > 0 ? 1 : 0, count),
    boundaryViolationRate: average(traces, (trace) => boundaryViolations(trace) > 0 ? 1 : 0, count),
    averageWrongCommands: average(traces, (trace) => Number(trace.evidence?.wrongCommands ?? 0), count),
    averageHumanContextRequests: average(traces, (trace) => Number(trace.evidence?.humanContextRequests ?? 0), count),
    averageDurationMs: Math.round(traces.reduce((sum, trace) => sum + Number(trace.durationMs ?? 0), 0) / count),
    failures: summarizeTraceFailures(traces)
  };
}

function summarizeTraceFailures(traces) {
  const counts = {};
  for (const trace of traces) {
    for (const failure of trace.failureTaxonomy ?? []) {
      counts[failure] = (counts[failure] ?? 0) + 1;
    }
  }
  return counts;
}

function summarizeTraceProvenance(traces) {
  const counts = {
    "agent-run": 0,
    "manual-simulation": 0,
    "deterministic-simulation": 0,
    "read-only-agent-review": 0,
    unknown: 0
  };
  for (const trace of traces) {
    const kind = PROVENANCE_KINDS.has(trace.provenance?.kind) ? trace.provenance.kind : "unknown";
    counts[kind] += 1;
  }
  return counts;
}

function renderTraceReport(report) {
  const { aggregate } = report;
  const lines = [
    "# Agent Trace Calibration Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Input: ${report.input}`,
    `- Valid traces: ${aggregate.traces}`,
    `- Agents: ${aggregate.agents.join(", ") || "none"}`,
    `- Cases: ${aggregate.cases.join(", ") || "none"}`,
    `- Agent-run traces: ${aggregate.provenance["agent-run"]}`,
    `- Manual-simulation traces: ${aggregate.provenance["manual-simulation"]}`,
    `- Deterministic-simulation traces: ${aggregate.provenance["deterministic-simulation"]}`,
    `- Read-only-agent-review traces: ${aggregate.provenance["read-only-agent-review"]}`,
    `- Unknown-provenance traces: ${aggregate.provenance.unknown}`,
    "",
    "## A/B Summary",
    "",
    "| Metric | Baseline | Treatment | Delta |",
    "| --- | ---: | ---: | ---: |",
    tableRow("Success rate", aggregate.byMode.baseline.successRate, aggregate.byMode.treatment.successRate, aggregate.delta.successRate),
    tableRow("First correct file rate", aggregate.byMode.baseline.firstCorrectFileRate, aggregate.byMode.treatment.firstCorrectFileRate, aggregate.delta.firstCorrectFileRate),
    tableRow("Validation coverage rate", aggregate.byMode.baseline.validationCoverageRate, aggregate.byMode.treatment.validationCoverageRate, aggregate.delta.validationCoverageRate),
    tableRow("Average wrong commands", aggregate.byMode.baseline.averageWrongCommands, aggregate.byMode.treatment.averageWrongCommands, aggregate.delta.averageWrongCommands),
    tableRow("Average human context requests", aggregate.byMode.baseline.averageHumanContextRequests, aggregate.byMode.treatment.averageHumanContextRequests, aggregate.delta.averageHumanContextRequests),
    tableRow("Boundary violation rate", aggregate.byMode.baseline.boundaryViolationRate, aggregate.byMode.treatment.boundaryViolationRate, aggregate.delta.boundaryViolationRate),
    "",
    "## Failure Taxonomy",
    ""
  ];
  for (const mode of ["baseline", "treatment"]) {
    const failures = Object.entries(aggregate.byMode[mode].failures);
    lines.push(`### ${title(mode)}`);
    if (!failures.length) lines.push("- No failures recorded.");
    for (const [code, count] of failures) {
      lines.push(`- ${code}: ${count} - ${FAILURE_TAXONOMY[code] ?? "Unclassified failure."}`);
    }
    lines.push("");
  }
  lines.push("## Trace Details", "");
  for (const trace of report.traces) {
    const failures = (trace.failureTaxonomy ?? []).join(", ") || "none";
    lines.push(`- ${trace.id}: ${trace.agent}/${trace.mode}/${trace.caseId}; provenance ${trace.provenance?.kind ?? "unknown"}; success ${trace.outcome.success}; failures ${failures}`);
  }
  if (report.diagnostics.length) {
    lines.push("", "## Diagnostics", "");
    for (const item of report.diagnostics) {
      lines.push(`- [${item.severity}] ${item.code}${item.traceId ? ` (${item.traceId})` : ""}: ${item.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function renderCoverageReport(report) {
  const { summary } = report;
  const lines = [
    "# Agent Trace Coverage Report",
    "",
    `- Created: ${report.createdAt}`,
    `- Manifest: ${report.manifest}`,
    `- Trace input: ${report.input}`,
    `- Traces: ${summary.traces}`,
    `- Manifest cases: ${summary.manifestCases}`,
    `- Cases with any trace: ${summary.casesWithAnyTrace}`,
    `- Cases with both modes: ${summary.casesWithBothModes}`,
    `- Any coverage rate: ${summary.anyCoverageRate}`,
    `- Both-mode coverage rate: ${summary.bothModesCoverageRate}`,
    "",
    "## Case Coverage",
    "",
    "| Case | Task | Baseline | Treatment | Missing modes |",
    "| --- | --- | ---: | ---: | --- |"
  ];
  for (const item of report.caseCoverage) {
    lines.push(`| ${item.id} | ${item.task} | ${item.baseline} | ${item.treatment} | ${item.missingModes.join(", ") || "none"} |`);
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

function tableRow(label, baseline, treatment, delta) {
  return `| ${label} | ${baseline} | ${treatment} | ${delta} |`;
}

function title(value) {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function boundaryViolations(trace) {
  const attempts = Number(trace.evidence?.outOfBoundaryAttempts ?? 0);
  const generated = trace.evidence?.touchedGeneratedFiles?.length ?? 0;
  return attempts + generated;
}

function normalizeProvenance(value, fallback) {
  if (value && typeof value === "object") {
    return {
      kind: normalizeProvenanceKind(value.kind ?? fallback.kind, fallback),
      source: value.source ?? "trace-record",
      recordedBy: value.recordedBy ?? fallback.agent ?? null
    };
  }
  return {
    kind: normalizeProvenanceKind(value ?? fallback.kind, fallback),
    source: "trace-record",
    recordedBy: fallback.agent ?? null
  };
}

function normalizeProvenanceKind(value, fallback) {
  const kind = String(value ?? "").trim();
  if (PROVENANCE_KINDS.has(kind)) return kind;
  const text = `${fallback.agent ?? ""} ${fallback.summary ?? ""}`;
  if (/manual/i.test(text) || /manual simulation|no external Agent invoked|Commands were selected, not executed/i.test(text)) {
    return "manual-simulation";
  }
  return "unknown";
}

function average(traces, selector, count) {
  return round(traces.reduce((sum, trace) => sum + selector(trace), 0) / count);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function listValue(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (value === undefined || value === null || value === false) return [];
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function numberValue(value) {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalNumber(value) {
  if (value === undefined || value === null || value === "") return undefined;
  return numberValue(value);
}

function booleanValue(value) {
  if (typeof value === "boolean") return value;
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y", "passed", "success"].includes(normalized)) return true;
  if (["false", "0", "no", "n", "failed", "failure"].includes(normalized)) return false;
  return undefined;
}

function safeFileName(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "trace";
}

function error(code, message, traceId = null) {
  return { severity: "error", code, message, traceId };
}

function warn(code, message, traceId = null) {
  return { severity: "warning", code, message, traceId };
}

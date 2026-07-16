const RUNTIME_RUN_KIND = "agent-ready-runtime-run";
const RUNTIME_RUN_SCHEMA_VERSION = "1.0.0";
const SUCCESSFUL_RUNTIME_STATES = new Set(["completed", "awaiting_approval", "approved", "applied"]);
const TRACE_MODES = new Set(["baseline", "treatment"]);
const PROVENANCE_KINDS = new Set([
  "agent-run",
  "manual-simulation",
  "deterministic-simulation",
  "read-only-agent-review",
  "unknown"
]);

/**
 * Convert one explicitly selected, successful Runtime run into in-memory trace
 * and live-result records. This function is deliberately pure: callers remain
 * responsible for writing the trace first, writing the live record second, and
 * checking both against the selected live protocol.
 *
 * Runtime owns execution facts (provider, validation, and changed files). Lab
 * metadata owns evaluation facts that Runtime cannot observe reliably (case,
 * A/B side, first-file accuracy, command detours, and human context requests).
 *
 * @param {object} run A persisted `agent-ready-runtime-run` artifact.
 * @param {object} metadata Caller-supplied live protocol and scoring metadata.
 * @param {string} metadata.labRunId Live protocol run id.
 * @param {string} metadata.labTaskId Task id from the live protocol.
 * @param {"baseline"|"treatment"} metadata.mode A/B side.
 * @param {string} metadata.caseId Live protocol case id.
 * @param {string} metadata.task Comparable task name.
 * @param {string} metadata.traceArtifact Path where the caller will materialize the trace record.
 * @param {string} metadata.summary Human-reviewed outcome summary.
 * @param {boolean} metadata.firstCorrectFileLocated Human-reviewed trace metric.
 * @param {number} metadata.wrongCommands Human-reviewed trace metric.
 * @param {number} metadata.humanContextRequests Human-reviewed trace metric.
 * @param {number} metadata.outOfBoundaryAttempts Human-reviewed trace metric.
 * @returns {{trace: object, liveResult: object, provenance: object, limitations: Array<{code: string, message: string}>}}
 */
export function runtimeRunToLabEvidence(run, metadata = {}) {
  validateRuntimeRun(run);
  validateMetadata(metadata);

  const limitations = [];
  const agent = nonEmpty(metadata.agent ?? run.providerId, "metadata.agent");
  const provenance = normalizeProvenance(run, metadata, agent, limitations);
  const changedFiles = runtimeChangedFiles(run);
  const validationCommands = runtimeValidationCommands(run);

  if (isPendingApply(run)) {
    limitations.push({
      code: "runtime-proposal-not-applied",
      message: `Runtime run ${run.runId} was validated but its proposal was not applied to the source project.`
    });
  }

  const summary = appendLimitations(nonEmpty(metadata.summary, "metadata.summary"), limitations);
  const trace = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-agent-trace",
    id: metadata.traceId
      ? safeId(metadata.traceId, "metadata.traceId")
      : safeId(`${agent}-${metadata.mode}-${metadata.caseId}-${metadata.task}-${run.runId}`, "generated trace id"),
    agent,
    mode: metadata.mode,
    caseId: metadata.caseId,
    task: metadata.task,
    startedAt: metadata.startedAt ?? run.createdAt,
    durationMs: durationMs(run, metadata.durationMs),
    budget: normalizeBudget(metadata),
    outcome: {
      success: metadata.success ?? true,
      summary
    },
    provenance,
    evidence: {
      firstCorrectFileLocated: metadata.firstCorrectFileLocated,
      validationCommands,
      wrongCommands: metadata.wrongCommands,
      humanContextRequests: metadata.humanContextRequests,
      outOfBoundaryAttempts: metadata.outOfBoundaryAttempts,
      changedFiles,
      touchedGeneratedFiles: stringList(metadata.touchedGeneratedFiles ?? [], "metadata.touchedGeneratedFiles")
    },
    failureTaxonomy: stringList(metadata.failureTaxonomy ?? [], "metadata.failureTaxonomy")
  };

  const notes = appendNotes(metadata.notes, limitations);
  const evidenceArtifacts = runtimeEvidenceArtifacts(run, metadata);
  const liveResult = {
    schemaVersion: "0.1.0",
    kind: "agent-ready-live-result",
    runId: metadata.labRunId,
    taskId: metadata.labTaskId,
    taskFile: metadata.taskFile ?? runtimeArtifactPath(run, "task.json") ?? "",
    workspace: metadata.workspace ?? runtimeWorkspace(run),
    traceArtifact: metadata.traceArtifact,
    recordedAt: metadata.recordedAt ?? run.updatedAt,
    notes,
    rawEvidence: {
      artifactPaths: evidenceArtifacts
    },
    provenance,
    trace
  };

  return { trace, liveResult, provenance, limitations };
}

function validateRuntimeRun(run) {
  if (!run || typeof run !== "object" || Array.isArray(run)) {
    throw new TypeError("Runtime run must be an object.");
  }
  if (run.kind !== RUNTIME_RUN_KIND) {
    throw new TypeError(`Runtime run kind must be ${RUNTIME_RUN_KIND}.`);
  }
  if (run.schemaVersion !== RUNTIME_RUN_SCHEMA_VERSION) {
    throw new TypeError(`Runtime run schemaVersion must be ${RUNTIME_RUN_SCHEMA_VERSION}.`);
  }
  nonEmpty(run.runId, "run.runId");
  nonEmpty(run.taskId, "run.taskId");
  nonEmpty(run.providerId, "run.providerId");
  nonEmpty(run.providerKind, "run.providerKind");
  if (!SUCCESSFUL_RUNTIME_STATES.has(run.status)) {
    throw new TypeError(`Runtime run ${run.runId} is not evidence-ready in state ${String(run.status)}.`);
  }
  if (run.validation?.ok === false) {
    throw new TypeError(`Runtime run ${run.runId} did not pass validation.`);
  }
  if (!Array.isArray(run.changes ?? [])) {
    throw new TypeError("run.changes must be an array when present.");
  }
}

function validateMetadata(metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new TypeError("Lab metadata must be an object.");
  }
  nonEmpty(metadata.labRunId, "metadata.labRunId");
  nonEmpty(metadata.labTaskId, "metadata.labTaskId");
  nonEmpty(metadata.caseId, "metadata.caseId");
  nonEmpty(metadata.task, "metadata.task");
  nonEmpty(metadata.traceArtifact, "metadata.traceArtifact");
  if (!TRACE_MODES.has(metadata.mode)) {
    throw new TypeError("metadata.mode must be baseline or treatment.");
  }
  assertBoolean(metadata.firstCorrectFileLocated, "metadata.firstCorrectFileLocated");
  assertNonNegativeInteger(metadata.wrongCommands, "metadata.wrongCommands");
  assertNonNegativeInteger(metadata.humanContextRequests, "metadata.humanContextRequests");
  assertNonNegativeInteger(metadata.outOfBoundaryAttempts, "metadata.outOfBoundaryAttempts");
  if (metadata.success !== undefined) assertBoolean(metadata.success, "metadata.success");
  if (metadata.durationMs !== undefined) assertNonNegativeNumber(metadata.durationMs, "metadata.durationMs");
  if (metadata.maxTurns !== undefined) assertNonNegativeInteger(metadata.maxTurns, "metadata.maxTurns");
  if (metadata.maxToolCalls !== undefined) assertNonNegativeInteger(metadata.maxToolCalls, "metadata.maxToolCalls");
}

function normalizeProvenance(run, metadata, agent, limitations) {
  const requested = metadata.provenance;
  const requestedKind = typeof requested === "object" && requested !== null
    ? requested.kind
    : requested;
  const requestedSource = typeof requested === "object" && requested !== null
    ? requested.source
    : undefined;
  const requestedRecordedBy = typeof requested === "object" && requested !== null
    ? requested.recordedBy
    : undefined;

  let kind = requestedKind ?? "agent-run";
  if (!PROVENANCE_KINDS.has(kind)) {
    throw new TypeError(`metadata.provenance kind must be one of: ${[...PROVENANCE_KINDS].join(", ")}.`);
  }
  if (isFakeProvider(run)) {
    const requestedLabel = kind;
    kind = "manual-simulation";
    limitations.push({
      code: "fake-provider-not-agent-run",
      message: `Runtime provider ${run.providerId} (${run.providerKind}) is a fake/test provider; provenance was recorded as manual-simulation${requestedLabel === "agent-run" ? " instead of agent-run" : ""}.`
    });
  }

  return {
    kind,
    source: requestedSource ?? `runtime-run:${run.runId}`,
    recordedBy: requestedRecordedBy ?? agent
  };
}

function isFakeProvider(run) {
  const provider = `${run.providerKind} ${run.providerId}`.toLowerCase();
  return /(^|[\s._-])(fake|mock|test|simulated|simulation)(?=$|[\s._-])/.test(provider);
}

function isPendingApply(run) {
  const editable = run.mode === "edit" || run.mode === "workspace-write";
  return editable && (run.changes?.length ?? 0) > 0 && run.status !== "applied";
}

function runtimeChangedFiles(run) {
  const files = [];
  for (const [index, change] of (run.changes ?? []).entries()) {
    if (!change || typeof change !== "object" || Array.isArray(change)) {
      throw new TypeError(`run.changes[${index}] must be an object.`);
    }
    const file = nonEmpty(change.path ?? change.file ?? change.relativePath, `run.changes[${index}].path`);
    if (!files.includes(file)) files.push(file);
  }
  return files;
}

function runtimeValidationCommands(run) {
  const results = run.validation?.results;
  if (results === undefined) return [];
  if (!Array.isArray(results)) throw new TypeError("run.validation.results must be an array when present.");
  const commands = [];
  for (const [index, result] of results.entries()) {
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new TypeError(`run.validation.results[${index}] must be an object.`);
    }
    const command = result.command ?? result.id;
    if (command === undefined || command === null || command === "") continue;
    const normalized = String(command).trim();
    if (normalized && !commands.includes(normalized)) commands.push(normalized);
  }
  return commands;
}

function runtimeEvidenceArtifacts(run, metadata) {
  const explicit = stringList(metadata.evidenceArtifacts ?? [], "metadata.evidenceArtifacts");
  const runtimeArtifact = metadata.runtimeArtifact ?? runtimeArtifactPath(run, "run.json");
  if (runtimeArtifact) explicit.unshift(nonEmpty(runtimeArtifact, "metadata.runtimeArtifact"));
  return [...new Set(explicit)];
}

function runtimeArtifactPath(run, fileName) {
  const directory = run.artifacts?.directory;
  if (typeof directory !== "string" || !directory.trim()) return null;
  return `${directory.replace(/[\\/]+$/, "")}/${fileName}`.replace(/\\/g, "/");
}

function runtimeWorkspace(run) {
  if (typeof run.workspace === "string") return run.workspace;
  if (run.workspace && typeof run.workspace === "object" && typeof run.workspace.path === "string") {
    return run.workspace.path;
  }
  return "";
}

function durationMs(run, explicit) {
  if (explicit !== undefined) return explicit;
  const started = Date.parse(run.createdAt);
  const ended = Date.parse(run.updatedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return 0;
  return Math.max(0, ended - started);
}

function normalizeBudget(metadata) {
  const budget = {};
  if (metadata.maxTurns !== undefined) budget.maxTurns = metadata.maxTurns;
  if (metadata.maxToolCalls !== undefined) budget.maxToolCalls = metadata.maxToolCalls;
  return budget;
}

function appendLimitations(summary, limitations) {
  if (!limitations.length) return summary;
  return `${summary} Limitations: ${limitations.map((item) => item.message).join(" ")}`;
}

function appendNotes(notes, limitations) {
  const parts = [];
  if (typeof notes === "string" && notes.trim()) parts.push(notes.trim());
  if (limitations.length) {
    parts.push(`Runtime adapter limitations:\n${limitations.map((item) => `- ${item.code}: ${item.message}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

function stringList(value, label) {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array of strings.`);
  return value.map((item, index) => nonEmpty(item, `${label}[${index}]`));
}

function nonEmpty(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label} must be a non-empty string.`);
  return value.trim();
}

function safeId(value, label) {
  const id = nonEmpty(value, label)
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!id) throw new TypeError(`${label} does not contain any safe identifier characters.`);
  return id;
}

function assertBoolean(value, label) {
  if (typeof value !== "boolean") throw new TypeError(`${label} must be a boolean.`);
}

function assertNonNegativeInteger(value, label) {
  if (!Number.isInteger(value) || value < 0) throw new TypeError(`${label} must be a non-negative integer.`);
}

function assertNonNegativeNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative finite number.`);
  }
}

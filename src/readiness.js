export const schemaVersion = "0.2.0";
export const kind = "agent-ready-readiness-snapshot";

export const legacyGateAliases = Object.freeze({
  "local-framework-ready": "product-ready",
  "external-evidence-ready": "external-calibration-ready",
  "completion-ready": "lab-completion-ready",
  "ci-release-ready": "remote-ci-ready"
});

/**
 * Build a deterministic readiness snapshot from normalized, side-effect-free inputs.
 * Missing booleans fail closed. The snapshot intentionally has no top-level ready or
 * complete flag; consumers must select the domain that matches their decision.
 */
export function buildReadinessSnapshot(input = {}) {
  assertRecord(input, "Readiness input");
  const productInput = recordOrEmpty(input.product, "product");
  const labInput = recordOrEmpty(input.lab, "lab");
  const ciInput = recordOrEmpty(input.ci, "ci");
  const decisionsInput = recordOrEmpty(input.decisions, "decisions");

  const contractValid = booleanField(productInput, "contractValid");
  const adaptersCurrent = booleanField(productInput, "adaptersCurrent");
  const validationPlanValid = booleanField(productInput, "validationPlanValid");
  const doctorBlockingFindings = countField(productInput, "doctorBlockingFindings", [], null);
  const productBlockers = [
    ...(!contractValid ? ["contract-invalid"] : []),
    ...(!adaptersCurrent ? ["adapters-not-current"] : []),
    ...(!validationPlanValid ? ["validation-plan-invalid"] : []),
    ...(doctorBlockingFindings === null ? ["doctor-status-unknown"] : doctorBlockingFindings > 0 ? ["doctor-blocking-findings"] : [])
  ];

  const live = booleanField(labInput, "live");
  const officialBenchmark = booleanField(labInput, "officialBenchmark");
  const requestedExternalCalibration = booleanField(labInput, "externalCalibration");
  const localStrict = booleanField(ciInput, "localStrict");
  const remoteWorkflow = booleanField(ciInput, "remoteWorkflow");
  const requestedRemoteReady = booleanField(ciInput, "remoteReady");

  const decisionItems = normalizeDecisionItems(decisionsInput.items);
  const openDecisions = countField(decisionsInput, "open", ["needsHumanDecision"], null);
  const approvalRequired = countField(decisionsInput, "approvalRequired", [], null);
  const diagnostics = normalizeDiagnostics(input.diagnostics);

  return {
    schemaVersion,
    kind,
    product: {
      ready: productBlockers.length === 0,
      contractValid,
      adaptersCurrent,
      validationPlanValid,
      doctorBlockingFindings,
      blockers: productBlockers
    },
    lab: {
      enabled: booleanField(labInput, "enabled"),
      local: booleanField(labInput, "local"),
      live,
      officialBenchmark,
      externalCalibration: requestedExternalCalibration && live && officialBenchmark,
      freshness: booleanField(labInput, "freshness"),
      auditComplete: booleanField(labInput, "auditComplete")
    },
    ci: {
      localStrict,
      remoteWorkflow,
      remoteReady: requestedRemoteReady && localStrict && remoteWorkflow
    },
    decisions: {
      resolved: openDecisions === 0 && approvalRequired === 0,
      open: openDecisions,
      approvalRequired,
      count: decisionItems.length,
      items: decisionItems
    },
    diagnostics,
    sources: canonicalJson(recordOrEmpty(input.sources, "sources"), "sources")
  };
}

/**
 * Project a canonical snapshot into the stable subset of the existing check shape.
 * Canonical gates are counted once; legacy gate IDs are explicit aliases.
 */
export function buildLegacyCheckProjection(snapshot) {
  assertSnapshot(snapshot);
  const lintErrors = Number(!snapshot.product.contractValid) + Number(!snapshot.product.adaptersCurrent);
  const checks = [
    check("contract.lint", lintErrors === 0, `${lintErrors} product contract or adapter error(s).`),
    check("validation.verifyDryRun", snapshot.product.validationPlanValid, "Validation plan is valid."),
    check("doctor.blocking", snapshot.product.doctorBlockingFindings === 0, `${snapshot.product.doctorBlockingFindings} blocking doctor finding(s).`)
  ];
  const counts = countCheckStatuses(checks);
  const canonicalGates = buildCanonicalLegacyGates(snapshot);
  const statusById = Object.fromEntries(canonicalGates.map((item) => [item.id, item.status]));
  for (const [alias, canonical] of Object.entries(legacyGateAliases)) {
    statusById[alias] = statusById[canonical];
  }
  const gates = [
    ...canonicalGates,
    ...Object.entries(legacyGateAliases).map(([id, aliasFor]) => ({
      id,
      aliasFor,
      status: statusById[aliasFor]
    }))
  ];
  const blockedIds = canonicalGates.filter((item) => item.status === "blocked").map((item) => item.id);

  return {
    schemaVersion,
    kind: "agent-ready-check",
    mode: "readiness-snapshot",
    strict: false,
    ok: snapshot.product.ready,
    summary: {
      lint: {
        errors: lintErrors,
        warnings: 0,
        ok: lintErrors === 0
      },
      verifyDryRun: {
        ok: snapshot.product.validationPlanValid,
        commands: null
      },
      doctor: {
        ok: snapshot.product.doctorBlockingFindings === 0,
        blockingFindings: snapshot.product.doctorBlockingFindings
      },
      evidenceReadiness: {
        localEvidenceReady: snapshot.lab.local,
        externalEvidenceReady: snapshot.lab.live,
        publicBenchmarkReady: snapshot.lab.officialBenchmark,
        externalCalibrationReady: snapshot.lab.externalCalibration
      },
      livePairVerification: {
        externalEvidenceReady: snapshot.lab.live
      },
      benchmarkOfficial: {
        officialEvidenceReady: snapshot.lab.officialBenchmark
      },
      reportsFreshness: {
        fresh: snapshot.lab.freshness,
        reports: null,
        diagnostics: snapshot.lab.freshness ? 0 : 1
      },
      decisionQueue: {
        items: snapshot.decisions.count,
        needsHumanDecision: snapshot.decisions.open,
        approvalRequired: snapshot.decisions.approvalRequired
      },
      decisionItems: legacyDecisionItems(snapshot.decisions.items),
      completionAudit: {
        overallStatus: snapshot.lab.auditComplete ? "complete" : "unknown"
      },
      ciWorkflowIntegration: {
        localStrict: snapshot.ci.localStrict,
        checkCiScriptPresent: snapshot.ci.localStrict,
        remoteWorkflow: snapshot.ci.remoteWorkflow,
        workflowFiles: snapshot.ci.remoteWorkflow ? 1 : 0,
        remoteReady: snapshot.ci.remoteReady,
        approvalRequired: snapshot.decisions.approvalRequired === null ? null : snapshot.decisions.approvalRequired > 0
      },
      checks: counts,
      readinessGates: {
        productReady: snapshot.product.ready,
        localReady: statusById["product-ready"] === "passed",
        externalReady: statusById["external-calibration-ready"] === "passed",
        ciLocalStrict: snapshot.ci.localStrict,
        ciRemoteReady: snapshot.ci.remoteReady,
        blockedIds,
        statusById,
        aliases: { ...legacyGateAliases }
      }
    },
    checks,
    gates,
    nextActions: []
  };
}

function buildCanonicalLegacyGates(snapshot) {
  return [
    gate("product-ready", snapshot.product.ready),
    gate("decisions-resolved", snapshot.decisions.resolved),
    gate("live-agent-pair-ready", snapshot.lab.live),
    gate("official-benchmark-ready", snapshot.lab.officialBenchmark),
    gate("external-calibration-ready", snapshot.lab.externalCalibration),
    gate("lab-completion-ready", snapshot.lab.auditComplete),
    gate("ci-local-strict-ready", snapshot.ci.localStrict),
    gate("remote-ci-ready", snapshot.ci.remoteReady)
  ];
}

function gate(id, passed) {
  return { id, status: passed ? "passed" : "blocked" };
}

function check(id, passed, message) {
  return { id, status: passed ? "passed" : "failed", message };
}

function countCheckStatuses(checks) {
  return checks.reduce((counts, item) => {
    counts[item.status] += 1;
    return counts;
  }, { passed: 0, warning: 0, failed: 0 });
}

function normalizeDecisionItems(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError("decisions.items must be an array.");
  const ids = new Set();
  const items = value.map((item, index) => {
    const normalized = canonicalJson(item, `decisions.items[${index}]`);
    if (!isRecord(normalized) || typeof normalized.id !== "string" || !normalized.id.trim()) {
      throw new TypeError(`decisions.items[${index}].id must be a non-empty string.`);
    }
    if (ids.has(normalized.id)) throw new TypeError(`decisions.items ids must be unique: ${normalized.id}.`);
    ids.add(normalized.id);
    if (normalized.impactedGates !== undefined) {
      if (!Array.isArray(normalized.impactedGates) || normalized.impactedGates.some((gateId) => typeof gateId !== "string" || !gateId.trim())) {
        throw new TypeError(`decisions.items[${index}].impactedGates must be an array of non-empty strings.`);
      }
      normalized.impactedGates = [...new Set(normalized.impactedGates.map(canonicalGateId))].sort(compareStrings);
    }
    return normalized;
  });
  return items.sort((left, right) => compareStrings(left.id, right.id) || compareJson(left, right));
}

function legacyDecisionItems(items) {
  const aliasesByCanonical = Object.entries(legacyGateAliases).reduce((result, [alias, canonical]) => {
    (result[canonical] ??= []).push(alias);
    return result;
  }, {});
  return items.map((item) => ({
    ...item,
    ...(item.impactedGates === undefined ? {} : {
      impactedGates: [...new Set(item.impactedGates.flatMap((gateId) => [gateId, ...(aliasesByCanonical[gateId] ?? [])]))].sort(compareStrings)
    })
  }));
}

function canonicalGateId(id) {
  return legacyGateAliases[id] ?? id;
}

function normalizeDiagnostics(value) {
  const source = value === undefined
    ? []
    : Array.isArray(value)
      ? value
      : recordOrEmpty(value, "diagnostics").items ?? [];
  if (!Array.isArray(source)) throw new TypeError("diagnostics.items must be an array.");
  const allowedSeverities = new Set(["error", "warning", "info"]);
  const items = source.map((item, index) => {
    assertRecord(item, `diagnostics.items[${index}]`);
    const severity = item.severity ?? "info";
    if (!allowedSeverities.has(severity)) {
      throw new TypeError(`diagnostics.items[${index}].severity must be error, warning, or info.`);
    }
    const code = requiredString(item.code, `diagnostics.items[${index}].code`);
    const message = requiredString(item.message, `diagnostics.items[${index}].message`);
    const blocking = item.blocking === undefined ? severity === "error" : booleanValue(item.blocking, `diagnostics.items[${index}].blocking`);
    return {
      severity,
      code,
      message,
      blocking,
      ...(item.source === undefined ? {} : { source: requiredString(item.source, `diagnostics.items[${index}].source`) }),
      ...(item.details === undefined ? {} : { details: canonicalJson(item.details, `diagnostics.items[${index}].details`) })
    };
  }).sort(compareDiagnostics);
  return {
    errors: items.filter((item) => item.severity === "error").length,
    warnings: items.filter((item) => item.severity === "warning").length,
    infos: items.filter((item) => item.severity === "info").length,
    blocking: items.filter((item) => item.blocking).length,
    items
  };
}

function compareDiagnostics(left, right) {
  const rank = { error: 0, warning: 1, info: 2 };
  return rank[left.severity] - rank[right.severity] ||
    compareStrings(left.code, right.code) ||
    compareStrings(left.message, right.message) ||
    compareJson(left, right);
}

function compareJson(left, right) {
  return compareStrings(JSON.stringify(left), JSON.stringify(right));
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function booleanField(object, key) {
  if (object[key] === undefined) return false;
  return booleanValue(object[key], key);
}

function booleanValue(value, label) {
  if (typeof value !== "boolean") throw new TypeError(`${label} must be a boolean.`);
  return value;
}

function countField(object, key, aliases = [], defaultValue = 0) {
  const candidate = [key, ...aliases].find((name) => object[name] !== undefined);
  if (!candidate) return defaultValue;
  const value = object[candidate];
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${candidate} must be a non-negative safe integer.`);
  }
  return value;
}

function requiredString(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label} must be a non-empty string.`);
  return value;
}

function recordOrEmpty(value, label) {
  if (value === undefined) return {};
  assertRecord(value, label);
  return value;
}

function assertSnapshot(snapshot) {
  assertRecord(snapshot, "Readiness snapshot");
  if (snapshot.schemaVersion !== schemaVersion || snapshot.kind !== kind) {
    throw new TypeError(`Readiness snapshot must use ${kind} schema ${schemaVersion}.`);
  }
  for (const domain of ["product", "lab", "ci", "decisions", "diagnostics", "sources"]) {
    assertRecord(snapshot[domain], `Readiness snapshot ${domain}`);
  }
}

function assertRecord(value, label) {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object.`);
}

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalJson(value, label) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label} must contain only finite numbers.`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => canonicalJson(item, `${label}[${index}]`));
  if (isRecord(value)) {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      result[key] = canonicalJson(value[key], `${label}.${key}`);
    }
    return result;
  }
  throw new TypeError(`${label} must contain only JSON-compatible values.`);
}

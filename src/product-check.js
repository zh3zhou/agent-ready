import path from "node:path";
import { doctorProject } from "./doctor.js";
import { pathExists } from "./fs-utils.js";
import { isLabEnabled, loadProject } from "./project.js";
import { buildReadinessSnapshot } from "./readiness.js";

/**
 * Run the deterministic product readiness gate without loading the optional
 * evaluation laboratory implementation.
 *
 * @param {string} root
 * @param {{strict?: boolean, ci?: boolean}} [options]
 */
export async function checkProject(root, options = {}) {
  const strict = Boolean(options.strict || options.ci);
  const mode = options.ci ? "ci" : strict ? "strict" : "default";
  const doctor = await doctorProject(root, { strict });
  const project = await loadProjectForCheck(root);
  const blockingSeverities = strict ? new Set(["error", "warning"]) : new Set(["error"]);
  const blocks = (finding) => blockingSeverities.has(finding.severity);
  const categoryFindings = (categories) => doctor.findings.filter((finding) => categories.includes(finding.category));
  const contractFindings = categoryFindings(["contract/schema", "command-doc drift", "structure", "agent usability"]);
  const adapterFindings = categoryFindings(["adapters"]);
  const validationFindings = categoryFindings(["validation"]);
  const boundaryFindings = categoryFindings(["boundaries"]);
  const contractValid = !contractFindings.some(blocks);
  const adaptersCurrent = !adapterFindings.some(blocks);
  const validationPlanValid = !validationFindings.some(blocks);
  const boundariesValid = !boundaryFindings.some((finding) => ["error", "warning"].includes(finding.severity));
  const doctorBlockingFindings = doctor.findings.filter(blocks).length;
  const manifestPresent = pathExists(path.join(root, ".agent/evals/manifest.json"));
  const enabled = isLabEnabled(project);
  const localStrict = doctor.summary.errors === 0 && doctor.summary.warnings === 0 && boundariesValid;

  const readiness = buildReadinessSnapshot({
    product: {
      contractValid: contractValid && boundariesValid,
      adaptersCurrent,
      validationPlanValid,
      doctorBlockingFindings
    },
    lab: {
      enabled,
      local: false,
      live: false,
      officialBenchmark: false,
      externalCalibration: false,
      freshness: false,
      auditComplete: false
    },
    ci: {
      localStrict,
      remoteWorkflow: Boolean(doctor.facts.hasGitHubActions),
      remoteReady: false
    },
    decisions: {},
    diagnostics: doctor.findings.map((finding) => ({
      severity: finding.severity,
      code: finding.id,
      message: finding.recommendation,
      blocking: blocks(finding),
      source: finding.category,
      details: { subject: finding.subject, evidence: finding.evidence }
    })),
    sources: {
      doctor: "live",
      lab: manifestPresent ? "manifest-presence-only" : "not-recomputed",
      labInitialized: enabled && manifestPresent,
      remoteCi: "workflow-presence-only"
    }
  });

  const checks = [
    productCheck("contract.lint", contractValid && boundariesValid, contractFindings, boundaryFindings),
    productCheck("adapters.current", adaptersCurrent, adapterFindings),
    productCheck("validation.verifyDryRun", validationPlanValid, validationFindings),
    {
      id: "product.doctor",
      status: doctorBlockingFindings > 0 ? "failed" : doctor.summary.warnings > 0 ? "warning" : "passed",
      message: `${doctor.summary.errors} errors, ${doctor.summary.warnings} warnings, ${doctor.summary.infos} info.`,
      details: { summary: doctor.summary, findings: doctor.findings }
    }
  ];
  const counts = countStatuses(checks);
  const nextActions = [...new Set(doctor.findings
    .filter((finding) => finding.severity !== "info")
    .map((finding) => finding.recommendation))];

  return {
    schemaVersion: "0.2.0",
    kind: "agent-ready-check",
    createdAt: new Date().toISOString(),
    root,
    mode,
    strict,
    ok: readiness.product.ready,
    readiness,
    summary: {
      product: readiness.product,
      lab: readiness.lab,
      ci: readiness.ci,
      doctor: doctor.summary,
      checks: counts
    },
    checks,
    nextActions
  };
}

async function loadProjectForCheck(root) {
  try {
    return await loadProject(root);
  } catch {
    return null;
  }
}

function countStatuses(checks) {
  return checks.reduce((counts, item) => {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
    return counts;
  }, { passed: 0, warning: 0, failed: 0 });
}

function productCheck(id, passed, ...findingGroups) {
  const findings = findingGroups.flat();
  const errors = findings.filter((item) => item.severity === "error").length;
  const warnings = findings.filter((item) => item.severity === "warning").length;
  return {
    id,
    status: passed ? (warnings > 0 ? "warning" : "passed") : "failed",
    message: `${errors} errors, ${warnings} warnings.`,
    details: { findings }
  };
}

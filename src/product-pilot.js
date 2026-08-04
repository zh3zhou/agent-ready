import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, readdir, readlink, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { checkProject } from "./product-check.js";
import { auditRepository } from "./repository-audit.js";
import { doctorProject } from "./doctor.js";
import { copyDir, listFiles, pathExists, readJson, readText, stableStringify, writeTextFile } from "./fs-utils.js";
import { initProject, planProjectInitialization } from "./generate.js";
import { optimizeProject } from "./optimize.js";
import { scanRepository } from "./scan.js";

const TARGET_REPOSITORIES = 6;
const GENERATED_SURFACES = [
  "AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md",
  ".clinerules/agent-ready.md", ".aider.conf.yml", "docs/agent/project-map.md",
  "docs/agent/commands.md", "docs/agent/validation.md", "docs/agent/safety.md",
  "docs/agent/known-failures.md"
];
const LAB_ONLY_PATTERN = /\b(?:eval|live|benchmark|claims|audit)\b|\.agent\/(?:evals|tasks)(?:\/|\b)/i;
const FINDING_LABELS = ["tp", "fp", "fn", "uncertain"];
const PLAN_LABELS = ["accept", "reject", "blocked"];
const REASON_CODES = ["accurate", "missing-evidence", "unsupported-inference", "unsafe", "useful", "not-useful", "unclear", "other"];
const FINDING_SEVERITIES = ["error", "warning", "info"];
const FINDING_CATEGORIES = ["contract/schema", "command-doc drift", "validation", "adapters", "boundaries", "structure", "agent usability"];
const PLAN_IDS = ["commands", "docs", "contract", "adapters", "validation", "boundaries"];
const PLAN_RISKS = ["high", "medium", "low"];

export function containsLabOnlyContent(value) {
  return LAB_ONLY_PATTERN.test(String(value));
}

export async function runProductPilot(roots, options = {}) {
  if (!Array.isArray(roots) || !roots.length) throw new Error("Product pilot requires at least one repository root.");
  const canonicalInputRoots = await Promise.all(roots.map((root) => realpath(path.resolve(root))));
  for (const output of [options.outJson, options.outMarkdown].filter(Boolean)) {
    await assertOutputOutsideSources(path.resolve(output), canonicalInputRoots);
  }
  const repositories = [];
  const seenRoots = new Set();
  const seenFingerprints = new Set();
  for (let index = 0; index < roots.length; index += 1) {
    const sourceRoot = path.resolve(roots[index]);
    const id = `R${String(index + 1).padStart(2, "0")}`;
    const canonicalRoot = await realpath(sourceRoot);
    const fingerprint = await sampleFingerprint(sourceRoot);
    if (seenRoots.has(canonicalRoot) || seenFingerprints.has(fingerprint)) {
      repositories.push({ id, status: "duplicate-sample", findings: [], misses: [], plans: [] });
      continue;
    }
    seenRoots.add(canonicalRoot);
    seenFingerprints.add(fingerprint);
    repositories.push(await evaluateRepository(sourceRoot, id, { ...options, sampleToken: randomUUID() }));
  }
  const report = buildPilotReport(repositories, options);
  if (options.outJson) {
    await assertOutputOutsideSources(path.resolve(options.outJson), canonicalInputRoots);
    const jsonReport = { ...report };
    delete jsonReport.markdown;
    await writeTextFile(path.resolve(options.outJson), `${JSON.stringify(jsonReport, null, 2)}\n`);
  }
  if (options.outMarkdown) {
    await assertOutputOutsideSources(path.resolve(options.outMarkdown), canonicalInputRoots);
    await writeTextFile(path.resolve(options.outMarkdown), report.markdown);
  }
  return report;
}

async function evaluateRepository(sourceRoot, id, options) {
  const temp = await mkdtemp(path.join(os.tmpdir(), `agent-ready-pilot-${id}-`));
  let stage = "scan";
  try {
    const scanResult = await timed(() => scanRepository(sourceRoot));
    const auditResult = await timed(() => auditRepository(sourceRoot));
    stage = "copy";
    await copyDir(sourceRoot, temp, { excludeSensitive: true });
    stage = "preview";
    const previewBefore = await repositoryStateSnapshot(temp);
    const previewResult = await timed(() => planProjectInitialization(temp, { profile: "minimal", adapters: ["agents"] }));
    const previewAfter = await repositoryStateSnapshot(temp);
    const previewObservation = compareRepositoryStates(previewBefore, previewAfter);
    stage = "init";
    const initResult = await timed(() => initProject(temp, { profile: "minimal", adapters: ["agents"] }));
    stage = "doctor";
    const doctorResult = await timed(() => doctorProject(temp));
    stage = "optimize";
    const optimizeResult = await timed(() => optimizeProject(temp, { doctor: doctorResult.value }));
    stage = "check";
    const checkResult = await timed(() => checkProject(temp));
    const generated = await generatedContentSummary(temp);
    return {
      id,
      sampleToken: options.sampleToken,
      status: "awaiting-review",
      profile: {
        repositoryType: scanResult.value.repoType ?? "unknown",
        packageManager: scanResult.value.packageManager?.name ?? "unknown",
        typescript: Boolean(scanResult.value.hasTypeScript),
        workspaceObserved: workspaceObserved(sourceRoot, scanResult.value)
      },
      timingsMs: {
        audit: auditResult.ms,
        scan: scanResult.ms,
        preview: previewResult.ms,
        init: initResult.ms,
        doctor: doctorResult.ms,
        optimize: optimizeResult.ms,
        check: checkResult.ms
      },
      product: {
        ready: checkResult.value.readiness.product.ready,
        auditUnderFiveSeconds: auditResult.ms < 5000,
        checkUnderFiveSeconds: checkResult.ms < 5000,
        audit: {
          confirmed: auditResult.value.confirmed.length,
          conflicts: auditResult.value.conflicted.length,
          unknowns: auditResult.value.unknown.length,
          topActions: auditResult.value.topActions.length
        },
        preview: {
          zeroWriteObserved: previewObservation.unchanged,
          observedEntries: previewBefore.records.length,
          changedPaths: previewObservation.changedPaths,
          files: previewResult.value.files.length,
          removals: previewResult.value.removals.length,
          minimalBudgetPassed: previewResult.value.quality.minimalBudgetPassed
        },
        generated
      },
      findings: doctorResult.value.findings.map((finding) => ({
        id: finding.id,
        severity: finding.severity,
        category: finding.category,
        review: "pending",
        reasonCode: null
      })),
      misses: [],
      plans: optimizeResult.value.items.map((item) => ({
        id: item.id,
        risk: item.risk,
        blocked: Boolean(item.blockedReason),
        hasValidation: Array.isArray(item.validationCommands) && item.validationCommands.length > 0,
        hasRollback: typeof item.rollback === "string" && item.rollback.trim().length > 0,
        hasFiles: Array.isArray(item.files) && item.files.length > 0,
        fileCount: Array.isArray(item.files) ? item.files.length : 0,
        review: "pending",
        reasonCode: null
      }))
    };
  } catch (error) {
    return {
      id,
      status: "failed",
      failure: { stage, code: classifyFailure(error) },
      findings: [],
      misses: [],
      plans: []
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function buildPilotReport(repositories, options) {
  const completed = repositories.filter((item) => item.status === "awaiting-review");
  const findings = completed.reduce((total, item) => total + item.findings.length, 0);
  const plans = completed.reduce((total, item) => total + item.plans.length, 0);
  const pendingReviews = findings + plans;
  const report = {
    schemaVersion: "0.3.0",
    kind: "agent-ready-product-pilot",
    createdAt: options.createdAt ?? new Date().toISOString(),
    summary: {
      targetRepositories: TARGET_REPOSITORIES,
      attemptedRepositories: repositories.length,
      completedRepositories: completed.length,
      sampleStatus: completed.length >= 5 ? "pilot-sample-ready" : "insufficient-independent-sample",
      reviewStatus: pendingReviews === 0 ? "no-review-items" : "awaiting-human-review",
      findings,
      plans,
      pendingReviews,
      precisionEligible: false,
      acceptanceRateEligible: false
    },
    privacy: {
      repositoryIdsAnonymous: true,
      sourcePathsPersisted: false,
      sourceExcerptsPersisted: false,
      sensitiveLocalFilesCopied: false,
      sampleTokensRandomAndNonIdentifying: true,
      rawDataLocation: "os-temporary-directory-deleted-after-each-run"
    },
    reviewPolicy: {
      findingLabels: FINDING_LABELS,
      planLabels: PLAN_LABELS,
      reasonCodes: REASON_CODES,
      userConfirmationRequired: true
    },
    repositories
  };
  report.evidenceChecksum = pilotEvidenceChecksum(report);
  report.markdown = renderPilotMarkdown(report);
  return report;
}

export function renderPilotMarkdown(report) {
  const lines = [
    "# Product Diagnostic Pilot 0.3",
    "",
    `- Sample: ${report.summary.completedRepositories}/${report.summary.targetRepositories} completed (${report.summary.sampleStatus})`,
    `- Review: ${report.summary.reviewStatus}`,
    `- Findings: ${report.summary.findings}`,
    `- Plans: ${report.summary.plans}`,
    "- Source paths and excerpts persisted: no",
    "",
    "## Repositories",
    "",
    "| ID | Status | Type | Package manager | Workspace observed | Product ready | Audit/preview ms | AGENTS lines/bytes | Lab leakage | Source-only command | Check ms | Findings | Plans |",
    "| --- | --- | --- | --- | --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: |"
  ];
  for (const item of report.repositories) {
    if (item.status !== "awaiting-review") {
      const status = item.status === "failed" ? `failed:${item.failure.stage}/${item.failure.code}` : item.status;
      lines.push(`| ${item.id} | ${status} | unknown | unknown | unknown | no | n/a | n/a | unknown | unknown | n/a | 0 | 0 |`);
      continue;
    }
    lines.push(`| ${item.id} | awaiting review | ${item.profile.repositoryType} | ${item.profile.packageManager} | ${yesNo(item.profile.workspaceObserved)} | ${yesNo(item.product.ready)} | ${item.timingsMs.audit}/${item.timingsMs.preview} | ${item.product.generated.agentsLines}/${item.product.generated.agentsBytes} | ${yesNo(item.product.generated.labLeakage)} | ${yesNo(item.product.generated.sourceCheckoutCommandLeakage)} | ${item.timingsMs.check} | ${item.findings.length} | ${item.plans.length} |`);
  }
  lines.push(
    "",
    "## Finding Review",
    "",
    "| Repository | Finding | Severity | Category | Review | Reason |",
    "| --- | --- | --- | --- | --- | --- |"
  );
  if (report.metrics) {
    lines.splice(7, 0,
      `- Error precision: ${displayMetric(report.metrics.errorPrecision)}`,
      `- Plan acceptance: ${displayMetric(report.metrics.planAcceptanceRate)}`,
      `- High-risk misleading items: ${report.metrics.highRiskMisleading}`,
      `- Strict pilot gate: ${report.metrics.strictGatePassed ? "passed" : "blocked"}`
    );
  }
  for (const item of report.repositories) {
    for (const finding of [...item.findings, ...(item.misses ?? [])]) {
      lines.push(`| ${item.id} | ${finding.id} | ${finding.severity} | ${finding.category} | ${finding.review} | ${finding.reasonCode ?? "pending"} |`);
    }
  }
  if (!report.repositories.some((item) => item.findings.length || item.misses?.length)) lines.push("| none | none | none | none | none | none |");
  lines.push(
    "",
    "## Plan Review",
    "",
    "| Repository | Plan | Risk | Blocked | Files | Validation | Rollback | Review | Reason |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"
  );
  for (const item of report.repositories) {
    for (const plan of item.plans) {
      lines.push(`| ${item.id} | ${plan.id} | ${plan.risk} | ${yesNo(plan.blocked)} | ${plan.fileCount} | ${yesNo(plan.hasValidation)} | ${yesNo(plan.hasRollback)} | ${plan.review} | ${plan.reasonCode ?? "pending"} |`);
    }
  }
  if (!report.repositories.some((item) => item.plans.length)) lines.push("| none | none | none | none | none | none | none | none | none |");
  lines.push(
    "",
    "## Review Gate",
    "",
    "Precision and plan acceptance are not calculated until every item is confirmed by the user. Fewer than five independent completed repositories cannot satisfy the pilot sample gate. Fewer than ten reviewed plan items cannot satisfy an acceptance-rate gate.",
    ""
  );
  return `${lines.join("\n")}\n`;
}

export function finalizeProductPilot(input, options = {}) {
  if (input?.kind !== "agent-ready-product-pilot" || !Array.isArray(input.repositories)) {
    throw new Error("Product pilot review input has an invalid kind or repository list.");
  }
  if (input.evidenceChecksum !== pilotEvidenceChecksum(input)) {
    throw new Error("Product pilot evidence fields changed after the runner created the report.");
  }
  const report = sanitizeReviewInput(input);
  const reasonCodes = new Set(REASON_CODES);
  const findings = [];
  const plans = [];
  const completed = report.repositories.filter((repository) => repository.status === "awaiting-review" && repository.product);
  const sampleTokens = completed.map((repository) => repository.sampleToken);
  if (sampleTokens.some((token) => !token) || new Set(sampleTokens).size !== sampleTokens.length) {
    throw new Error("Completed product pilot repositories require unique runner-issued sample tokens.");
  }
  for (const repository of report.repositories) {
    if (!completed.includes(repository)) {
      if ((repository.findings?.length ?? 0) || (repository.misses?.length ?? 0) || (repository.plans?.length ?? 0)) {
        throw new Error(`Non-completed pilot repository ${repository.id} cannot contribute findings or plans.`);
      }
      continue;
    }
    for (const finding of repository.findings ?? []) {
      assertReview(finding, new Set(["tp", "fp", "uncertain"]), reasonCodes, `${repository.id}/${finding.id}`);
      findings.push(finding);
    }
    for (const miss of repository.misses ?? []) {
      assertReview(miss, new Set(["fn"]), reasonCodes, `${repository.id}/${miss.id ?? "miss"}`);
      findings.push(miss);
    }
    for (const plan of repository.plans ?? []) {
      assertReview(plan, new Set(["accept", "reject", "blocked"]), reasonCodes, `${repository.id}/${plan.id}`);
      plans.push(plan);
    }
  }
  const metrics = evaluatePilotGate({ completed, findings, plans });
  report.reviewedAt = options.reviewedAt ?? new Date().toISOString();
  report.summary.reviewStatus = "human-reviewed";
  report.summary.pendingReviews = 0;
  report.summary.completedRepositories = completed.length;
  report.summary.sampleStatus = metrics.sampleReady ? "pilot-sample-ready" : "insufficient-independent-sample";
  report.summary.precisionEligible = metrics.errorPrecision !== null;
  report.summary.acceptanceRateEligible = metrics.planAcceptanceRate !== null;
  report.metrics = metrics;
  report.markdown = renderPilotMarkdown(report);
  return report;
}

export function evaluatePilotGate({ completed, findings, plans }) {
  const errorReviewed = findings.filter((item) => item.severity === "error" && ["tp", "fp"].includes(item.review));
  const trueErrors = errorReviewed.filter((item) => item.review === "tp").length;
  const errorPrecision = errorReviewed.length ? round(trueErrors / errorReviewed.length) : null;
  const acceptanceDenominator = plans.filter((item) => ["accept", "reject"].includes(item.review)).length;
  const acceptedPlans = plans.filter((item) => item.review === "accept").length;
  const planAcceptanceRate = plans.length >= 10 && acceptanceDenominator
    ? round(acceptedPlans / acceptanceDenominator)
    : null;
  const highRiskMisleading = plans.filter((item) => item.risk === "high" && item.review === "reject" && ["unsafe", "unsupported-inference"].includes(item.reasonCode)).length
    + findings.filter((item) => item.severity === "error" && item.review === "fp" && ["unsafe", "unsupported-inference"].includes(item.reasonCode)).length;
  const planSafetyComplete = plans.every((item) => item.hasFiles && item.hasValidation && item.hasRollback);
  const sampleReady = completed.length >= 5;
  const allProductsReady = completed.every((item) => item.product.ready);
  const allChecksUnderFiveSeconds = completed.every((item) => item.product.checkUnderFiveSeconds);
  const allAuditsUnderFiveSeconds = completed.every((item) => item.product.auditUnderFiveSeconds);
  const allPreviewsZeroWrite = completed.every((item) => item.product.preview?.zeroWriteObserved === true);
  const allContentWithinBudget = completed.every((item) => item.product.generated.agentsWithinBudget);
  const noLabLeakage = completed.every((item) => !item.product.generated.labLeakage);
  const noSourceCheckoutLeakage = completed.every((item) => !item.product.generated.sourceCheckoutCommandLeakage);
  return {
    errorTruePositives: trueErrors,
    errorFalsePositives: errorReviewed.filter((item) => item.review === "fp").length,
    errorPrecision,
    planAccepted: acceptedPlans,
    planRejected: plans.filter((item) => item.review === "reject").length,
    planBlocked: plans.filter((item) => item.review === "blocked").length,
    planAcceptanceRate,
    highRiskMisleading,
    planSafetyComplete,
    sampleReady,
    allProductsReady,
    allAuditsUnderFiveSeconds,
    allChecksUnderFiveSeconds,
    allPreviewsZeroWrite,
    allContentWithinBudget,
    noLabLeakage,
    noSourceCheckoutLeakage,
    strictGatePassed: sampleReady && errorPrecision !== null && errorPrecision >= 0.9 &&
      highRiskMisleading === 0 && planSafetyComplete && allProductsReady && allAuditsUnderFiveSeconds &&
      allChecksUnderFiveSeconds && allPreviewsZeroWrite &&
      allContentWithinBudget && noLabLeakage && noSourceCheckoutLeakage
  };
}

function sanitizeReviewInput(input) {
  const repositories = input.repositories.map((repository) => ({
    id: safePattern(repository.id, /^R\d{2,3}$/, "repository id"),
    sampleToken: repository.sampleToken
      ? safePattern(repository.sampleToken, /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i, "sample token")
      : "",
    status: String(repository.status ?? "failed"),
    ...(repository.profile ? { profile: {
      repositoryType: String(repository.profile.repositoryType ?? "unknown"),
      packageManager: String(repository.profile.packageManager ?? "unknown"),
      typescript: Boolean(repository.profile.typescript),
      workspaceObserved: Boolean(repository.profile.workspaceObserved)
    } } : {}),
    ...(repository.timingsMs ? { timingsMs: {
      audit: numberOrZero(repository.timingsMs.audit),
      scan: numberOrZero(repository.timingsMs.scan),
      preview: numberOrZero(repository.timingsMs.preview),
      init: numberOrZero(repository.timingsMs.init),
      doctor: numberOrZero(repository.timingsMs.doctor),
      optimize: numberOrZero(repository.timingsMs.optimize),
      check: numberOrZero(repository.timingsMs.check)
    } } : {}),
    ...(repository.product ? { product: {
      ready: Boolean(repository.product.ready),
      auditUnderFiveSeconds: Boolean(repository.product.auditUnderFiveSeconds),
      checkUnderFiveSeconds: Boolean(repository.product.checkUnderFiveSeconds),
      audit: {
        confirmed: numberOrZero(repository.product.audit?.confirmed),
        conflicts: numberOrZero(repository.product.audit?.conflicts),
        unknowns: numberOrZero(repository.product.audit?.unknowns),
        topActions: numberOrZero(repository.product.audit?.topActions)
      },
      preview: {
        zeroWriteObserved: Boolean(repository.product.preview?.zeroWriteObserved),
        observedEntries: numberOrZero(repository.product.preview?.observedEntries),
        changedPaths: Array.isArray(repository.product.preview?.changedPaths)
          ? repository.product.preview.changedPaths.map(String).slice(0, 20)
          : [],
        files: numberOrZero(repository.product.preview?.files),
        removals: numberOrZero(repository.product.preview?.removals),
        minimalBudgetPassed: Boolean(repository.product.preview?.minimalBudgetPassed)
      },
      generated: {
        agentsLines: numberOrZero(repository.product.generated?.agentsLines),
        agentsBytes: numberOrZero(repository.product.generated?.agentsBytes),
        agentsWithinBudget: Boolean(repository.product.generated?.agentsWithinBudget),
        labLeakage: Boolean(repository.product.generated?.labLeakage),
        sourceCheckoutCommandLeakage: Boolean(repository.product.generated?.sourceCheckoutCommandLeakage)
      }
    } } : {}),
    findings: (repository.findings ?? []).map(sanitizeFinding),
    misses: (repository.misses ?? []).map(sanitizeFinding),
    plans: (repository.plans ?? []).map((item) => ({
      id: safeEnum(item.id, PLAN_IDS, "plan id"),
      risk: safeEnum(item.risk, PLAN_RISKS, "plan risk"),
      blocked: Boolean(item.blocked),
      hasFiles: Boolean(item.hasFiles),
      fileCount: numberOrZero(item.fileCount),
      hasValidation: Boolean(item.hasValidation),
      hasRollback: Boolean(item.hasRollback),
      review: String(item.review ?? "pending"),
      reasonCode: item.reasonCode === null ? null : String(item.reasonCode ?? "")
    })),
    ...(repository.failure ? { failure: {
      stage: String(repository.failure.stage ?? "unknown"),
      code: String(repository.failure.code ?? "operation-failed")
    } } : {})
  }));
  const findings = repositories.reduce((count, item) => count + item.findings.length + item.misses.length, 0);
  const plans = repositories.reduce((count, item) => count + item.plans.length, 0);
  return {
    schemaVersion: "0.3.0",
    kind: "agent-ready-product-pilot",
    createdAt: String(input.createdAt ?? ""),
    evidenceChecksum: String(input.evidenceChecksum ?? ""),
    summary: {
      targetRepositories: TARGET_REPOSITORIES,
      attemptedRepositories: repositories.length,
      completedRepositories: 0,
      sampleStatus: "insufficient-independent-sample",
      reviewStatus: "awaiting-human-review",
      findings,
      plans,
      pendingReviews: findings + plans,
      precisionEligible: false,
      acceptanceRateEligible: false
    },
    privacy: {
      repositoryIdsAnonymous: true,
      sourcePathsPersisted: false,
      sourceExcerptsPersisted: false,
      sensitiveLocalFilesCopied: false,
      sampleTokensRandomAndNonIdentifying: true,
      rawDataLocation: "os-temporary-directory-deleted-after-each-run"
    },
    reviewPolicy: {
      findingLabels: FINDING_LABELS,
      planLabels: PLAN_LABELS,
      reasonCodes: REASON_CODES,
      userConfirmationRequired: true
    },
    repositories
  };
}

function sanitizeFinding(item) {
  return {
    id: safePattern(item.id, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/, "finding id"),
    severity: safeEnum(item.severity, FINDING_SEVERITIES, "finding severity"),
    category: safeEnum(item.category, FINDING_CATEGORIES, "finding category"),
    review: String(item.review ?? "pending"),
    reasonCode: item.reasonCode === null ? null : String(item.reasonCode ?? "")
  };
}

function numberOrZero(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function safeEnum(value, allowed, label) {
  const normalized = String(value ?? "");
  if (!allowed.includes(normalized)) throw new Error(`Pilot ${label} is invalid.`);
  return normalized;
}

function safePattern(value, pattern, label) {
  const normalized = String(value ?? "");
  if (!pattern.test(normalized)) throw new Error(`Pilot ${label} is invalid.`);
  return normalized;
}

function assertReview(item, allowed, reasonCodes, label) {
  if (!allowed.has(item.review)) throw new Error(`Pilot review ${label} requires one of: ${[...allowed].join(", ")}.`);
  if (!reasonCodes.has(item.reasonCode)) throw new Error(`Pilot review ${label} requires a supported reasonCode.`);
}

function displayMetric(value) {
  return value === null ? "not eligible" : `${Math.round(value * 100)}%`;
}

async function generatedContentSummary(root) {
  const contents = [];
  for (const relative of GENERATED_SURFACES) {
    const filePath = path.join(root, relative);
    if (pathExists(filePath)) contents.push(await readText(filePath));
  }
  const agents = pathExists(path.join(root, "AGENTS.md")) ? await readText(path.join(root, "AGENTS.md")) : "";
  return {
    agentsLines: agents ? agents.split(/\r?\n/).length : 0,
    agentsBytes: Buffer.byteLength(agents),
    agentsWithinBudget: agents.split(/\r?\n/).length <= 50 && Buffer.byteLength(agents) <= 3 * 1024,
    labLeakage: contents.some(containsLabOnlyContent),
    sourceCheckoutCommandLeakage: contents.some((content) => /node bin\/agent-ready\.js/i.test(content))
  };
}

function workspaceObserved(root, scan) {
  return Boolean(scan.packageJson?.workspaces || pathExists(path.join(root, "pnpm-workspace.yaml")));
}

async function sampleFingerprint(root) {
  const packageJson = pathExists(path.join(root, "package.json")) ? await readJson(path.join(root, "package.json")) : null;
  const files = (await listFiles(root, { maxFiles: 5000 })).sort();
  return createHash("sha256").update(stableStringify({ packageJson, files })).digest("hex");
}

async function repositoryStateSnapshot(root) {
  const records = [];
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, "en"))) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) {
        records.push({ path: relative, type: "symlink", mode: info.mode, target: await readlink(absolute) });
      } else if (info.isDirectory()) {
        records.push({ path: relative, type: "directory", mode: info.mode });
        await walk(absolute);
      } else if (info.isFile()) {
        records.push({
          path: relative,
          type: "file",
          mode: info.mode,
          sha256: createHash("sha256").update(await readFile(absolute)).digest("hex")
        });
      }
    }
  }
  await walk(root);
  return { records, digest: createHash("sha256").update(stableStringify(records)).digest("hex") };
}

function compareRepositoryStates(before, after) {
  if (before.digest === after.digest) return { unchanged: true, changedPaths: [] };
  const beforeByPath = new Map(before.records.map((item) => [item.path, stableStringify(item)]));
  const afterByPath = new Map(after.records.map((item) => [item.path, stableStringify(item)]));
  const changedPaths = [...new Set([...beforeByPath.keys(), ...afterByPath.keys()])]
    .filter((item) => beforeByPath.get(item) !== afterByPath.get(item))
    .sort()
    .slice(0, 20);
  return { unchanged: false, changedPaths };
}

function pilotEvidenceChecksum(report) {
  const repositories = (report.repositories ?? []).map((repository) => ({
    id: repository.id,
    sampleToken: repository.sampleToken ?? null,
    status: repository.status,
    profile: repository.profile ?? null,
    timingsMs: repository.timingsMs ?? null,
    product: repository.product ?? null,
    findings: (repository.findings ?? []).map((item) => ({
      id: item.id,
      severity: item.severity,
      category: item.category
    })),
    plans: (repository.plans ?? []).map((item) => ({
      id: item.id,
      risk: item.risk,
      blocked: item.blocked,
      hasFiles: item.hasFiles,
      fileCount: item.fileCount,
      hasValidation: item.hasValidation,
      hasRollback: item.hasRollback
    })),
    failure: repository.failure ?? null
  }));
  return createHash("sha256").update(stableStringify({
    schemaVersion: report.schemaVersion,
    kind: report.kind,
    createdAt: report.createdAt,
    repositories
  })).digest("hex");
}

async function assertOutputOutsideSources(target, canonicalRoots) {
  let effectiveTarget;
  if (pathExists(target)) {
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw new Error("Product pilot outputs cannot be symbolic links or junctions.");
    effectiveTarget = await realpath(target);
  } else {
    let parent = path.dirname(target);
    while (!pathExists(parent)) {
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    const parentRealPath = await realpath(parent);
    effectiveTarget = path.resolve(parentRealPath, path.relative(parent, target));
  }
  for (const sourceRoot of canonicalRoots) {
    if (containsPath(sourceRoot, effectiveTarget)) {
      throw new Error("Product pilot outputs must stay outside every source repository.");
    }
  }
}

function containsPath(root, target) {
  const relative = path.relative(root, target);
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function timed(operation) {
  const start = performance.now();
  const value = await operation();
  return { value, ms: Math.round(performance.now() - start) };
}

function classifyFailure(error) {
  const message = String(error?.message ?? "");
  if (/user-owned file/i.test(message)) return "user-owned-collision";
  if (/already exists/i.test(message)) return "existing-contract";
  if (/symbolic links|junctions/i.test(message)) return "linked-path";
  return "operation-failed";
}

function yesNo(value) {
  return value ? "yes" : "no";
}

function round(value) {
  return Math.round(value * 100) / 100;
}

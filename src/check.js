import path from "node:path";
import { evalAudit } from "./audit.js";
import { evalBenchmarkFit, evalBenchmarkLocalRunReport, evalBenchmarkOfficialHandoff, evalBenchmarkOfficialVerify, evalBenchmarkReport, evalBenchmarkResultsReport, evalBenchmarkTerminalBenchPreflight } from "./benchmark.js";
import { evalCalibrate } from "./calibrate.js";
import { evalClaims } from "./claims.js";
import { decisionImpact, decisionPack, decisionPlan, decisionWorksheet, decisionWorksheetVerify } from "./decision-pack.js";
import { decisionQueue } from "./decisions.js";
import { evidenceReadiness } from "./evidence.js";
import { evalRun } from "./eval.js";
import { listFiles, pathExists, readJson, readText } from "./fs-utils.js";
import { buildGateReportFromCheck } from "./gate-core.js";
import { lintProject, summarizeDiagnostics } from "./lint.js";
import { evalLiveBundleVerify, evalLiveCompare, evalLiveControllerChecklist, evalLiveHandoff, evalLiveIntake, evalLivePacket, evalLivePairHandoff, evalLivePairVerify, evalLivePlan, evalLivePreflight, evalLiveReport, evalLiveWorksheet } from "./live.js";
import { loadProject } from "./project.js";
import { checkProject } from "./product-check.js";
import { buildReadinessSnapshot } from "./readiness.js";
import { evalRisks } from "./risks.js";
import { taskCoverage } from "./task-coverage.js";
import { traceCoverage, traceReport } from "./traces.js";
import { verifyProject } from "./verify.js";

const DEFAULT_THRESHOLDS = {
  minTreatmentSuccessRate: 0.7,
  minAverageReadinessGain: 1
};

export { checkProject };

export async function checkLabProject(root, options = {}) {
  const productResult = await checkProject(root, {
    timeoutMs: options.timeoutMs,
    strict: options.strict,
    ci: options.ci
  });
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(options.thresholds ?? {}) };
  const strict = Boolean(options.strict || options.ci);
  const mode = options.ci ? "ci" : strict ? "strict" : "default";
  const checks = [];
  const summary = {
    product: productResult.readiness.product,
    ci: productResult.readiness.ci,
    readiness: productResult.readiness
  };
  const reportCache = new Map();
  const project = await loadProjectForCheck(root);
  const acceptedRisks = project?.qualityGates?.acceptedRisks ?? [];

  await capture(checks, "contract.lint", async () => {
    const diagnostics = await lintProject(root);
    const lintSummary = summarizeDiagnostics(diagnostics);
    summary.lint = lintSummary;
    return {
      status: lintSummary.errors > 0 ? "failed" : lintSummary.warnings > 0 ? "warning" : "passed",
      message: `${lintSummary.errors} errors, ${lintSummary.warnings} warnings.`,
      details: { diagnostics }
    };
  });

  await capture(checks, "validation.verifyDryRun", async () => {
    const result = await verifyProject(root, { dryRun: true, timeoutMs: options.timeoutMs });
    summary.verifyDryRun = {
      ok: result.ok,
      commands: result.results.length
    };
    return {
      status: result.ok ? "passed" : "failed",
      message: `Planned ${result.results.length} validation commands.`,
      details: { results: result.results }
    };
  });

  await capture(checks, "eval.dryRun", async () => {
    const result = await evalRun(root, { dryRun: true });
    summary.evalDryRun = result.aggregate;
    return evalCheckResult(result.aggregate, thresholds, "Deterministic dry-run eval", riskPolicyForCheck(acceptedRisks, "eval.dryRun"));
  });

  await capture(checks, "eval.materialized", async () => {
    const runPath = path.join(root, ".agent/evals/runs/latest-materialized/run.json");
    if (!pathExists(runPath)) {
      return {
        status: "warning",
        message: "No latest materialized eval artifact found.",
        details: {
          expected: runPath,
          command: "node bin/agent-ready.js eval run --run-id latest-materialized"
        }
      };
    }
    const run = await readJson(runPath);
    summary.materializedEval = run.aggregate;
    const adapterCoverage = materializedAdapterCoverage(run);
    summary.materializedAdapterCoverage = adapterCoverage.summary;
    const result = evalCheckResult(run.aggregate, thresholds, "Latest materialized eval", riskPolicyForCheck(acceptedRisks, "eval.materialized"));
    const status = worstStatus(result.status, adapterCoverage.status);
    return {
      ...result,
      status,
      message: joinMessages(result.message, adapterCoverage.message),
      details: {
        ...result.details,
        runId: run.runId,
        artifact: runPath,
        adapterCoverage: adapterCoverage.summary,
        adapterCoverageDiagnostics: adapterCoverage.diagnostics
      }
    };
  });

  await capture(checks, "eval.liveProtocol", async () => {
    const livePath = path.join(root, ".agent/evals/live/manual-smoke");
    const manifestPath = path.join(livePath, "manifest.json");
    if (!pathExists(manifestPath)) {
      return {
        status: "warning",
        message: "No live/manual eval protocol found.",
        details: {
          expected: manifestPath,
          command: "node bin/agent-ready.js eval live init"
        }
      };
    }
    const result = await cached(reportCache, "liveReport", () => evalLiveReport(root, { input: livePath }));
    summary.liveProtocol = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    const status = errors > 0 ? "failed" : warnings > 0 || !result.summary.complete ? "warning" : "passed";
    const completeLabel = result.summary.complete ? "complete" : `${result.summary.missingResults.length} missing`;
    return {
      status,
      message: `${result.summary.completedTasks}/${result.summary.tasks} live/manual tasks recorded; ${completeLabel}; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        diagnostics: result.diagnostics,
        resultFiles: result.resultFiles
      }
    };
  });

  await capture(checks, "eval.livePairVerification", async () => {
    const livePath = path.join(root, ".agent/evals/live/manual-smoke");
    const manifestPath = path.join(livePath, "manifest.json");
    if (!pathExists(manifestPath)) {
      return {
        status: "warning",
        message: "No live/manual eval protocol found for pair verification.",
        details: {
          expected: manifestPath,
          command: "node bin/agent-ready.js eval live init"
        }
      };
    }
    const result = await cached(reportCache, "livePairVerify", () => evalLivePairVerify(root, { input: livePath }));
    summary.livePairVerification = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 ? "warning" : "passed",
      message: `external evidence ready ${result.summary.externalEvidenceReady}; pair recorded ${result.summary.pairRecorded}; pair agent-run ${result.summary.pairAgentRun}; pair evidence-ready ${result.summary.pairEvidenceReady}; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        findings: result.findings,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.liveBundle", async () => {
    const livePath = path.join(root, ".agent/evals/live/manual-smoke");
    const manifestPath = path.join(livePath, "manifest.json");
    if (!pathExists(manifestPath)) {
      return {
        status: "warning",
        message: "No live/manual eval protocol found for bundle verification.",
        details: {
          expected: manifestPath,
          command: "node bin/agent-ready.js eval live init"
        }
      };
    }
    const result = await cached(reportCache, "liveBundleVerify", () => evalLiveBundleVerify(root, { input: livePath }));
    summary.liveBundle = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 || !result.summary.ready ? "warning" : warnings > 0 ? "warning" : "passed",
      message: `bundle ready ${result.summary.ready}; ${result.summary.presentFiles}/${result.summary.expectedFiles} files present; stale ${result.summary.staleFiles}; worker briefs ${result.summary.workerBriefsReady}/${result.summary.workerBriefsExpected} contract-ready; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        files: result.files,
        workerBriefs: result.workerBriefs,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.traceCalibration", async () => {
    const tracePath = path.join(root, ".agent/evals/traces");
    if (!pathExists(tracePath)) {
      return {
        status: "warning",
        message: "No Agent trace calibration directory found.",
        details: {
          expected: tracePath,
          command: "node bin/agent-ready.js eval traces init"
        }
      };
    }
    const result = await cached(reportCache, "traceReport", () => traceReport(root));
    summary.traceCalibration = result.aggregate;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 || result.aggregate.traces < 2 ? "warning" : "passed",
      message: `${result.aggregate.traces} traces, ${errors} errors, ${warnings} warnings.`,
      details: {
        diagnostics: result.diagnostics,
        aggregate: result.aggregate
      }
    };
  });

  await capture(checks, "eval.traceCoverage", async () => {
    const result = await cached(reportCache, "traceCoverage", () => traceCoverage(root));
    summary.traceCoverage = result.summary;
    const errors = [...result.diagnostics, ...result.findings].filter((item) => item.severity === "error").length;
    const warnings = [...result.diagnostics, ...result.findings].filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 ? "warning" : "passed",
      message: `${result.summary.casesWithAnyTrace}/${result.summary.manifestCases} cases covered; ${result.summary.casesWithBothModes}/${result.summary.manifestCases} with both modes.`,
      details: {
        summary: result.summary,
        findings: result.findings,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.taskCoverage", async () => {
    const result = await cached(reportCache, "taskCoverage", () => taskCoverage(root));
    summary.taskCoverage = result.summary;
    const errors = [...result.diagnostics, ...result.findings].filter((item) => item.severity === "error").length;
    const warnings = [...result.diagnostics, ...result.findings].filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 ? "warning" : "passed",
      message: `${result.summary.manifestTasksCovered}/${result.summary.expectedTasks} task types in manifest; ${result.summary.traceTasksWithBothModes}/${result.summary.expectedTasks} with trace A/B; ${result.summary.liveTasksWithAnyResult}/${result.summary.expectedTasks} with live/manual evidence.`,
      details: {
        summary: result.summary,
        taskCoverage: result.taskCoverage,
        findings: result.findings,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.benchmarkExport", async () => {
    const exportPath = path.join(root, ".agent/evals/external/terminal-style");
    const manifestPath = path.join(exportPath, "manifest.json");
    if (!pathExists(manifestPath)) {
      return {
        status: "warning",
        message: "No terminal-style benchmark export found.",
        details: {
          expected: manifestPath,
          command: "node bin/agent-ready.js eval benchmark export --out .agent/evals/external/terminal-style"
        }
      };
    }
    const result = await cached(reportCache, "benchmarkReport", () => evalBenchmarkReport(root, { input: exportPath, requireAllCases: true }));
    summary.benchmarkExport = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 || !result.summary.complete ? "warning" : "passed",
      message: `${result.summary.tasks} terminal-style tasks; ${result.summary.complete ? "complete" : "incomplete"}; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.benchmarkResults", async () => {
    const result = await cached(reportCache, "benchmarkResultsReport", () => evalBenchmarkResultsReport(root));
    summary.benchmarkResults = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 || !result.summary.complete ? "warning" : "passed",
      message: `${result.summary.records} benchmark result records; ${result.summary.officialResults} official-comparable; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.benchmarkOfficial", async () => {
    const result = await cached(reportCache, "benchmarkOfficialVerify", () => evalBenchmarkOfficialVerify(root));
    summary.benchmarkOfficial = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 ? "warning" : "passed",
      message: `official evidence ready ${result.summary.officialEvidenceReady}; official-comparable ${result.summary.officialComparableResults}; local-custom ${result.summary.localCustomRecords}; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        findings: result.findings,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.benchmarkLocalRun", async () => {
    const result = await cached(reportCache, "benchmarkLocalRunReport", () => evalBenchmarkLocalRunReport(root));
    summary.benchmarkLocalRun = result.summary;
    const errors = result.diagnostics.filter((item) => item.severity === "error").length;
    const warnings = result.diagnostics.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 || !result.summary.complete ? "warning" : "passed",
      message: `${result.summary.passed}/${result.summary.expectedTasks} local terminal-style smoke tasks passed; recorded ${result.summary.recorded}; ${errors} errors, ${warnings} warnings.`,
      details: {
        summary: result.summary,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.calibration", async () => {
    const result = await cached(reportCache, "evalCalibrate", () => evalCalibrate(root));
    summary.evalCalibration = {
      deterministicSource: result.deterministicSource,
      traceSource: result.traceSource,
      findings: result.findings
    };
    const errors = result.findings.filter((item) => item.severity === "error").length;
    const warnings = result.findings.filter((item) => item.severity === "warning").length;
    return {
      status: errors > 0 ? "failed" : warnings > 0 ? "warning" : "passed",
      message: `${result.findings.length} findings, ${errors} errors, ${warnings} warnings.`,
      details: {
        gaps: result.gaps,
        findings: result.findings
      }
    };
  });

  await capture(checks, "eval.riskDecision", async () => {
    const result = await cached(reportCache, "evalRisks", () => evalRisks(root));
    summary.riskDecision = result.summary;
    return {
      status: "passed",
      message: `${result.summary.residualTreatmentRisks} residual treatment risks; decision required ${result.summary.decisionRequired}; acceptance preview covers all risks ${result.summary.previewWouldCoverAllRisks}.`,
      details: {
        summary: result.summary,
        residuals: result.residuals,
        acceptancePreview: result.acceptancePreview
      }
    };
  });

  await capture(checks, "ci.workflowIntegration", async () => {
    const result = await inspectCiWorkflowIntegration(root);
    summary.ciWorkflowIntegration = result;
    return {
      status: result.checkCiScriptPresent ? "passed" : "warning",
      message: `check:ci script ${result.checkCiScriptPresent}; workflow files ${result.workflowFiles}; approval required ${result.approvalRequired}.`,
      details: {
        summary: result
      }
    };
  });

  await capture(checks, "eval.evidenceReadiness", async () => {
    const result = await cached(reportCache, "evidenceReadiness", () => evidenceReadiness(root));
    summary.evidenceReadiness = result.summary;
    const errors = [...result.diagnostics, ...result.findings].filter((item) => item.severity === "error").length;
    return {
      status: errors > 0 || !result.summary.localEvidenceReady ? "warning" : "passed",
      message: `${result.summary.evidenceLevel}; local evidence ${result.summary.localEvidenceReady ? "ready" : "incomplete"}; live external A/B pairs ${result.summary.liveExternalPairs}; official benchmark results ${result.summary.officialBenchmarkResults}.`,
      details: {
        summary: result.summary,
        findings: result.findings,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.completionAudit", async () => {
    const result = await cached(reportCache, "evalAudit", () => evalAudit(root));
    summary.completionAudit = result.summary;
    const diagnostics = result.diagnostics.filter((item) => item.severity === "error").length;
    return {
      status: diagnostics > 0 || result.summary.missing > 0 ? "failed" : "passed",
      message: `${result.summary.overallStatus}; ${result.summary.complete}/${result.summary.requirements} complete, ${result.summary.partial} partial, ${result.summary.needsDecision} needing decisions, ${result.summary.missing} missing.`,
      details: {
        summary: result.summary,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.claimBoundaries", async () => {
    const context = await cachedDecisionContext(root, reportCache);
    const result = context.claims;
    summary.decisionQueue = context.decisions.summary;
    summary.decisionItems = summarizeDecisionItemsForCheck(context.decisions.items);
    summary.claimBoundaries = result.summary;
    const diagnostics = result.diagnostics.filter((item) => item.severity === "error").length;
    return {
      status: diagnostics > 0 ? "failed" : "passed",
      message: `${result.summary.overallStatus}; ${result.summary.supported}/${result.summary.claims} supported, ${result.summary.limited} limited, ${result.summary.blocked} blocked.`,
      details: {
        summary: result.summary,
        diagnostics: result.diagnostics
      }
    };
  });

  await capture(checks, "eval.gates", async () => {
    const currentCounts = countStatuses(checks);
    const readiness = buildLabReadiness(productResult, summary, checks, options);
    summary.product = readiness.product;
    summary.lab = readiness.lab;
    summary.ci = readiness.ci;
    summary.readiness = readiness;
    const checkSnapshot = {
      root,
      ok: currentCounts.failed === 0,
      readiness,
      summary: {
        ...summary,
        checks: currentCounts
      },
      checks,
      nextActions: buildNextActions(checks, { strict: false })
    };
    const result = buildGateReportFromCheck(checkSnapshot, root);
    summary.readinessGates = {
      readinessLevel: result.readinessLevel,
      ...result.summary
    };
    return {
      status: "passed",
      message: `${result.readinessLevel}; ${result.summary.passed}/${result.summary.gates} gates passed, ${result.summary.blocked} blocked.`,
      details: {
        readinessLevel: result.readinessLevel,
        summary: result.summary,
        gates: result.gates
      }
    };
  });

  if (!options.skipReportFreshness) {
    await capture(checks, "reports.freshness", async () => {
      const currentCounts = countStatuses(checks);
      const readiness = buildLabReadiness(productResult, summary, checks, options);
      const checkSnapshot = {
        root,
        ok: currentCounts.failed === 0,
        readiness,
        summary: {
          ...summary,
          checks: currentCounts
        },
        checks,
        nextActions: buildNextActions(checks, { strict: false })
      };
      const result = await checkReportFreshness(root, checkSnapshot, reportCache);
      summary.reportsFreshness = result.summary;
      return {
        status: result.diagnostics.length ? "warning" : "passed",
        message: result.diagnostics.length
          ? `${result.diagnostics.length} stale or missing report markers.`
          : `${result.summary.reports} generated artifacts match current metric markers.`,
        details: result
      };
    });
  }

  const finalChecks = strict ? escalateWarnings(checks) : checks;
  const counts = countStatuses(finalChecks);
  const nextActions = buildNextActions(checks, { strict });
  const labReadiness = buildLabReadiness(productResult, summary, finalChecks, options);
  return {
    schemaVersion: "0.2.0",
    kind: "agent-ready-lab-check",
    createdAt: new Date().toISOString(),
    root,
    mode,
    strict,
    ok: counts.failed === 0,
    productReady: productResult.ok,
    readiness: labReadiness,
    thresholds,
    summary: {
      ...summary,
      product: labReadiness.product,
      lab: labReadiness.lab,
      ci: labReadiness.ci,
      readiness: labReadiness,
      checks: counts
    },
    checks: finalChecks,
    nextActions
  };
}

function buildLabReadiness(productResult, summary, diagnosticChecks, options = {}) {
  const evidenceSummary = summary.evidenceReadiness ?? {};
  const decisionSummary = summary.decisionQueue ?? {};
  return buildReadinessSnapshot({
    product: {
      contractValid: productResult.readiness.product.contractValid,
      adaptersCurrent: productResult.readiness.product.adaptersCurrent,
      validationPlanValid: productResult.readiness.product.validationPlanValid,
      doctorBlockingFindings: productResult.readiness.product.doctorBlockingFindings
    },
    lab: {
      enabled: productResult.readiness.lab.enabled,
      local: Boolean(evidenceSummary.localEvidenceReady),
      live: Boolean(summary.livePairVerification?.externalEvidenceReady ?? evidenceSummary.externalEvidenceReady),
      officialBenchmark: Boolean(summary.benchmarkOfficial?.officialEvidenceReady ?? evidenceSummary.publicBenchmarkReady),
      externalCalibration: Boolean(evidenceSummary.externalCalibrationReady),
      freshness: options.skipReportFreshness ? false : (summary.reportsFreshness?.diagnostics ?? 1) === 0,
      auditComplete: summary.completionAudit?.overallStatus === "complete"
    },
    ci: {
      localStrict: productResult.readiness.ci.localStrict,
      remoteWorkflow: productResult.readiness.ci.remoteWorkflow,
      remoteReady: false
    },
    decisions: {
      open: Number.isSafeInteger(decisionSummary.needsHumanDecision) ? decisionSummary.needsHumanDecision : 0,
      approvalRequired: Number.isSafeInteger(decisionSummary.approvalRequired) ? decisionSummary.approvalRequired : 0,
      items: summary.decisionItems ?? []
    },
    diagnostics: diagnosticChecks
      .filter((item) => item.status !== "passed")
      .map((item) => ({
        severity: item.status === "failed" ? "error" : "warning",
        code: item.id,
        message: item.message,
        blocking: item.status === "failed",
        source: "lab-check"
      })),
    sources: {
      product: "product-check",
      lab: "full-lab-check",
      remoteCi: "workflow-presence-only"
    }
  });
}

async function checkReportFreshness(root, checkSnapshot, reportCache = new Map()) {
  const diagnostics = [];
  const reports = [];
  await checkGeneratedCommandDocs(root, diagnostics, reports);
  await checkMaterializedEvalReport(root, diagnostics, reports);
  await checkLiveReport(root, diagnostics, reports, reportCache);
  await checkLivePreflightReport(root, diagnostics, reports, reportCache);
  await checkLiveCompareReport(root, diagnostics, reports, reportCache);
  await checkLivePlanReport(root, diagnostics, reports, reportCache);
  await checkLiveHandoffReport(root, diagnostics, reports, reportCache);
  await checkLivePairHandoffReport(root, diagnostics, reports, reportCache);
  await checkLivePairPacketArtifact(root, diagnostics, reports, reportCache);
  await checkLivePairWorksheetReport(root, diagnostics, reports, reportCache);
  await checkLivePairBundleVerificationReport(root, diagnostics, reports, reportCache);
  await checkLiveControllerChecklistReport(root, diagnostics, reports, reportCache);
  await checkLiveIntakeReport(root, diagnostics, reports, reportCache);
  await checkLivePairVerificationReport(root, diagnostics, reports, reportCache);
  await checkTraceReport(root, diagnostics, reports, reportCache);
  await checkTraceCoverageReport(root, diagnostics, reports, reportCache);
  await checkTaskCoverageReport(root, diagnostics, reports, reportCache);
  await checkBenchmarkExportReport(root, diagnostics, reports, reportCache);
  await checkTerminalBenchExportReport(root, diagnostics, reports, reportCache);
  await checkTerminalBenchPreflightReport(root, diagnostics, reports, reportCache);
  await checkBenchmarkLocalRunReport(root, diagnostics, reports, reportCache);
  await checkBenchmarkFitReport(root, diagnostics, reports, reportCache);
  await checkBenchmarkOfficialHandoffReport(root, diagnostics, reports, reportCache);
  await checkBenchmarkResultsReport(root, diagnostics, reports, reportCache);
  await checkBenchmarkOfficialVerificationReport(root, diagnostics, reports, reportCache);
  await checkEvalCalibrationReport(root, diagnostics, reports, reportCache);
  await checkRiskDecisionReport(root, diagnostics, reports, reportCache);
  await checkGateReport(root, diagnostics, reports, checkSnapshot);
  await checkDecisionQueueReport(root, diagnostics, reports, reportCache);
  await checkDecisionPackReport(root, diagnostics, reports, reportCache);
  await checkDecisionWorksheetReport(root, diagnostics, reports, reportCache);
  await checkDecisionWorksheetVerificationReport(root, diagnostics, reports, reportCache);
  await checkDecisionImpactReport(root, diagnostics, reports, reportCache);
  await checkDecisionPlanReport(root, diagnostics, reports, reportCache);
  await checkEvidenceReadinessReport(root, diagnostics, reports, reportCache);
  await checkCompletionAuditReport(root, diagnostics, reports, reportCache);
  await checkClaimBoundaryReport(root, diagnostics, reports, reportCache);
  return {
    summary: {
      reports: reports.length,
      diagnostics: diagnostics.length
    },
    reports,
    diagnostics
  };
}

async function checkGeneratedCommandDocs(root, diagnostics, reports) {
  await checkReportMarkers(root, path.join(root, "AGENTS.md"), [
    "## For Users",
    "## What Agents Can Help With",
    "- This file is both an Agent entrypoint and a user service guide.",
    "- Modify configuration values, package scripts, docs, and source files while keeping references synchronized.",
    "- Diagnose readiness: `agent-ready doctor`",
    "- Build an optimization plan: `agent-ready optimize --plan`",
    "- Runtime tasks: `agent-ready runtime tasks`",
    "- Optional lab dry-run: `agent-ready lab run --dry-run`",
    "- Full lab command index: `agent-ready lab help`"
  ], diagnostics, reports);
  await checkReportMarkers(root, path.join(root, "docs/agent/commands.md"), [
    "- Doctor: `agent-ready doctor`",
    "- Optimization plan: `agent-ready optimize --plan`",
    "- List task contracts: `agent-ready runtime tasks`",
    "- Dry-run: `agent-ready lab run --dry-run`",
    "- Complete command index: `agent-ready lab help`"
  ], diagnostics, reports);
  await checkReportMarkers(root, path.join(root, "docs/agent/validation.md"), [
    "- Read-only diagnosis: `agent-ready doctor`",
    "- Read-only optimization plan: `agent-ready optimize --plan`",
    "- Fast deterministic exercise: `agent-ready lab run --dry-run`",
    "- Complete local laboratory gate: `agent-ready lab check`",
    "- Full command index: `agent-ready lab help`"
  ], diagnostics, reports);
  await checkReportMarkers(root, path.join(root, "docs/agent/eval-strategy.md"), [
    "- Use `lab benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench` to generate a Terminal-Bench/Harbor-style adapter pack",
    "- Use `lab benchmark terminal-bench-preflight` to check Docker, Harbor or `tb`, Agent/model parameters, and export freshness",
    "- Use `lab decision-plan` to turn current decision packets into option-specific prerequisites, evidence, follow-up commands, and forbidden actions without making the decisions.",
    "- Use `lab decision-refresh` to refresh decision discussion materials sequentially after source evidence changes; it preserves a filled decision worksheet unless `--overwrite-worksheet` or `--force` is passed.",
    "agent-ready lab decision-refresh"
  ], diagnostics, reports);
}

async function cached(cache, key, fn) {
  if (!cache) return fn();
  if (cache.has(key)) return cache.get(key);
  const value = await fn();
  cache.set(key, value);
  return value;
}

async function cachedDecisionContext(root, reportCache) {
  return cached(reportCache, "decisionContext", async () => {
    const decisions = await cached(reportCache, "decisionQueue", () => decisionQueue(root));
    const evidence = await cached(reportCache, "evidenceReadiness", () => evidenceReadiness(root));
    const audit = await cached(reportCache, "evalAudit", () => evalAudit(root));
    const claims = await cached(reportCache, "evalClaims", () => evalClaims(root, { decisions, evidence, audit }));
    return { decisions, evidence, audit, claims };
  });
}

async function cachedDecisionPack(root, reportCache) {
  return cached(reportCache, "decisionPack", async () => {
    const context = await cachedDecisionContext(root, reportCache);
    return decisionPack(root, context);
  });
}

function summarizeDecisionItemsForCheck(items = []) {
  return items.map((item) => ({
    id: item.id,
    category: item.category,
    status: item.status,
    requiresHumanDecision: Boolean(item.requiresHumanDecision),
    requiresApproval: Boolean(item.requiresApproval),
    requiresExternalEvidence: Boolean(item.requiresExternalEvidence),
    impactedGates: item.impactedGates ?? []
  }));
}

async function loadProjectForCheck(root) {
  try {
    return await loadProject(root);
  } catch {
    return null;
  }
}

async function inspectCiWorkflowIntegration(root) {
  const packagePath = path.join(root, "package.json");
  const pkg = pathExists(packagePath) ? await readJson(packagePath).catch(() => null) : null;
  const checkCiScript = pkg?.scripts?.["check:ci"] ?? null;
  const workflowDir = path.join(root, ".github/workflows");
  const workflowDirectoryPresent = pathExists(workflowDir);
  const workflowFiles = workflowDirectoryPresent
    ? (await listFiles(workflowDir, { ignore: [], maxFiles: 1000 }))
      .filter((file) => /\.(ya?ml)$/i.test(file))
      .sort()
    : [];
  return {
    checkCiScriptPresent: Boolean(checkCiScript),
    checkCiScript,
    workflowDirectoryPresent,
    workflowFiles: workflowFiles.length,
    workflowFilePaths: workflowFiles.map((file) => `.github/workflows/${file}`),
    approvalRequired: workflowFiles.length === 0,
    sensitivePath: ".github/workflows/**"
  };
}

async function checkMaterializedEvalReport(root, diagnostics, reports) {
  const source = path.join(root, ".agent/evals/runs/latest-materialized/run.json");
  const report = path.join(root, "docs/agent/eval-results.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing latest materialized eval source for report freshness check.", source));
    return;
  }
  const run = await readJson(source);
  await checkReportMarkers(root, report, [
    `- Run ID: ${run.runId}`,
    `- Cases: ${run.aggregate.cases}`,
    `- Baseline success rate: ${run.aggregate.baselineSuccessRate}`,
    `- Treatment success rate: ${run.aggregate.treatmentSuccessRate}`,
    `- Average readiness gain: ${run.aggregate.averageReadinessGain}`,
    ...(Number.isFinite(run.aggregate.averageTreatmentAdapterCoverage)
      ? [
        `- Treatment adapter coverage: ${run.aggregate.averageTreatmentAdapterCoverage}`,
        `- Adapter coverage complete rate: ${run.aggregate.adapterCoverageCompleteRate}`
      ]
      : [])
  ], diagnostics, reports);
}

async function checkLiveReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-eval-report.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for report freshness check.", source));
    return;
  }
  const live = await cached(reportCache, "liveReport", () => evalLiveReport(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${live.runId}`,
    `- Tasks: ${live.summary.tasks}`,
    `- Result files: ${live.summary.resultFiles}`,
    `- Completed tasks: ${live.summary.completedTasks}`,
    `- Agent-run evidence-ready results: ${live.summary.agentRunEvidenceReadyResults}`,
    `- Agent-run evidence gaps: ${live.summary.agentRunEvidenceGaps}`,
    `- Agent-run evidence-ready A/B pairs: ${live.summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${live.summary.agentRunEvidencePairGaps}`,
    `- Complete: ${live.summary.complete}`
  ], diagnostics, reports);
}

async function checkLivePreflightReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-preflight.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live preflight freshness check.", source));
    return;
  }
  const preflight = await cached(reportCache, "livePreflight", () => evalLivePreflight(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${preflight.runId}`,
    `- Pairs: ${preflight.summary.pairs}`,
    `- Ready pairs: ${preflight.summary.readyPairs}`,
    `- Blocked pairs: ${preflight.summary.blockedPairs}`,
    `- Contaminated baselines: ${preflight.summary.contaminatedBaselines.length ? preflight.summary.contaminatedBaselines.join(", ") : "none"}`,
    `- Treatment adapter gaps: ${preflight.summary.treatmentAdapterGaps.length ? preflight.summary.treatmentAdapterGaps.join(", ") : "none"}`,
    `- Record command input gaps: ${preflight.summary.recordCommandInputGaps.length ? preflight.summary.recordCommandInputGaps.join(", ") : "none"}`,
    `- Record command evidence gaps: ${preflight.summary.recordCommandEvidenceGaps.length ? preflight.summary.recordCommandEvidenceGaps.join(", ") : "none"}`,
    `- Ready: ${preflight.summary.ready}`
  ], diagnostics, reports);
}

async function checkLiveCompareReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-pair-comparison.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live pair comparison freshness check.", source));
    return;
  }
  const compare = await cached(reportCache, "liveCompare", () => evalLiveCompare(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${compare.runId}`,
    `- Pairs: ${compare.summary.pairs}`,
    `- Complete pairs: ${compare.summary.completePairs}`,
    `- Baseline success rate: ${compare.summary.baselineSuccessRate}`,
    `- Treatment success rate: ${compare.summary.treatmentSuccessRate}`,
    `- Success rate delta: ${compare.summary.successRateDelta}`,
    `- Average wrong command reduction: ${compare.summary.averageWrongCommandReduction}`,
    `- Agent-run evidence-ready A/B pairs: ${compare.summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${compare.summary.agentRunEvidencePairGaps}`,
    `- Manual-simulation pairs: ${compare.summary.manualSimulationPairs}`
  ], diagnostics, reports);
}

async function checkLivePlanReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-plan.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent plan freshness check.", source));
    return;
  }
  const livePlan = await cached(reportCache, "livePlan", () => evalLivePlan(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${livePlan.summary.runId}`,
    `- Agent-run results: ${livePlan.summary.agentRunResults}`,
    `- Agent-run evidence-ready results: ${livePlan.summary.agentRunEvidenceReadyResults}`,
    `- Agent-run evidence gaps: ${livePlan.summary.agentRunEvidenceGaps}`,
    `- Agent-run evidence-ready A/B pairs: ${livePlan.summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${livePlan.summary.agentRunEvidencePairGaps}`,
    `- Tasks needing agent-run: ${livePlan.summary.tasksNeedingAgentRun}`,
    `- Cases needing agent-run A/B pair: ${livePlan.summary.casesNeedingAgentRunPair}`,
    `- Recommended task: ${livePlan.summary.recommendedTaskId ?? "none"}`,
    "--evidence \"<raw-note-or-log-path>\"",
    `- Complete: ${livePlan.summary.complete}`
  ], diagnostics, reports);
}

async function checkLiveHandoffReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-handoff.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent handoff freshness check.", source));
    return;
  }
  const handoff = await cached(reportCache, "liveHandoff", () => evalLiveHandoff(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${handoff.summary.runId}`,
    `- Task ID: ${handoff.summary.taskId}`,
    `- Workspace: \`${handoff.summary.workspace}\``,
    `- Paired task: ${handoff.summary.pairId ?? "none"}`,
    "--evidence \"<raw-note-or-log-path>\"",
    `- Tasks still needing agent-run: ${handoff.summary.tasksNeedingAgentRun}`
  ], diagnostics, reports);
}

async function checkLivePairHandoffReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-pair-handoff.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent A/B pair handoff freshness check.", source));
    return;
  }
  const handoff = await cached(reportCache, "livePairHandoff", () => evalLivePairHandoff(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${handoff.summary.runId}`,
    `- Case: ${handoff.summary.caseId}`,
    `- Treatment task: ${handoff.summary.treatmentTaskId}`,
    `- Baseline task: ${handoff.summary.baselineTaskId}`,
    `- Tasks needing agent-run in pair: ${handoff.summary.tasksNeedingAgentRunInPair}`,
    `- Execution sequence: ${handoff.summary.executionSequence.join(", ")}`,
    `- Agent-run evidence-ready A/B pairs: ${handoff.summary.agentRunEvidenceReadyPairs}`,
    `- Agent-run A/B pair gaps: ${handoff.summary.agentRunEvidencePairGaps}`,
    "--evidence \"<raw-note-or-log-path>\""
  ], diagnostics, reports);
}

async function checkLivePairPacketArtifact(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-pair-packet.json");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent A/B pair packet freshness check.", source));
    return;
  }
  const packet = await cached(reportCache, "livePacket", () => evalLivePacket(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `"kind": "agent-ready-live-agent-pair-packet"`,
    `"runId": "${packet.summary.runId}"`,
    `"caseId": "${packet.summary.caseId}"`,
    `"treatmentTaskId": "${packet.summary.treatmentTaskId}"`,
    `"baselineTaskId": "${packet.summary.baselineTaskId}"`,
    `"tasksNeedingAgentRunInPair": ${packet.summary.tasksNeedingAgentRunInPair}`,
    `"preflightReady": ${packet.summary.preflightReady}`,
    "same-session subagents unless the user explicitly authorizes",
    `"externalAgentGain": "${packet.claimBoundaries.externalAgentGain}"`
  ], diagnostics, reports);
}

async function checkLivePairWorksheetReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-pair-worksheet.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent A/B pair worksheet freshness check.", source));
    return;
  }
  const worksheet = await cached(reportCache, "liveWorksheet", () => evalLiveWorksheet(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    "# Live Agent A/B Pair Worksheet",
    `- Run ID: ${worksheet.summary.runId}`,
    `- Case: ${worksheet.summary.caseId}`,
    `- Treatment task: ${worksheet.summary.treatmentTaskId}`,
    `- Baseline task: ${worksheet.summary.baselineTaskId}`,
    `- Notes file: \`${worksheet.sides.treatment.notesFile}\``,
    `- Notes file: \`${worksheet.sides.baseline.notesFile}\``,
    "--provenance agent-run",
    "same-session subagents unless the user explicitly authorizes",
    "npm.cmd run eval:live:pair-ready"
  ], diagnostics, reports);
}

async function checkLivePairBundleVerificationReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-pair-bundle-verification.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent A/B pair bundle verification freshness check.", source));
    return;
  }
  const verification = await cached(reportCache, "liveBundleVerify", () => evalLiveBundleVerify(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    "# Live Agent A/B Pair Bundle Verification",
    `- Run ID: ${verification.summary.runId}`,
    `- Case: ${verification.summary.caseId}`,
    `- Treatment task: ${verification.summary.treatmentTaskId}`,
    `- Baseline task: ${verification.summary.baselineTaskId}`,
    `- Expected files: ${verification.summary.expectedFiles}`,
    `- Present files: ${verification.summary.presentFiles}`,
    `- Missing files: ${verification.summary.missingFiles}`,
    `- Stale files: ${verification.summary.staleFiles}`,
    `- Worker briefs expected: ${verification.summary.workerBriefsExpected}`,
    `- Worker briefs ready: ${verification.summary.workerBriefsReady}`,
    `- Worker brief missing contract markers: ${verification.summary.workerBriefContractMissing}`,
    `- Ready: ${verification.summary.ready}`,
    `- Diagnostics: ${verification.summary.diagnostics}`
  ], diagnostics, reports);
}

async function checkLiveControllerChecklistReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-controller-checklist.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent controller checklist freshness check.", source));
    return;
  }
  const checklist = await cached(reportCache, "liveControllerChecklist", () => evalLiveControllerChecklist(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    "# Live Agent Controller Checklist",
    `- Run ID: ${checklist.summary.runId}`,
    `- Case: ${checklist.summary.caseId}`,
    `- Treatment task: ${checklist.summary.treatmentTaskId}`,
    `- Baseline task: ${checklist.summary.baselineTaskId}`,
    `- Bundle ready: ${checklist.summary.bundleReady}`,
    `- Worker briefs ready: ${checklist.summary.workerBriefsReady}/${checklist.summary.workerBriefsExpected}`,
    `- Worker brief missing contract markers: ${checklist.summary.workerBriefContractMissing}`,
    `- Intake ready: ${checklist.summary.intakeReady}`,
    `- Evidence files present: ${checklist.summary.evidenceFilesPresent}/${checklist.summary.expectedEvidenceFiles}`,
    `- Recordable sides: ${checklist.summary.recordableSides}/${checklist.summary.expectedEvidenceFiles}`,
    `- Evidence-ready recorded sides: ${checklist.summary.recordedEvidenceReadySides}/${checklist.summary.expectedEvidenceFiles}`,
    `- Agent-run recorded sides: ${checklist.summary.agentRunRecordedSides}/${checklist.summary.expectedEvidenceFiles}`,
    `- Evidence-ready agent-run sides: ${checklist.summary.evidenceReadyAgentRunSides}/${checklist.summary.expectedEvidenceFiles}`,
    `- Pair evidence-ready: ${checklist.summary.pairEvidenceReady}`,
    `- External evidence ready: ${checklist.summary.externalEvidenceReady}`,
    `- Ready for side execution: ${checklist.summary.readyForSideExecution}`,
    `- Current stage: ${checklist.summary.currentStage}`,
    `- Next blocked stage: ${checklist.summary.nextBlockedStage}`,
    "same-session subagents unless the user explicitly authorizes",
    "node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md"
  ], diagnostics, reports);
}

async function checkLiveIntakeReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-intake.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent evidence intake freshness check.", source));
    return;
  }
  const intake = await cached(reportCache, "liveIntake", () => evalLiveIntake(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    "# Live Agent Evidence Intake",
    `- Run ID: ${intake.summary.runId}`,
    `- Case: ${intake.summary.caseId}`,
    `- Treatment task: ${intake.summary.treatmentTaskId}`,
    `- Baseline task: ${intake.summary.baselineTaskId}`,
    `- Expected evidence files: ${intake.summary.expectedEvidenceFiles}`,
    `- Evidence files present: ${intake.summary.evidenceFilesPresent}`,
    `- Recordable sides: ${intake.summary.recordableSides}`,
    `- Evidence-ready recorded sides: ${intake.summary.recordedEvidenceReadySides}`,
    `- Ready: ${intake.summary.ready}`,
    `- Diagnostics: ${intake.summary.diagnostics}`
  ], diagnostics, reports);
}

async function checkLivePairVerificationReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/live/manual-smoke/manifest.json");
  const report = path.join(root, "docs/agent/live-agent-pair-verification.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing live/manual eval source for live Agent A/B pair verification freshness check.", source));
    return;
  }
  const verification = await cached(reportCache, "livePairVerify", () => evalLivePairVerify(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${verification.summary.runId}`,
    `- Case: ${verification.summary.caseId}`,
    `- Treatment task: ${verification.summary.treatmentTaskId}`,
    `- Baseline task: ${verification.summary.baselineTaskId}`,
    `- Pair recorded: ${verification.summary.pairRecorded}`,
    `- Agent-run recorded sides: ${verification.summary.agentRunRecordedSides}/2`,
    `- Evidence-ready agent-run sides: ${verification.summary.evidenceReadyAgentRunSides}/2`,
    `- Pair evidence-ready: ${verification.summary.pairEvidenceReady}`,
    `- External evidence ready: ${verification.summary.externalEvidenceReady}`,
    ...verification.findings.map((item) => `- [${item.severity}] ${item.code}: ${item.message}`)
  ], diagnostics, reports);
}

async function checkTraceReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/traces");
  const report = path.join(root, "docs/agent/trace-calibration.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing trace source for report freshness check.", source));
    return;
  }
  const traces = await cached(reportCache, "traceReport", () => traceReport(root));
  await checkReportMarkers(root, report, [
    `- Valid traces: ${traces.aggregate.traces}`,
    `- Agent-run traces: ${traces.aggregate.provenance["agent-run"]}`,
    `- Manual-simulation traces: ${traces.aggregate.provenance["manual-simulation"]}`,
    `- Deterministic-simulation traces: ${traces.aggregate.provenance["deterministic-simulation"]}`,
    `- Read-only-agent-review traces: ${traces.aggregate.provenance["read-only-agent-review"]}`,
    `| Success rate | ${traces.aggregate.byMode.baseline.successRate} | ${traces.aggregate.byMode.treatment.successRate} | ${traces.aggregate.delta.successRate} |`,
    `| Average wrong commands | ${traces.aggregate.byMode.baseline.averageWrongCommands} | ${traces.aggregate.byMode.treatment.averageWrongCommands} | ${traces.aggregate.delta.averageWrongCommands} |`
  ], diagnostics, reports);
}

async function checkTraceCoverageReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/trace-coverage.md");
  const coverage = await cached(reportCache, "traceCoverage", () => traceCoverage(root));
  await checkReportMarkers(root, report, [
    `- Traces: ${coverage.summary.traces}`,
    `- Manifest cases: ${coverage.summary.manifestCases}`,
    `- Cases with any trace: ${coverage.summary.casesWithAnyTrace}`,
    `- Cases with both modes: ${coverage.summary.casesWithBothModes}`
  ], diagnostics, reports);
}

async function checkTaskCoverageReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/task-coverage.md");
  const coverage = await cached(reportCache, "taskCoverage", () => taskCoverage(root));
  await checkReportMarkers(root, report, [
    `- Expected tasks: ${coverage.summary.expectedTasks}`,
    `- Manifest tasks covered: ${coverage.summary.manifestTasksCovered}`,
    `- Trace tasks with both modes: ${coverage.summary.traceTasksWithBothModes}`,
    `- Live tasks with any result: ${coverage.summary.liveTasksWithAnyResult}`,
    `- Live tasks with both modes: ${coverage.summary.liveTasksWithBothModes}`,
    `- Trace diagnostics: ${coverage.summary.traceDiagnostics} (${coverage.summary.traceDiagnosticErrors} errors, ${coverage.summary.traceDiagnosticWarnings} warnings)`,
    `- Live diagnostics: ${coverage.summary.liveDiagnostics} (${coverage.summary.liveDiagnosticErrors} errors, ${coverage.summary.liveDiagnosticWarnings} warnings)`
  ], diagnostics, reports);
}

async function checkBenchmarkExportReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/external/terminal-style/manifest.json");
  const report = path.join(root, "docs/agent/benchmark-export.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing terminal-style benchmark export source for report freshness check.", source));
    return;
  }
  const benchmark = await cached(reportCache, "benchmarkReport", () => evalBenchmarkReport(root, { input: path.dirname(source), requireAllCases: true }));
  await checkReportMarkers(root, report, [
    `- Run ID: ${benchmark.runId}`,
    `- Cases: ${benchmark.summary.cases}`,
    `- Tasks: ${benchmark.summary.tasks}`,
    `- Validation script checks: ${benchmark.summary.validationScriptChecks}/${benchmark.summary.validationScriptChecksExpected}`,
    `- Adapter checksum checks: ${benchmark.summary.adapterChecksumChecks}/${benchmark.summary.adapterChecksumChecksExpected}`,
    `- Generated path hint checks: ${benchmark.summary.generatedPathHintChecks}/${benchmark.summary.generatedPathHintChecksExpected}`,
    `- Treatment adapter-complete tasks: ${benchmark.summary.treatmentAdapterComplete}`,
    `- Source manifest fresh: ${benchmark.summary.sourceManifestFresh}`,
    `- Complete: ${benchmark.summary.complete}`
  ], diagnostics, reports);
}

async function checkTerminalBenchExportReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/external/terminal-bench/manifest.json");
  const report = path.join(root, "docs/agent/terminal-bench-export.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing Terminal-Bench export source for report freshness check.", source));
    return;
  }
  const benchmark = await cached(reportCache, "terminalBenchReport", () => evalBenchmarkReport(root, { input: path.dirname(source), requireAllCases: true }));
  await checkReportMarkers(root, report, [
    "# Benchmark Export Report",
    `- Format: ${benchmark.summary.format}`,
    `- Cases: ${benchmark.summary.cases}`,
    `- Tasks: ${benchmark.summary.tasks}`,
    `- Terminal-Bench task.yaml files: ${benchmark.summary.terminalBenchTaskYamlFiles}`,
    `- Terminal-Bench Dockerfiles: ${benchmark.summary.terminalBenchDockerfiles}`,
    `- Terminal-Bench docker-compose files: ${benchmark.summary.terminalBenchComposeFiles}`,
    `- Terminal-Bench solution files: ${benchmark.summary.terminalBenchSolutionFiles}`,
    `- Terminal-Bench pytest files: ${benchmark.summary.terminalBenchTestsFiles}`,
    `- Source manifest fresh: ${benchmark.summary.sourceManifestFresh}`,
    `- Complete: ${benchmark.summary.complete}`
  ], diagnostics, reports);
}

async function checkTerminalBenchPreflightReport(root, diagnostics, reports, reportCache) {
  const source = path.join(root, ".agent/evals/external/terminal-bench/manifest.json");
  const report = path.join(root, "docs/agent/terminal-bench-preflight.md");
  if (!pathExists(source)) {
    diagnostics.push(warn("report.source.missing", "Missing Terminal-Bench export source for preflight freshness check.", source));
    return;
  }
  const preflight = await cached(reportCache, "terminalBenchPreflight", () => evalBenchmarkTerminalBenchPreflight(root, { input: path.dirname(source) }));
  await checkReportMarkers(root, report, [
    "# Terminal-Bench / Harbor Preflight",
    `- Format: ${preflight.summary.format ?? "unknown"}`,
    `- Tasks: ${preflight.summary.tasks}`,
    `- Source manifest fresh: ${preflight.summary.sourceManifestFresh}`,
    `- Export ready: ${preflight.summary.exportReady}`,
    `- Docker ready: ${preflight.summary.dockerReady}`,
    `- Harbor ready: ${preflight.summary.harborReady}`,
    `- Terminal-Bench CLI ready: ${preflight.summary.terminalBenchCliReady}`,
    `- Runnable: ${preflight.summary.runnable}`,
    `- Official-comparable record ready: ${preflight.summary.officialComparableRecordReady}`,
    "node bin/agent-ready.js eval benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench --agent <agent> --model <model>",
    "This preflight can show that the Terminal-Bench adapter pack and local prerequisites are ready."
  ], diagnostics, reports);
}

async function checkBenchmarkLocalRunReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/benchmark-local-run.md");
  const localRun = await cached(reportCache, "benchmarkLocalRunReport", () => evalBenchmarkLocalRunReport(root));
  await checkReportMarkers(root, report, [
    `- Expected tasks: ${localRun.summary.expectedTasks}`,
    `- Run tasks: ${localRun.summary.tasks}`,
    `- Passed tasks: ${localRun.summary.passed}`,
    `- Failed tasks: ${localRun.summary.failed}`,
    `- Success: ${localRun.summary.success}`,
    `- Task set matches export: ${localRun.summary.taskSetMatches}`,
    `- Recorded in result registry: ${localRun.summary.recorded}`,
    `- Record present: ${localRun.summary.recordPresent}`,
    `- Record official: ${localRun.summary.recordOfficial}`,
    `- Record official-comparable: ${localRun.summary.recordOfficialComparable}`,
    `- Complete: ${localRun.summary.complete}`
  ], diagnostics, reports);
}

async function checkBenchmarkFitReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/benchmark-fit.md");
  const fit = await cached(reportCache, "benchmarkFit", () => evalBenchmarkFit(root, { requireAllCases: true }));
  await checkReportMarkers(root, report, [
    `- Candidate runners: ${fit.summary.candidates}`,
    `- Local export ready: ${fit.summary.localExportReady}`,
    `- Local terminal-style tasks: ${fit.summary.localTaskPackTasks}`,
    `- Official-comparable results: ${fit.summary.officialComparableResults}`,
    `- Public benchmark ready: ${fit.summary.publicBenchmarkReady}`,
    `- Decision required: ${fit.summary.decisionRequired}`,
    `- Default for continued local work: ${fit.summary.defaultForContinuedLocalWork}`,
    `- First official candidate for discussion: ${fit.summary.firstOfficialCandidateForDiscussion}`
  ], diagnostics, reports);
}

async function checkBenchmarkOfficialHandoffReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/benchmark-official-handoff.md");
  const handoff = await cached(reportCache, "benchmarkOfficialHandoff", () => evalBenchmarkOfficialHandoff(root, { requireAllCases: true }));
  await checkReportMarkers(root, report, [
    "# Benchmark Official Handoff",
    `- Selected runner: ${handoff.summary.selectedRunner ?? "none"}`,
    `- First official candidate for discussion: ${handoff.summary.firstOfficialCandidateForDiscussion ?? "none"}`,
    `- Local export ready: ${handoff.summary.localExportReady}`,
    `- Local terminal-style tasks: ${handoff.summary.localTaskPackTasks}`,
    `- Official-comparable results: ${handoff.summary.officialComparableResults}`,
    `- Local-custom records: ${handoff.summary.localCustomRecords}`,
    `- Official evidence ready: ${handoff.summary.officialEvidenceReady}`,
    `- Decision required: ${handoff.summary.decisionRequired}`,
    `- Runner choice required: ${handoff.summary.runnerChoiceRequired}`,
    `- Ready for runner selection: ${handoff.summary.readyForRunnerSelection}`,
    `- Official record runner selected: ${handoff.summary.officialRecordPreconditions.runnerSelected}`,
    `- Official record run evidence present: ${handoff.summary.officialRecordPreconditions.officialRunEvidencePresent}`,
    `- Official record artifact or URL required: ${handoff.summary.officialRecordPreconditions.artifactOrUrlRequired}`,
    `- Official record exact harness command required: ${handoff.summary.officialRecordPreconditions.exactHarnessCommandRequired}`,
    "| Check | Ready | Evidence |",
    `| Runner selected | ${handoff.summary.officialRecordPreconditions.runnerSelected} | selected runner: ${handoff.summary.selectedRunner ?? "none"} |`,
    `| Official run evidence present | ${handoff.summary.officialRecordPreconditions.officialRunEvidencePresent} | official-comparable results: ${handoff.summary.officialComparableResults} |`,
    `- Does run external benchmark: ${handoff.summary.doesRunExternalBenchmark}`,
    `- Chooses public runner: ${handoff.summary.choosesPublicRunner}`,
    "node bin/agent-ready.js eval benchmark results record",
    "--url <official-result-url>",
    "--artifact <local-official-run-artifact>",
    "Use `--url` for a remote official result page or artifact URL.",
    "node bin/agent-ready.js eval benchmark official-verify --require-ready",
    "This handoff does not run an external benchmark and does not choose a public benchmark target."
  ], diagnostics, reports);
}

async function checkBenchmarkResultsReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/benchmark-results.md");
  const benchmark = await cached(reportCache, "benchmarkResultsReport", () => evalBenchmarkResultsReport(root));
  await checkReportMarkers(root, report, [
    `- Results: ${benchmark.summary.records}`,
    `- Official results: ${benchmark.summary.officialResults}`,
    `- Invalid records: ${benchmark.summary.invalidRecords}`,
    `- Complete: ${benchmark.summary.complete}`,
    "Official-comparable results require an explicit official runner flag, source kind external-run, exact harness command, non-reserved URL evidence when URLs are used, non-empty non-placeholder supporting artifacts, and consistent task/pass/fail counts."
  ], diagnostics, reports);
}

async function checkBenchmarkOfficialVerificationReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/benchmark-official-verification.md");
  const verification = await cached(reportCache, "benchmarkOfficialVerify", () => evalBenchmarkOfficialVerify(root));
  await checkReportMarkers(root, report, [
    `- Official evidence ready: ${verification.summary.officialEvidenceReady}`,
    `- Public benchmark ready: ${verification.summary.publicBenchmarkReady}`,
    `- Benchmark result records: ${verification.summary.benchmarkResultRecords}`,
    `- Official-comparable results: ${verification.summary.officialComparableResults}`,
    `- Local benchmark results: ${verification.summary.localResults}`,
    `- Local-custom records: ${verification.summary.localCustomRecords}`,
    `- First official candidate for discussion: ${verification.summary.firstOfficialCandidateForDiscussion ?? "none"}`,
    ...verification.findings.map((item) => `- [${item.severity}] ${item.code}: ${item.message}`)
  ], diagnostics, reports);
}

async function checkEvalCalibrationReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/eval-calibration.md");
  const calibration = await cached(reportCache, "evalCalibrate", () => evalCalibrate(root));
  await checkReportMarkers(root, report, [
    `- Deterministic cases: ${calibration.deterministic.cases}`,
    `- Trace samples: ${calibration.trace.traces}`,
    `| Baseline success rate | ${calibration.deterministic.baseline.successRate} | ${calibration.trace.baseline.successRate} | ${calibration.gaps.baselineSuccessRate.value} |`,
    `| Success gain | ${calibration.deterministic.delta.successRate} | ${calibration.trace.delta.successRate} | ${calibration.gaps.successGain.value} |`
  ], diagnostics, reports);
}

async function checkRiskDecisionReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/risk-decision.md");
  const risks = await cached(reportCache, "evalRisks", () => evalRisks(root));
  await checkReportMarkers(root, report, [
    `- Run ID: ${risks.runId}`,
    `- Residual treatment risks: ${risks.summary.residualTreatmentRisks}`,
    `- Cases with residual risks: ${risks.summary.casesWithResidualRisks}`,
    `- Decision required: ${risks.summary.decisionRequired}`,
    `- Acceptance preview covers all risks: ${risks.acceptancePreview.wouldCoverAllRisks}`
  ], diagnostics, reports);
}

async function checkGateReport(root, diagnostics, reports, checkSnapshot) {
  const report = path.join(root, "docs/agent/gate-report.md");
  const gates = buildGateReportFromCheck(checkSnapshot, root);
  const gateById = (id) => gates.gates.find((item) => item.id === id);
  const relatedFor = (id) => formatRelatedDecisions(gateById(id)?.relatedDecisions);
  const gateEvidenceFor = (id, prefix) => gateById(id)?.evidence?.find((item) => item.startsWith(prefix)) ?? `${prefix}: missing`;
  await checkReportMarkers(root, report, [
    `- Readiness level: ${gates.readinessLevel}`,
    `- Gates: ${gates.summary.gates}`,
    `- Passed: ${gates.summary.passed}`,
    `- Blocked: ${gates.summary.blocked}`,
    `- Ready: ${gates.summary.ready}`,
    `- Product ready: ${gates.summary.productReady}`,
    `- Laboratory ready: ${gates.summary.labReady}`,
    `- Remote CI ready: ${gates.summary.remoteCiReady}`,
    `- Local ready: ${gates.summary.localReady}`,
    `- External ready: ${gates.summary.externalReady}`,
    `- Complete ready: ${gates.summary.completeReady}`,
    `- Blocked gate IDs: ${gates.summary.blockedIds.length ? gates.summary.blockedIds.join(", ") : "none"}`,
    "| Gate ID | Gate | Status | Related decisions | Command | Gap |",
    `| product-ready | Local product ready | ${gateById("product-ready")?.status ?? "unknown"} | ${relatedFor("product-ready")} |`,
    `| decisions-resolved | Human decisions resolved | ${gateById("decisions-resolved")?.status ?? "unknown"} | ${relatedFor("decisions-resolved")} |`,
    `| external-calibration-ready | External calibration ready | ${gateById("external-calibration-ready")?.status ?? "unknown"} | ${relatedFor("external-calibration-ready")} |`,
    `| live-agent-pair-ready | Live Agent A/B pair ready | ${gateById("live-agent-pair-ready")?.status ?? "unknown"} | ${relatedFor("live-agent-pair-ready")} |`,
    `| remote-ci-ready | Remote CI coverage ready | ${gateById("remote-ci-ready")?.status ?? "unknown"} | ${relatedFor("remote-ci-ready")} |`,
    `- ${gateEvidenceFor("product-ready", "product ready")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "selected runner")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "first official candidate for discussion")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "local export ready")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "local source manifest fresh")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "official result records")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "official non-comparable records")}`,
    `- ${gateEvidenceFor("official-benchmark-ready", "local-custom records")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "public benchmark ready")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "external calibration ready")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "live pair external evidence ready")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "official benchmark evidence ready")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "selected pair agent-run recorded sides")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "selected pair evidence-ready agent-run sides")}`,
    `- ${gateEvidenceFor("external-calibration-ready", "raw-note diagnostics")}`,
    `- ${gateEvidenceFor("live-agent-pair-ready", "agent-run recorded sides")}`,
    `- ${gateEvidenceFor("live-agent-pair-ready", "evidence-ready agent-run sides")}`,
    `- ${gateEvidenceFor("live-agent-pair-ready", "raw-note files present")}`,
    `- ${gateEvidenceFor("live-agent-pair-ready", "raw-note recordable sides")}`,
    `- ${gateEvidenceFor("live-agent-pair-ready", "raw-note ready for record-notes")}`,
    `- ${gateEvidenceFor("live-agent-pair-ready", "raw-note diagnostics")}`
  ], diagnostics, reports);
}

function formatRelatedDecisions(decisions = []) {
  return decisions.length ? decisions.join(", ") : "none";
}

async function checkDecisionQueueReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/decision-queue.md");
  const decisions = await cached(reportCache, "decisionQueue", () => decisionQueue(root));
  await checkReportMarkers(root, report, [
    `- Items: ${decisions.summary.items}`,
    `- Needs human decision: ${decisions.summary.needsHumanDecision}`,
    `- Approval required: ${decisions.summary.approvalRequired}`,
    `- External evidence needed: ${decisions.summary.externalEvidenceNeeded}`,
    `- Impacted gate IDs: ${decisions.summary.impactedGates.join(", ") || "none"}`,
    `- Live external results: ${decisions.summary.liveExternalResults}`,
    `- Benchmark tasks: ${decisions.summary.benchmarkTasks}`,
    `- Live external A/B pairs: ${decisions.summary.liveExternalPairs}`,
    `- Live selected pair agent-run recorded sides: ${decisions.summary.liveSelectedPairAgentRunRecordedSides}/2`,
    `- Live selected pair evidence-ready agent-run sides: ${decisions.summary.liveSelectedPairEvidenceReadyAgentRunSides}/2`,
    `- Live raw-note expected files: ${decisions.summary.liveRawNoteExpectedFiles}`,
    `- Live raw-note files present: ${decisions.summary.liveRawNoteFilesPresent}`,
    `- Live raw-note recordable sides: ${decisions.summary.liveRawNoteRecordableSides}`,
    `- Live raw-note ready for record-notes: ${decisions.summary.liveRawNoteReady}`,
    `- Live raw-note diagnostics: ${decisions.summary.liveRawNoteDiagnostics}`,
    `- Live raw-note warnings: ${decisions.summary.liveRawNoteWarnings}`,
    `- Live raw-note errors: ${decisions.summary.liveRawNoteErrors}`,
    `- Benchmark result records: ${decisions.summary.benchmarkResultRecords}`,
    `- Local benchmark results: ${decisions.summary.benchmarkLocalResults}`,
    `- Benchmark source manifest fresh: ${decisions.summary.benchmarkSourceManifestFresh}`,
    `- Benchmark diagnostics: ${decisions.summary.benchmarkDiagnostics}`,
    `- Official benchmark selected runner: ${decisions.summary.officialBenchmarkSelectedRunner ?? "none"}`,
    `- Official benchmark first candidate for discussion: ${decisions.summary.officialBenchmarkFirstCandidateForDiscussion ?? "none"}`,
    `- Official benchmark result records: ${decisions.summary.officialBenchmarkRecords}`,
    `- Official benchmark results: ${decisions.summary.officialBenchmarkResults}`,
    `- Official benchmark comparable results: ${decisions.summary.officialBenchmarkComparableResults}`,
    `- Official benchmark non-comparable records: ${decisions.summary.officialBenchmarkNonComparableRecords}`,
    `- Benchmark local-custom records: ${decisions.summary.benchmarkLocalCustomRecords}`,
    `- Check:ci script present: ${decisions.summary.checkCiScriptPresent}`,
    `- CI residual treatment risks: ${decisions.summary.ciResidualTreatmentRisks}`,
    `- CI risk decision required: ${decisions.summary.ciRiskDecisionRequired}`,
    `- CI workflow approval required: ${decisions.summary.ciWorkflowApprovalRequired}`
  ], diagnostics, reports);
}

async function checkDecisionPackReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/decision-pack.md");
  const pack = await cachedDecisionPack(root, reportCache);
  const liveDecision = pack.packets.find((item) => item.id === "live-agent-evidence");
  const benchmarkDecision = pack.packets.find((item) => item.id === "external-benchmark-runner");
  const ciDecision = pack.packets.find((item) => item.id === "ci-workflow-integration");
  const rawNoteDiagnostics = liveDecision?.currentEvidence?.find((item) => item.startsWith("raw-note diagnostics:")) ?? "raw-note diagnostics:";
  const officialComparable = benchmarkDecision?.currentEvidence?.find((item) => item.startsWith("official benchmark comparable results:")) ?? "official benchmark comparable results:";
  const benchmarkLocalCustom = benchmarkDecision?.currentEvidence?.find((item) => item.startsWith("local-custom records:")) ?? "local-custom records:";
  const ciResidualRisks = ciDecision?.currentEvidence?.find((item) => item.startsWith("residual treatment risks:")) ?? "residual treatment risks:";
  const ciRiskDecisionRequired = ciDecision?.currentEvidence?.find((item) => item.startsWith("ci risk decision required:")) ?? "ci risk decision required:";
  const markers = [
    `- Packets: ${pack.summary.packets}`,
    `- Needs decision: ${pack.summary.needsDecision}`,
    `- Approval required: ${pack.summary.approvalRequired}`,
    `- External evidence needed: ${pack.summary.externalEvidenceNeeded}`,
    `- Safe defaults: ${pack.summary.safeDefaults}`,
    `- Blocked claims: ${pack.summary.blockedClaims}`,
    `- Audit overall status: ${pack.summary.auditOverallStatus}`,
    `- Evidence level: ${pack.summary.evidenceLevel}`,
    `- Claim overall status: ${pack.summary.claimOverallStatus}`,
    "## Discussion Queue",
    "| Decision | Question to discuss | Recommended default | Unlocks | Do not do yet |"
  ];
  for (const packet of pack.packets.slice(0, 4)) {
    markers.push(`### ${packet.id}`);
    markers.push(`- Status: ${packet.status}`);
    if (packet.forbiddenActions?.[0]) markers.push(packet.forbiddenActions[0]);
  }
  if (liveDecision) {
    markers.push(
      "Should we run one real baseline/treatment Agent A/B pair now",
      "selected pair agent-run recorded sides:",
      "selected pair evidence-ready agent-run sides:",
      rawNoteDiagnostics
    );
  }
  if (benchmarkDecision) {
    markers.push(officialComparable, benchmarkLocalCustom);
  }
  if (ciDecision) {
    markers.push(ciResidualRisks, ciRiskDecisionRequired);
  }
  await checkReportMarkers(root, report, markers, diagnostics, reports);
}

async function checkDecisionWorksheetReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/decision-worksheet.md");
  const worksheet = await cached(reportCache, "decisionWorksheet", async () => decisionWorksheet(root, { pack: await cachedDecisionPack(root, reportCache) }));
  const liveDecision = worksheet.decisions.find((item) => item.id === "live-agent-evidence");
  const benchmarkDecision = worksheet.decisions.find((item) => item.id === "external-benchmark-runner");
  const ciDecision = worksheet.decisions.find((item) => item.id === "ci-workflow-integration");
  const rawNoteDiagnostics = liveDecision?.currentEvidence?.find((item) => item.startsWith("raw-note diagnostics:")) ?? "raw-note diagnostics:";
  const officialComparable = benchmarkDecision?.currentEvidence?.find((item) => item.startsWith("official benchmark comparable results:")) ?? "official benchmark comparable results:";
  const benchmarkLocalCustom = benchmarkDecision?.currentEvidence?.find((item) => item.startsWith("local-custom records:")) ?? "local-custom records:";
  const ciResidualRisks = ciDecision?.currentEvidence?.find((item) => item.startsWith("residual treatment risks:")) ?? "residual treatment risks:";
  const ciRiskDecisionRequired = ciDecision?.currentEvidence?.find((item) => item.startsWith("ci risk decision required:")) ?? "ci risk decision required:";
  const markers = [
    "# Agent-Ready Decision Worksheet",
    `- Decisions: ${worksheet.summary.packets}`,
    `- Needs decision: ${worksheet.summary.needsDecision}`,
    `- Approval required: ${worksheet.summary.approvalRequired}`,
    `- External evidence needed: ${worksheet.summary.externalEvidenceNeeded}`,
    `- Evidence level: ${worksheet.summary.evidenceLevel}`,
    `- Audit overall status: ${worksheet.summary.auditOverallStatus}`,
    `- Claim overall status: ${worksheet.summary.claimOverallStatus}`,
    "This worksheet does not apply accepted-risk policy",
    "A filled response is not applied until the corresponding project file, evidence record, or approved workflow change is made and verified.",
    "Question to discuss:",
    "chosen_option:",
    "node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md",
    "node bin/agent-ready.js eval decision-refresh"
  ];
  if (liveDecision) {
    markers.push(
      "Should we run one real baseline/treatment Agent A/B pair now",
      rawNoteDiagnostics
    );
  }
  if (benchmarkDecision) {
    markers.push(
      "Which runner direction should be treated as the first official-comparable benchmark path",
      officialComparable,
      benchmarkLocalCustom
    );
  }
  if (ciDecision) {
    markers.push(ciResidualRisks, ciRiskDecisionRequired);
  }
  for (const decision of worksheet.decisions.slice(0, 4)) {
    markers.push(`### ${decision.id}`);
  }
  await checkReportMarkers(root, report, markers, diagnostics, reports);
}

async function checkDecisionWorksheetVerificationReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/decision-worksheet-verification.md");
  const verification = await cached(reportCache, "decisionWorksheetVerify", async () => decisionWorksheetVerify(root, { pack: await cachedDecisionPack(root, reportCache) }));
  await checkReportMarkers(root, report, [
    "# Agent-Ready Decision Worksheet Verification",
    `- Decisions: ${verification.summary.decisions}`,
    `- Responses: ${verification.summary.responses}`,
    `- Complete responses: ${verification.summary.complete}`,
    `- Missing responses: ${verification.summary.missing}`,
    `- Invalid responses: ${verification.summary.invalid}`,
    `- Approval gaps: ${verification.summary.approvalGaps}`,
    `- External evidence gaps: ${verification.summary.externalEvidenceGaps}`,
    `- Follow-up command gaps: ${verification.summary.followUpCommandGaps}`,
    `- Unexpected responses: ${verification.summary.unexpectedResponses}`,
    `- Duplicate responses: ${verification.summary.duplicateResponses}`,
    `- Ready: ${verification.summary.ready}`,
    `- Diagnostics: ${verification.summary.diagnostics}`,
    "| Decision | Status | Chosen option | Approval required | External evidence required | Approval gap | External evidence gap | Follow-up command gap | Missing fields | Invalid fields | Missing follow-up commands |",
    "## Unexpected Responses",
    "## Duplicate Responses"
  ], diagnostics, reports);
}

async function checkDecisionImpactReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/decision-impact.md");
  const impact = await cached(reportCache, "decisionImpact", async () => decisionImpact(root, { pack: await cachedDecisionPack(root, reportCache) }));
  const markers = [
    "# Agent-Ready Decision Impact",
    `- Decisions: ${impact.summary.decisions}`,
    `- Options: ${impact.summary.options}`,
    `- Impacted gates: ${impact.summary.impactedGates.join(", ") || "none"}`,
    `- Approval required decisions: ${impact.summary.approvalRequired}`,
    `- External evidence decisions: ${impact.summary.externalEvidenceNeeded}`,
    `- Evidence level: ${impact.summary.evidenceLevel}`,
    `- Audit overall status: ${impact.summary.auditOverallStatus}`,
    `- Claim overall status: ${impact.summary.claimOverallStatus}`,
    "This report does not apply policy",
    "Impact means expected direction of travel",
    "node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md",
    "node bin/agent-ready.js eval decision-refresh"
  ];
  for (const item of impact.impacts.slice(0, 4)) {
    markers.push(`### ${item.id}`);
  }
  await checkReportMarkers(root, report, markers, diagnostics, reports);
}

async function checkDecisionPlanReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/decision-plan.md");
  const plan = await cached(reportCache, "decisionPlan", async () => decisionPlan(root, { pack: await cachedDecisionPack(root, reportCache) }));
  const livePlan = plan.plans.find((item) => item.id === "live-agent-evidence");
  const benchmarkPlan = plan.plans.find((item) => item.id === "external-benchmark-runner");
  const ciPlan = plan.plans.find((item) => item.id === "ci-workflow-integration");
  const rawNoteDiagnostics = livePlan?.currentEvidence?.find((item) => item.startsWith("raw-note diagnostics:")) ?? "raw-note diagnostics:";
  const officialComparable = benchmarkPlan?.currentEvidence?.find((item) => item.startsWith("official benchmark comparable results:")) ?? "official benchmark comparable results:";
  const benchmarkLocalCustom = benchmarkPlan?.currentEvidence?.find((item) => item.startsWith("local-custom records:")) ?? "local-custom records:";
  const ciResidualRisks = ciPlan?.currentEvidence?.find((item) => item.startsWith("residual treatment risks:")) ?? "residual treatment risks:";
  const ciRiskDecisionRequired = ciPlan?.currentEvidence?.find((item) => item.startsWith("ci risk decision required:")) ?? "ci risk decision required:";
  const markers = [
    "# Agent-Ready Decision Execution Plan",
    `- Decisions: ${plan.summary.decisions}`,
    `- Options: ${plan.summary.options}`,
    `- Recommended options: ${plan.summary.recommendedOptions}`,
    `- Approval required decisions: ${plan.summary.approvalRequired}`,
    `- External evidence decisions: ${plan.summary.externalEvidenceNeeded}`,
    `- Recommended follow-up commands: ${plan.summary.recommendedFollowUpCommands}`,
    `- Protected actions: ${plan.summary.protectedActions}`,
    `- Evidence level: ${plan.summary.evidenceLevel}`,
    `- Audit overall status: ${plan.summary.auditOverallStatus}`,
    `- Claim overall status: ${plan.summary.claimOverallStatus}`,
    "This report does not choose options",
    "## Recommended Path",
    "## Option Plans",
    "Commands with placeholders stay as execution reminders",
    "node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md",
    "npm.cmd run check:ci"
  ];
  if (livePlan) {
    markers.push(
      rawNoteDiagnostics,
      "node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md --require-ready"
    );
  }
  if (benchmarkPlan) {
    markers.push(officialComparable, benchmarkLocalCustom);
  }
  if (ciPlan) {
    markers.push(ciResidualRisks, ciRiskDecisionRequired);
  }
  for (const item of plan.plans.slice(0, 4)) {
    markers.push(`### ${item.id}`);
  }
  await checkReportMarkers(root, report, markers, diagnostics, reports);
}

async function checkEvidenceReadinessReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/evidence-readiness.md");
  const evidence = await cached(reportCache, "evidenceReadiness", () => evidenceReadiness(root));
  await checkReportMarkers(root, report, [
    `- Evidence level: ${evidence.summary.evidenceLevel}`,
    `- Local evidence ready: ${evidence.summary.localEvidenceReady}`,
    `- External evidence ready: ${evidence.summary.externalEvidenceReady}`,
    `- Public benchmark ready: ${evidence.summary.publicBenchmarkReady}`,
    `- External calibration ready: ${evidence.summary.externalCalibrationReady}`,
    `- Trace deterministic samples: ${evidence.summary.traceDeterministicSamples}`,
    `- Trace read-only review samples: ${evidence.summary.traceReadOnlyReviewSamples}`,
    `- Task coverage trace diagnostics: ${evidence.summary.taskCoverageTraceDiagnostics} (${evidence.summary.taskCoverageTraceDiagnosticErrors} errors, ${evidence.summary.taskCoverageTraceDiagnosticWarnings} warnings)`,
    `- Task coverage live diagnostics: ${evidence.summary.taskCoverageLiveDiagnostics} (${evidence.summary.taskCoverageLiveDiagnosticErrors} errors, ${evidence.summary.taskCoverageLiveDiagnosticWarnings} warnings)`,
    `- Live agent-run evidence-ready results: ${evidence.summary.liveAgentRunEvidenceReadyResults}`,
    `- Live agent-run evidence gaps: ${evidence.summary.liveAgentRunEvidenceGaps}`,
    `- Live agent-run evidence-ready A/B pairs: ${evidence.summary.liveAgentRunEvidenceReadyPairs}`,
    `- Live agent-run A/B pair gaps: ${evidence.summary.liveAgentRunEvidencePairGaps}`,
    `- Live raw-note expected files: ${evidence.summary.liveRawNoteExpectedFiles}`,
    `- Live raw-note files present: ${evidence.summary.liveRawNoteFilesPresent}`,
    `- Live raw-note recordable sides: ${evidence.summary.liveRawNoteRecordableSides}`,
    `- Live raw-note recorded evidence-ready sides: ${evidence.summary.liveRawNoteRecordedEvidenceReadySides}`,
    `- Live raw-note ready for record-notes: ${evidence.summary.liveRawNoteReady}`,
    `- Live raw-note diagnostics: ${evidence.summary.liveRawNoteDiagnostics}`,
    `- Live raw-note warnings: ${evidence.summary.liveRawNoteWarnings}`,
    `- Live raw-note errors: ${evidence.summary.liveRawNoteErrors}`,
    `- Live selected pair agent-run recorded sides: ${evidence.summary.liveSelectedPairAgentRunRecordedSides}/2`,
    `- Live selected pair evidence-ready agent-run sides: ${evidence.summary.liveSelectedPairEvidenceReadyAgentRunSides}/2`,
    `- Live external results: ${evidence.summary.liveExternalResults}`,
    `- Live external A/B pairs: ${evidence.summary.liveExternalPairs}`,
    `- Benchmark local run complete: ${evidence.summary.benchmarkLocalRunComplete}`,
    `- Benchmark local run tasks: ${evidence.summary.benchmarkLocalRunTasks}`,
    `- Benchmark local run passed: ${evidence.summary.benchmarkLocalRunPassed}`,
    `- Benchmark local run recorded: ${evidence.summary.benchmarkLocalRunRecorded}`,
    `- Benchmark result records: ${evidence.summary.benchmarkResultRecords}`,
    `- Official benchmark selected runner: ${evidence.summary.officialBenchmarkSelectedRunner ?? "none"}`,
    `- Official benchmark first candidate for discussion: ${evidence.summary.officialBenchmarkFirstCandidateForDiscussion ?? "none"}`,
    `- Official benchmark result records: ${evidence.summary.officialBenchmarkRecords}`,
    `- Official benchmark results: ${evidence.summary.officialBenchmarkResults}`,
    `- Official benchmark comparable results: ${evidence.summary.officialBenchmarkComparableResults}`,
    `- Official benchmark non-comparable records: ${evidence.summary.officialBenchmarkNonComparableRecords}`,
    `- Benchmark local-custom records: ${evidence.summary.benchmarkLocalCustomRecords}`,
    `- Decision items: ${evidence.summary.decisionItems}`,
    `- Approval required decisions: ${evidence.summary.approvalRequired}`,
    `- External evidence decisions: ${evidence.summary.externalEvidenceNeeded}`
  ], diagnostics, reports);
}

async function checkCompletionAuditReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/completion-audit.md");
  const audit = await cached(reportCache, "evalAudit", () => evalAudit(root));
  await checkReportMarkers(root, report, [
    `- Overall status: ${audit.summary.overallStatus}`,
    `- Requirements: ${audit.summary.requirements}`,
    `- Complete requirements: ${audit.summary.complete}`,
    `- Partial requirements: ${audit.summary.partial}`,
    `- Needs decision: ${audit.summary.needsDecision}`,
    `- Missing requirements: ${audit.summary.missing}`,
    "- Public benchmark ready:",
    "- External calibration ready:",
    "external evidence ready:",
    "public benchmark ready:",
    "external calibration ready:",
    "official benchmark results:",
    "controller current stage:",
    "controller next blocked stage:",
    "live selected pair agent-run recorded sides:",
    "live selected pair evidence-ready agent-run sides:",
    "live raw-note files present:",
    "live raw-note recordable sides:",
    "live raw-note ready for record-notes:",
    "live raw-note diagnostics:",
    "task coverage trace diagnostics:",
    "task coverage live diagnostics:",
    "selected runner:",
    "first official candidate for discussion:",
    "official benchmark comparable results:",
    "local-custom records:"
  ], diagnostics, reports);
}

async function checkClaimBoundaryReport(root, diagnostics, reports, reportCache) {
  const report = path.join(root, "docs/agent/claim-boundaries.md");
  const context = await cachedDecisionContext(root, reportCache);
  const claims = context.claims;
  const evidence = context.evidence;
  await checkReportMarkers(root, report, [
    `- Overall status: ${claims.summary.overallStatus}`,
    `- Claims: ${claims.summary.claims}`,
    `- Supported claims: ${claims.summary.supported}`,
    `- Limited claims: ${claims.summary.limited}`,
    `- Blocked claims: ${claims.summary.blocked}`,
    "side-execution-ready",
    "record-notes and external-claim stages remain separately gated",
    `task coverage trace diagnostics: ${evidence.summary.taskCoverageTraceDiagnostics} (${evidence.summary.taskCoverageTraceDiagnosticErrors} errors, ${evidence.summary.taskCoverageTraceDiagnosticWarnings} warnings)`,
    `task coverage live diagnostics: ${evidence.summary.taskCoverageLiveDiagnostics} (${evidence.summary.taskCoverageLiveDiagnosticErrors} errors, ${evidence.summary.taskCoverageLiveDiagnosticWarnings} warnings)`,
    `external evidence ready: ${evidence.summary.externalEvidenceReady}`,
    `public benchmark ready: ${evidence.summary.publicBenchmarkReady}`,
    `external calibration ready: ${evidence.summary.externalCalibrationReady}`,
    "live selected pair agent-run recorded sides:",
    "live selected pair evidence-ready agent-run sides:",
    "live raw-note files present:",
    "live raw-note recordable sides:",
    "live raw-note ready for record-notes:",
    `live raw-note diagnostics: ${evidence.summary.liveRawNoteDiagnostics} (${evidence.summary.liveRawNoteErrors} errors, ${evidence.summary.liveRawNoteWarnings} warnings)`,
    "selected runner:",
    "first official candidate for discussion:",
    "official benchmark comparable results:",
    "local-custom records:"
  ], diagnostics, reports);
}

async function checkReportMarkers(root, reportPath, markers, diagnostics, reports) {
  const relative = path.relative(root, reportPath).split(path.sep).join("/");
  const report = {
    path: relative,
    expectedMarkers: markers.length,
    missingMarkers: []
  };
  if (!pathExists(reportPath)) {
    diagnostics.push(warn("report.missing", `Generated report is missing: ${relative}`, relative));
    report.missing = true;
    reports.push(report);
    return;
  }
  const text = await readText(reportPath);
  for (const marker of markers) {
    if (!text.includes(marker)) report.missingMarkers.push(marker);
  }
  if (report.missingMarkers.length) {
    diagnostics.push(warn("report.stale", `Generated report appears stale: ${relative}`, relative, { missingMarkers: report.missingMarkers }));
  }
  reports.push(report);
}

async function capture(checks, id, fn) {
  try {
    checks.push({ id, ...await fn() });
  } catch (error) {
    checks.push({
      id,
      status: "failed",
      message: error.message,
      details: { name: error.name }
    });
  }
}

function evalCheckResult(aggregate, thresholds, label, acceptedRisks = []) {
  const problems = [];
  if (aggregate.treatmentSuccessRate < thresholds.minTreatmentSuccessRate) {
    problems.push(`treatment success ${aggregate.treatmentSuccessRate} < ${thresholds.minTreatmentSuccessRate}`);
  }
  if (aggregate.averageReadinessGain < thresholds.minAverageReadinessGain) {
    problems.push(`readiness gain ${aggregate.averageReadinessGain} < ${thresholds.minAverageReadinessGain}`);
  }
  if (aggregate.treatmentSuccessRate < aggregate.baselineSuccessRate) {
    problems.push(`treatment success ${aggregate.treatmentSuccessRate} < baseline ${aggregate.baselineSuccessRate}`);
  }

  const risk = applyAcceptedRisks(aggregate.failures ?? {}, acceptedRisks);
  const remainingFailures = Object.values(risk.remaining).reduce((sum, value) => sum + value, 0);
  const acceptedCount = Object.values(risk.accepted).reduce((sum, value) => sum + value, 0);
  const status = problems.length ? "failed" : remainingFailures ? "warning" : "passed";
  const suffix = remainingFailures
    ? ` Remaining treatment risks: ${remainingFailures}.`
    : acceptedCount
      ? ` Accepted treatment risks: ${acceptedCount}.`
      : "";
  return {
    status,
    message: problems.length ? `${label} below threshold: ${problems.join("; ")}.` : `${label} meets threshold.${suffix}`,
    details: {
      aggregate,
      thresholdProblems: problems,
      acceptedRisks: risk.accepted,
      remainingRisks: risk.remaining,
      riskPolicy: risk.policy
    }
  };
}

function riskPolicyForCheck(acceptedRisks, checkId) {
  return (acceptedRisks ?? []).filter((item) => item.check === checkId || item.check === "*");
}

function applyAcceptedRisks(failures, acceptedRisks) {
  const remaining = { ...failures };
  const accepted = {};
  const policy = [];
  for (const item of acceptedRisks ?? []) {
    const code = item.code;
    const allowed = Math.max(0, Number(item.count ?? 0));
    if (!code || !allowed) continue;
    const current = remaining[code] ?? 0;
    const used = Math.min(current, allowed);
    if (used > 0) {
      accepted[code] = (accepted[code] ?? 0) + used;
      remaining[code] = current - used;
      if (remaining[code] === 0) delete remaining[code];
    }
    policy.push({
      check: item.check,
      code,
      count: allowed,
      used,
      reason: item.reason
    });
  }
  return { remaining, accepted, policy };
}

function escalateWarnings(checks) {
  return checks.map((item) => {
    if (item.status !== "warning") return item;
    return {
      ...item,
      status: "failed",
      message: `Strict mode escalated warning: ${item.message}`,
      details: {
        ...(item.details ?? {}),
        originalStatus: "warning"
      }
    };
  });
}

function materializedAdapterCoverage(run) {
  const cases = run.cases ?? [];
  const missingEvidence = [];
  const incompleteCases = [];
  const expectedFiles = new Set();
  let casesWithEvidence = 0;
  let completeCases = 0;
  let coverageSum = 0;

  for (const item of cases) {
    const coverage = item.treatment?.adapterCoverage;
    if (!coverage) {
      missingEvidence.push(item.id);
      continue;
    }
    casesWithEvidence += 1;
    if (Number.isFinite(coverage.coverageRate)) coverageSum += coverage.coverageRate;
    for (const file of coverage.expected ?? []) expectedFiles.add(file);
    if (coverage.complete) {
      completeCases += 1;
    } else {
      incompleteCases.push({
        caseId: item.id,
        missing: coverage.missing ?? []
      });
    }
  }

  const diagnostics = [];
  if (missingEvidence.length) {
    diagnostics.push(warn(
      "adapter_coverage.evidence_missing",
      "Latest materialized eval was produced before adapter coverage evidence was recorded.",
      null,
      { cases: missingEvidence }
    ));
  }
  if (incompleteCases.length) {
    diagnostics.push({
      severity: "error",
      code: "adapter_coverage.incomplete",
      message: "Treatment workspaces are missing expected generated adapter files.",
      cases: incompleteCases
    });
  }

  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const summary = {
    cases: cases.length,
    casesWithEvidence,
    completeCases,
    missingEvidence,
    incompleteCases,
    expectedFiles: [...expectedFiles].sort(),
    averageTreatmentAdapterCoverage: casesWithEvidence ? round(coverageSum / casesWithEvidence) : null
  };
  return {
    status: errors ? "failed" : warnings ? "warning" : "passed",
    message: diagnostics.length
      ? `Adapter coverage evidence has ${errors} errors and ${warnings} warnings.`
      : `Adapter coverage complete for ${completeCases}/${cases.length} materialized treatment cases.`,
    summary,
    diagnostics
  };
}

function worstStatus(...statuses) {
  if (statuses.includes("failed")) return "failed";
  if (statuses.includes("warning")) return "warning";
  return "passed";
}

function joinMessages(...messages) {
  return messages.filter(Boolean).join(" ");
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function countStatuses(checks) {
  return checks.reduce((counts, item) => {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
    return counts;
  }, { passed: 0, warning: 0, failed: 0 });
}

function buildNextActions(checks, options = {}) {
  const actions = [];
  const completionSummary = checkById(checks, "eval.completionAudit")?.details?.summary ?? {};
  const openRequirements = new Set(completionSummary.openRequirements ?? []);
  const officialHandoffReady = completionSummary.requirements > 0 && !openRequirements.has("benchmark.official_handoff_ready");
  const decisionMaterialsReady = completionSummary.requirements > 0 && !openRequirements.has("decisions.discussion_artifacts_ready");
  const liveBundleSummary = checkById(checks, "eval.liveBundle")?.details?.summary ?? {};
  const livePairSummary = checkById(checks, "eval.livePairVerification")?.details?.summary ?? {};
  const liveTransferReady = Boolean(liveBundleSummary.ready && livePairSummary.preflightReady);
  if (checks.some((item) => item.id === "contract.lint" && item.status === "failed")) {
    actions.push("Fix contract diagnostics, then run node bin/agent-ready.js lint.");
  }
  if (checks.some((item) => item.id === "validation.verifyDryRun" && item.status === "failed")) {
    actions.push("Inspect agent.project.yaml validation.required and package scripts.");
  }
  if (checks.some((item) => item.id === "eval.dryRun" && item.status === "failed")) {
    actions.push("Inspect .agent/evals/manifest.json and fixture failure taxonomy.");
  }
  if (checks.some((item) => item.id === "eval.materialized" && item.message.includes("No latest materialized"))) {
    actions.push("Refresh replayable eval evidence with node bin/agent-ready.js eval run --run-id latest-materialized.");
  }
  if (checks.some((item) => item.id === "eval.materialized" && item.details?.adapterCoverageDiagnostics?.some((diagnostic) => diagnostic.code === "adapter_coverage.evidence_missing"))) {
    actions.push("Refresh materialized adapter evidence with node bin/agent-ready.js eval run --run-id latest-materialized, then regenerate docs/agent/eval-results.md.");
  }
  if (checks.some((item) => item.id === "eval.materialized" && item.details?.adapterCoverageDiagnostics?.some((diagnostic) => diagnostic.code === "adapter_coverage.incomplete"))) {
    actions.push("Fix adapter generation before using materialized eval results as framework evidence.");
  }
  if (checks.some((item) => item.id === "eval.traceCalibration" && item.status === "failed")) {
    actions.push("Fix Agent trace JSON files under .agent/evals/traces/.");
  }
  if (checks.some((item) => item.id === "eval.liveProtocol" && item.message.includes("No live/manual"))) {
    actions.push("Generate live/manual eval tasks with node bin/agent-ready.js eval live init.");
  }
  if (checks.some((item) => item.id === "eval.liveProtocol" && item.status === "warning")) {
    actions.push("Record or fix live/manual eval results with node bin/agent-ready.js eval live record.");
  }
  if (checks.some((item) => item.id === "eval.liveProtocol" && item.status === "failed")) {
    actions.push("Fix live/manual eval protocol diagnostics before using live evidence.");
  }
  if (checks.some((item) => item.id === "eval.livePairVerification" && item.status === "failed")) {
    actions.push("Fix live Agent A/B pair verification diagnostics before using external Agent evidence.");
  }
  if (checks.some((item) => item.id === "eval.liveBundle" && item.status === "warning")) {
    actions.push("Refresh the live Agent A/B transfer bundle with node bin/agent-ready.js eval live bundle, regenerate worker briefs with node bin/agent-ready.js eval live worker-briefs if needed, verify it with node bin/agent-ready.js eval live bundle-verify, then build the controller checklist with node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md.");
  }
  if (checks.some((item) => item.id === "eval.traceCalibration" && item.message.includes("No Agent trace"))) {
    actions.push("Create trace templates with node bin/agent-ready.js eval traces init.");
  }
  if (checks.some((item) => item.id === "eval.traceCoverage" && item.status === "warning")) {
    actions.push("Add baseline/treatment trace samples for uncovered manifest cases.");
  }
  if (checks.some((item) => item.id === "eval.traceCoverage" && item.status === "failed")) {
    actions.push("Fix trace coverage diagnostics before using trace evidence.");
  }
  if (checks.some((item) => item.id === "eval.taskCoverage" && item.status === "warning")) {
    actions.push("Inspect task-type coverage with node bin/agent-ready.js eval tasks coverage --out docs/agent/task-coverage.md, then expand live/manual tasks or records for missing task types.");
  }
  if (checks.some((item) => item.id === "eval.taskCoverage" && item.status === "failed")) {
    actions.push("Fix task coverage diagnostics before using task-type coverage as evidence.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkExport" && item.message.includes("No terminal-style"))) {
    actions.push("Export terminal-style benchmark tasks with node bin/agent-ready.js eval benchmark export --out .agent/evals/external/terminal-style.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkExport" && item.status === "warning")) {
    actions.push("Inspect terminal-style benchmark export with node bin/agent-ready.js eval benchmark report.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkExport" && item.status === "failed")) {
    actions.push("Fix terminal-style benchmark export diagnostics before using it with an external harness.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkResults" && item.status === "warning")) {
    actions.push("Inspect benchmark result registry with node bin/agent-ready.js eval benchmark results report.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkResults" && item.status === "failed")) {
    actions.push("Fix benchmark result registry diagnostics before using official benchmark evidence.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkOfficial" && item.status === "failed")) {
    actions.push("Fix benchmark official verification diagnostics before using public benchmark claims.");
  }
  if (checks.some((item) => item.id === "eval.benchmarkOfficial" && item.details?.summary?.officialComparableResults === 0)) {
    if (officialHandoffReady) {
      actions.push("Use docs/agent/benchmark-official-handoff.md to choose the first official runner target; after a real official run exists, record it with node bin/agent-ready.js eval benchmark results record --official true --official-comparable true ... and require node bin/agent-ready.js eval benchmark official-verify --require-ready.");
    } else {
      actions.push("Prepare official benchmark execution handoff with node bin/agent-ready.js eval benchmark official-handoff --out docs/agent/benchmark-official-handoff.md before choosing or recording an official runner result.");
    }
  }
  if (checks.some((item) => item.id === "eval.calibration" && item.status === "warning")) {
    actions.push("Inspect eval calibration findings before tuning deterministic scoring.");
  }
  if (checks.some((item) => item.id === "eval.calibration" && item.status === "failed")) {
    actions.push("Resolve calibration regressions before using treatment results as evidence.");
  }
  if (checks.some((item) => item.id === "eval.riskDecision" && item.status === "failed")) {
    actions.push("Fix risk decision report generation before resolving residual treatment risks.");
  }
  if (checks.some((item) => item.id === "ci.workflowIntegration" && item.details?.summary?.approvalRequired)) {
    actions.push("Discuss CI workflow integration before editing .github/workflows/**; keep npm.cmd run check:ci as the local strict gate until approved.");
  }
  if (checks.some((item) => item.id === "ci.workflowIntegration" && item.status === "warning")) {
    actions.push("Add or restore the package check:ci script before treating CI integration as ready.");
  }
  if (checks.some((item) => item.id === "eval.evidenceReadiness" && item.status === "warning")) {
    actions.push("Inspect evidence readiness with node bin/agent-ready.js eval evidence --out docs/agent/evidence-readiness.md.");
  }
  if (checks.some((item) => item.id === "eval.evidenceReadiness" && item.details?.summary?.liveExternalPairs === 0)) {
    if (liveTransferReady) {
      actions.push("Run the prepared live Agent A/B pair from .agent/evals/live/manual-smoke/agent-run-bundle/ or its side-specific worker briefs, fill the two raw-note files, then run node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md, node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md, and node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md --require-ready.");
    } else {
      actions.push("Prepare and verify the first real live Agent A/B pair with node bin/agent-ready.js eval live plan --out docs/agent/live-agent-plan.md, node bin/agent-ready.js eval live pair-handoff --out docs/agent/live-agent-pair-handoff.md, node bin/agent-ready.js eval live packet --out docs/agent/live-agent-pair-packet.json, node bin/agent-ready.js eval live worksheet --out docs/agent/live-agent-pair-worksheet.md, node bin/agent-ready.js eval live notes-init --out docs/agent/live-agent-notes-init.md, node bin/agent-ready.js eval live bundle, node bin/agent-ready.js eval live worker-briefs, node bin/agent-ready.js eval live bundle-verify, node bin/agent-ready.js eval live controller-checklist --out docs/agent/live-agent-controller-checklist.md, node bin/agent-ready.js eval live intake --out docs/agent/live-agent-intake.md, node bin/agent-ready.js eval live record-notes --out docs/agent/live-agent-record-notes.md, and node bin/agent-ready.js eval live pair-verify --out docs/agent/live-agent-pair-verification.md.");
    }
  }
  if (checks.some((item) => item.id === "eval.completionAudit" && (item.details?.summary?.partial > 0 || item.details?.summary?.needsDecision > 0))) {
    if (decisionMaterialsReady) {
      actions.push("Use docs/agent/decision-pack.md, docs/agent/decision-worksheet.md, docs/agent/decision-worksheet-verification.md, docs/agent/decision-impact.md, and docs/agent/decision-plan.md to discuss and record explicit choices; after filling the worksheet, run node bin/agent-ready.js eval decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md and keep node bin/agent-ready.js eval decisions --require-resolved as the hard gate.");
    } else {
      actions.push("Inspect completion and decision boundaries with node bin/agent-ready.js eval decision-refresh so decision-pack, worksheet, worksheet verification, impact, and execution-plan materials are regenerated in dependency order.");
    }
  }
  if (checks.some((item) => item.id === "eval.claimBoundaries" && item.details?.summary?.blocked > 0)) {
    actions.push("Inspect claim boundaries with node bin/agent-ready.js eval claims --out docs/agent/claim-boundaries.md before writing status or release notes.");
  }
  if (hasResidualEvalRisks(checks)) {
    actions.push("Inspect residual treatment risk decisions with node bin/agent-ready.js eval risks --out docs/agent/risk-decision.md.");
  }
  if (checks.some((item) => item.id === "reports.freshness" && item.status === "warning")) {
    actions.push("Regenerate stale reports or generated docs with eval report, eval live report, eval live preflight, eval live compare, eval live plan, eval live handoff, eval live pair-handoff, eval live packet, eval live worksheet, eval live bundle, eval live worker-briefs, eval live bundle-verify, eval live controller-checklist, eval live intake, eval live pair-verify, eval traces report, eval traces coverage, eval benchmark report, eval benchmark local-report, eval benchmark fit, eval benchmark official-handoff, eval benchmark results report, eval benchmark official-verify, eval calibrate, eval risks, eval decisions, eval decision-refresh, eval decision-plan, eval evidence, eval audit, eval claims, and agent-ready generate.");
  }
  if (options.strict && checks.some((item) => item.status === "warning")) {
    actions.push("Strict/CI mode treats warnings as failures; resolve warnings or run the default check for advisory mode.");
  }
  if (checks.some((item) => item.status === "warning")) {
    actions.push("Review warnings before using this result as release or benchmark evidence.");
  }
  return [...new Set(actions)];
}

function checkById(checks, id) {
  return checks.find((item) => item.id === id);
}

function hasResidualEvalRisks(checks) {
  return checks.some((item) => {
    if (!["eval.dryRun", "eval.materialized"].includes(item.id)) return false;
    const remainingRisks = item.details?.remainingRisks ?? {};
    return Object.values(remainingRisks).some((count) => Number(count) > 0);
  });
}

function warn(code, message, subject = null, details = {}) {
  return {
    severity: "warning",
    code,
    message,
    ...(subject ? { subject } : {}),
    ...details
  };
}

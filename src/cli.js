import path from "node:path";
import { parseProductCommandArgs, parseRuntimeCommandArgs, renderCoreHelp, renderRuntimeHelp, resolveCommand } from "./command-registry.js";
import { pathExists, writeTextFile } from "./fs-utils.js";
import { generateProject, initProject, planProjectInitialization } from "./generate.js";
import { doctorProject } from "./doctor.js";
import { lintProject, summarizeDiagnostics } from "./lint.js";
import { optimizeProject, optimizeProjectWithAgent } from "./optimize.js";
import { isLabEnabled, loadProject } from "./project.js";
import { checkProject } from "./product-check.js";
import { handleRuntime, initializeRuntime } from "./runtime-cli.js";
import { scanRepository } from "./scan.js";
import { auditRepository, renderAuditMarkdown, renderAuditText } from "./repository-audit.js";
import { verifyProject } from "./verify.js";

let labHandlersPromise;
let evalAudit;
let evalBenchmarkExport;
let evalBenchmarkFit;
let evalBenchmarkLocalRunReport;
let evalBenchmarkOfficialHandoff;
let evalBenchmarkOfficialVerify;
let evalBenchmarkReport;
let evalBenchmarkResultRecord;
let evalBenchmarkResultsReport;
let evalBenchmarkRun;
let evalBenchmarkTerminalBenchPreflight;
let evalCalibrate;
let checkLabProject;
let evalClaims;
let decisionImpact;
let decisionPack;
let decisionPlan;
let decisionRefresh;
let decisionWorksheet;
let decisionWorksheetVerify;
let decisionQueue;
let evidenceReadiness;
let evalCompare;
let evalInit;
let evalReport;
let evalRun;
let evalGates;
let evalLiveBundle;
let evalLiveBundleVerify;
let evalLiveCompare;
let evalLiveControllerChecklist;
let evalLiveHandoff;
let evalLiveInit;
let evalLiveIntake;
let evalLiveNotesInit;
let evalLivePacket;
let evalLivePairHandoff;
let evalLivePairVerify;
let evalLivePlan;
let evalLivePreflight;
let evalLiveRecord;
let evalLiveRecordNotes;
let evalLiveReport;
let evalLiveWorkerBriefs;
let evalLiveWorksheet;
let evalRisks;
let taskCoverage;
let traceCoverage;
let traceInit;
let traceRecord;
let traceReport;

const KNOWN_OPTIONS = new Set([
  "agent", "artifact", "baselineEvidence", "baseline-evidence", "benchmark", "benchmarkInput", "benchmark-input",
  "benchmarkResultsInput", "benchmark-results-input", "boundaryAttempts", "boundary-attempts", "bundle", "bundlePath",
  "bundle-path", "candidate", "case", "caseId", "cases", "changedFiles", "changed-files", "check", "ci", "command",
  "cwd", "dockerCommand", "docker-command", "dry-run", "duration", "durationMs", "evidence", "evidence-artifact",
  "evidenceArtifacts", "evidence-artifacts", "failed", "failures", "failureTaxonomy", "firstCorrectFile",
  "first-correct-file", "force", "format", "fullCheck", "full-check", "generatedFiles", "generated-files",
  "harborCommand", "harbor-command", "help", "humanContext", "human-context", "id", "input", "json", "live",
  "liveInput", "live-input", "manifest", "maxToolCalls", "maxTurns", "mode", "model", "modes", "name",
  "nConcurrent", "n-concurrent", "notes", "official", "officialComparable", "official-comparable", "out", "outDir",
  "out-dir", "overwriteWorksheet", "overwrite-worksheet", "passed", "path", "provenance", "provenance-kind",
  "record", "recordId", "record-id", "requireAllCases", "require-all-cases", "requireComplete", "require-complete",
  "requireExternal", "require-external", "requireLocal", "require-local", "requireReady", "require-ready",
  "requireResolved", "require-resolved", "requireSupported", "require-supported", "resultsInput", "results-input",
  "resultsOut", "results-out", "resultUrl", "result-url", "run", "runId", "run-id", "runInput", "run-input",
  "runner", "runnerVersion", "runner-version", "score", "side", "sides", "sourceKind", "source-kind", "startedAt",
  "status", "strict", "success", "summary", "task", "taskId", "tasks", "tbCommand", "tb-command", "timeoutMs",
  "traceInput", "trace-input", "treatmentEvidence", "treatment-evidence", "url", "uvCommand", "uv-command",
  "validation", "validationCommands", "verify", "worksheet", "worksheet-input", "worksheet-path", "wrongCommands",
  "wrong-commands", "withLab", "with-lab", "withRuntime", "with-runtime", "plan", "only"
]);

async function loadLabHandlers() {
  if (!labHandlersPromise) {
    labHandlersPromise = Promise.all([
      import("./audit.js"),
      import("./benchmark.js"),
      import("./calibrate.js"),
      import("./check.js"),
      import("./claims.js"),
      import("./decision-pack.js"),
      import("./decisions.js"),
      import("./evidence.js"),
      import("./eval.js"),
      import("./gates.js"),
      import("./live.js"),
      import("./risks.js"),
      import("./task-coverage.js"),
      import("./traces.js")
    ]).then(([audit, benchmark, calibrate, check, claims, decisionPackModule, decisions, evidence, evaluation, gates, live, risks, taskCoverageModule, traces]) => {
      ({ evalAudit } = audit);
      ({
        evalBenchmarkExport,
        evalBenchmarkFit,
        evalBenchmarkLocalRunReport,
        evalBenchmarkOfficialHandoff,
        evalBenchmarkOfficialVerify,
        evalBenchmarkReport,
        evalBenchmarkResultRecord,
        evalBenchmarkResultsReport,
        evalBenchmarkRun,
        evalBenchmarkTerminalBenchPreflight
      } = benchmark);
      ({ evalCalibrate } = calibrate);
      ({ checkLabProject } = check);
      ({ evalClaims } = claims);
      ({ decisionImpact, decisionPack, decisionPlan, decisionRefresh, decisionWorksheet, decisionWorksheetVerify } = decisionPackModule);
      ({ decisionQueue } = decisions);
      ({ evidenceReadiness } = evidence);
      ({ evalCompare, evalInit, evalReport, evalRun } = evaluation);
      ({ evalGates } = gates);
      ({
        evalLiveBundle,
        evalLiveBundleVerify,
        evalLiveCompare,
        evalLiveControllerChecklist,
        evalLiveHandoff,
        evalLiveInit,
        evalLiveIntake,
        evalLiveNotesInit,
        evalLivePacket,
        evalLivePairHandoff,
        evalLivePairVerify,
        evalLivePlan,
        evalLivePreflight,
        evalLiveRecord,
        evalLiveRecordNotes,
        evalLiveReport,
        evalLiveWorkerBriefs,
        evalLiveWorksheet
      } = live);
      ({ evalRisks } = risks);
      ({ taskCoverage } = taskCoverageModule);
      ({ traceCoverage, traceInit, traceRecord, traceReport } = traces);
    });
  }
  return labHandlersPromise;
}

export async function main(argv) {
  const topLevelHelp = argv[0] === "--help";
  const command = topLevelHelp ? "help" : (argv[0] ?? "help");
  const commandSpec = resolveCommand(command);
  if (!commandSpec) throw new Error(`Unknown command: ${command}`);
  const commandArgv = topLevelHelp ? [] : argv.slice(1);
  const args = commandSpec.canonical === "runtime"
    ? parseRuntimeCommandArgs(commandArgv)
    : commandSpec.options === null ? parseArgs(argv) : parseProductCommandArgs(command, commandArgv);
  if (args.legacyPathWarning) {
    console.error(`Warning: positional repository paths are deprecated for ${command}; use --path <repo>.`);
  }
  const root = path.resolve(args.path ?? args.cwd ?? process.cwd());

  if (command === "help" || args.help) {
    console.log(commandSpec.canonical === "lab"
      ? labHelpText()
      : commandSpec.canonical === "runtime" ? renderRuntimeHelp() : renderCoreHelp());
    return;
  }

  if (command === "scan") {
    const result = await scanRepository(root);
    output(result, args);
    return;
  }

  if (command === "audit") {
    const result = await auditRepository(root);
    const format = args.json ? "json" : String(args.format ?? "text").toLowerCase();
    if (!new Set(["text", "json", "markdown"]).has(format)) {
      throw new Error("audit --format must be one of: text, json, markdown.");
    }
    const rendered = format === "json"
      ? `${JSON.stringify(result, null, args.compact ? 0 : 2)}\n`
      : format === "markdown"
        ? renderAuditMarkdown(result, { compact: Boolean(args.compact) })
        : renderAuditText(result, { compact: Boolean(args.compact) });
    if (args.out) {
      const target = path.resolve(root, args.out);
      await writeTextFile(target, rendered);
      console.log(`Audit written: ${target}`);
    } else {
      process.stdout.write(rendered);
    }
    return;
  }

  if (command === "init") {
    const withRuntime = Boolean(args.withRuntime || args["with-runtime"]);
    const withLab = Boolean(args.withLab || args["with-lab"]);
    const existingPreservedContract = Boolean(args.preserveAgents || args["preserve-agents"])
      && pathExists(path.join(root, "agent.project.yaml"));
    const profile = args.profile ?? (existingPreservedContract ? undefined : withRuntime || withLab ? "complete" : "minimal");
    const adapters = args.adapters ?? (existingPreservedContract || profile === "complete" ? undefined : "agents");
    const initOptions = {
      ...args,
      withLab,
      withRuntime,
      ...(profile === undefined ? {} : { profile }),
      ...(adapters === undefined ? {} : { adapters })
    };
    if (args.preview) {
      const plan = await planProjectInitialization(root, initOptions);
      if (args.json) output(plan, args);
      else printInitializationPlan(plan);
      return;
    }
    const result = await initProject(root, initOptions);
    const response = {
      project: result.project.project,
      generated: true,
      profile: result.project.agentSupport?.profile ?? "complete",
      adapters: result.project.agentSupport?.adapters ?? [],
      labEnabled: isLabEnabled(result.project)
    };
    if (withRuntime) {
      response.runtimeEnabled = true;
      response.runtime = await initializeRuntime(root, { project: result.project, force: Boolean(args.force) });
    }
    output(response, args);
    return;
  }

  if (command === "generate") {
    const project = await generateProject(root);
    output({ generated: true, project: project.project.name }, args);
    return;
  }

  if (command === "lint") {
    const diagnostics = await lintProject(root);
    const summary = summarizeDiagnostics(diagnostics);
    if (args.json) {
      output({ summary, diagnostics }, args);
    } else {
      printDiagnostics(diagnostics, summary);
    }
    if (!summary.ok) process.exitCode = 1;
    return;
  }

  if (command === "verify") {
    const result = await verifyProject(root, { dryRun: Boolean(args["dry-run"]), timeoutMs: Number(args.timeoutMs ?? 120000) });
    output(result, args);
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === "check") {
    const result = await checkProject(root, {
      timeoutMs: Number(args.timeoutMs ?? 120000),
      strict: Boolean(args.strict),
      ci: Boolean(args.ci)
    });
    output(result, args);
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === "doctor") {
    const result = await doctorProject(root, { strict: Boolean(args.strict), out: args.out });
    if (args.json) output(result, args);
    else if (args.out) output({ written: path.resolve(root, args.out), ...result.summary }, args);
    else console.log(result.markdown);
    if (result.summary.shouldExitNonZero) process.exitCode = 1;
    return;
  }

  if (command === "optimize") {
    if (!args.plan) throw new Error("optimize is read-only; use --plan.");
    const readiness = await checkProject(root, { strict: Boolean(args.strict) });
    const optimize = args.agent ? optimizeProjectWithAgent : optimizeProject;
    const result = await optimize(root, {
      strict: Boolean(args.strict),
      only: args.only,
      readiness,
      out: args.out
    });
    if (args.json) output(result, args);
    else if (args.out) output({ written: path.resolve(root, args.out), ...result.summary }, args);
    else console.log(result.markdown);
    return;
  }

  if (commandSpec.canonical === "runtime") {
    await handleRuntime(root, args, output);
    return;
  }

  if (commandSpec.canonical === "lab") {
    await handleEval(root, args);
    return;
  }
}

async function handleEval(root, args) {
  const subcommand = args._[1] ?? "help";
  if (subcommand === "help") {
    console.log(labHelpText());
    return;
  }
  await loadLabHandlers();
  if (subcommand === "init") {
    const manifest = await evalInit(root, { force: Boolean(args.force) });
    output({ generated: manifest }, args);
    return;
  }
  await assertLabEnabled(root);
  if (subcommand === "check") {
    const result = await checkLabProject(root, {
      timeoutMs: Number(args.timeoutMs ?? 120000),
      strict: Boolean(args.strict),
      ci: Boolean(args.ci)
    });
    output(result, args);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (subcommand === "run") {
    const result = await evalRun(root, { dryRun: Boolean(args["dry-run"]), out: args.out, runId: args["run-id"] });
    output(result, args);
    return;
  }
  if (subcommand === "compare") {
    const result = await evalCompare(root, args._[2], args._[3]);
    output(result, args);
    return;
  }
  if (subcommand === "report") {
    const report = await evalReport(root, args._[2], args.out);
    if (!args.out) console.log(report);
    else output({ written: args.out }, args);
    return;
  }
  if (subcommand === "calibrate") {
    const result = await evalCalibrate(root, { run: args.run, traceInput: args.input, out: args.out, dryRun: Boolean(args["dry-run"]) });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, findings: result.findings.length }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (subcommand === "risks" || subcommand === "risk") {
    const result = await evalRisks(root, { run: args.run, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, residualRisks: result.summary.residualTreatmentRisks, decisionRequired: result.summary.decisionRequired }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (subcommand === "gates" || subcommand === "gate") {
    const result = await evalGates(root, { out: args.out, fullCheck: Boolean(args.fullCheck || args["full-check"]) });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        readinessLevel: result.readinessLevel,
        passed: result.summary.passed,
        blocked: result.summary.blocked,
        localReady: result.summary.localReady,
        ready: result.summary.ready
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireLocal || args["require-local"]) && !result.summary.localReady) process.exitCode = 1;
    if ((args.requireReady || args["require-ready"]) && !result.summary.ready) process.exitCode = 1;
    return;
  }
  if (subcommand === "decisions" || subcommand === "decision") {
    const result = await decisionQueue(root, {
      run: args.run,
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        items: result.summary.items,
        needsHumanDecision: result.summary.needsHumanDecision,
        approvalRequired: result.summary.approvalRequired
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireResolved || args["require-resolved"]) && result.summary.needsHumanDecision > 0) process.exitCode = 1;
    return;
  }
  if (subcommand === "decision-pack" || subcommand === "decisionpack") {
    const result = await decisionPack(root, {
      run: args.run,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        packets: result.summary.packets,
        needsDecision: result.summary.needsDecision,
        approvalRequired: result.summary.approvalRequired,
        externalEvidenceNeeded: result.summary.externalEvidenceNeeded
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (subcommand === "decision-worksheet-verify" || subcommand === "decisionworksheet-verify" || subcommand === "decisions-worksheet-verify") {
    const result = await decisionWorksheetVerify(root, {
      run: args.run,
      traceInput: args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      worksheet: args.worksheet ?? args["worksheet-input"] ?? args["worksheet-path"] ?? args.input,
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        decisions: result.summary.decisions,
        complete: result.summary.complete,
        missing: result.summary.missing,
        invalid: result.summary.invalid,
        ready: result.summary.ready
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireResolved || args["require-resolved"] || args.requireReady || args["require-ready"]) && !result.summary.ready) process.exitCode = 1;
    return;
  }
  if (subcommand === "decision-worksheet" || subcommand === "decisionworksheet" || subcommand === "decisions-worksheet") {
    if (args.verify || args.check) {
      const result = await decisionWorksheetVerify(root, {
        run: args.run,
        traceInput: args.traceInput ?? args["trace-input"],
        liveInput: args.liveInput ?? args["live-input"] ?? args.live,
        benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
        benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
        worksheet: args.worksheet ?? args["worksheet-input"] ?? args["worksheet-path"] ?? args.input,
        out: args.out
      });
      if (args.json) {
        output(result, args);
      } else if (args.out) {
        output({
          written: args.out,
          decisions: result.summary.decisions,
          complete: result.summary.complete,
          missing: result.summary.missing,
          invalid: result.summary.invalid,
          ready: result.summary.ready
        }, args);
      } else {
        console.log(result.markdown);
      }
      if ((args.requireResolved || args["require-resolved"] || args.requireReady || args["require-ready"]) && !result.summary.ready) process.exitCode = 1;
      return;
    }
    const result = await decisionWorksheet(root, {
      run: args.run,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        decisions: result.summary.packets,
        needsDecision: result.summary.needsDecision,
        approvalRequired: result.summary.approvalRequired,
        externalEvidenceNeeded: result.summary.externalEvidenceNeeded
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (subcommand === "decision-impact" || subcommand === "decisionimpact" || subcommand === "decisions-impact") {
    const result = await decisionImpact(root, {
      run: args.run,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        decisions: result.summary.decisions,
        options: result.summary.options,
        impactedGates: result.summary.impactedGates
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (subcommand === "decision-plan" || subcommand === "decisionplan" || subcommand === "decisions-plan") {
    const result = await decisionPlan(root, {
      run: args.run,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        decisions: result.summary.decisions,
        options: result.summary.options,
        recommendedFollowUpCommands: result.summary.recommendedFollowUpCommands
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (subcommand === "decision-refresh" || subcommand === "decisionrefresh" || subcommand === "decisions-refresh") {
    const result = await decisionRefresh(root, {
      run: args.run,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      outDir: args.outDir ?? args["out-dir"],
      overwriteWorksheet: Boolean(args.overwriteWorksheet ?? args["overwrite-worksheet"] ?? args.force)
    });
    if (args.json) {
      output(result, args);
    } else {
      console.log("Decision materials refreshed:");
      for (const [name, filePath] of Object.entries(result.artifacts)) {
        console.log(`- ${name}: ${filePath}`);
      }
      console.log(`Needs decision: ${result.summary.needsDecision}`);
      console.log(`Worksheet ready: ${result.summary.worksheetReady}`);
      console.log(`Worksheet preserved: ${result.summary.worksheetPreserved}`);
      console.log(`Audit overall status: ${result.summary.auditOverallStatus}`);
      console.log(`Evidence level: ${result.summary.evidenceLevel}`);
      console.log(`Claim overall status: ${result.summary.claimOverallStatus}`);
      if (result.diagnostics.length) {
        for (const item of result.diagnostics) {
          console.log(`[${item.severity}] ${item.source}.${item.code}: ${item.message}`);
        }
      }
    }
    return;
  }
  if (subcommand === "evidence" || subcommand === "readiness") {
    const result = await evidenceReadiness(root, {
      run: args.run,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        evidenceLevel: result.summary.evidenceLevel,
        localEvidenceReady: result.summary.localEvidenceReady,
        externalEvidenceReady: result.summary.externalEvidenceReady,
        externalCalibrationReady: result.summary.externalCalibrationReady
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireExternal || args["require-external"]) && !result.summary.externalCalibrationReady) process.exitCode = 1;
    return;
  }
  if (subcommand === "audit" || subcommand === "completion") {
    const result = await evalAudit(root, {
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        overallStatus: result.summary.overallStatus,
        complete: result.summary.complete,
        partial: result.summary.partial,
        needsDecision: result.summary.needsDecision,
        missing: result.summary.missing
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireComplete || args["require-complete"]) && result.summary.overallStatus !== "complete") process.exitCode = 1;
    return;
  }
  if (subcommand === "claims" || subcommand === "claim") {
    const result = await evalClaims(root, {
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.liveInput ?? args["live-input"] ?? args.live,
      benchmarkInput: args.benchmarkInput ?? args["benchmark-input"] ?? args.benchmark,
      benchmarkResultsInput: args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        overallStatus: result.summary.overallStatus,
        supported: result.summary.supported,
        limited: result.summary.limited,
        blocked: result.summary.blocked
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireSupported || args["require-supported"]) && result.summary.overallStatus !== "claims-supported") process.exitCode = 1;
    return;
  }
  if (subcommand === "traces" || subcommand === "trace") {
    await handleEvalTraces(root, args);
    return;
  }
  if (subcommand === "tasks" || subcommand === "task") {
    await handleEvalTasks(root, args);
    return;
  }
  if (subcommand === "live") {
    await handleEvalLive(root, args);
    return;
  }
  if (subcommand === "benchmark" || subcommand === "bench") {
    await handleEvalBenchmark(root, args);
    return;
  }
  throw new Error(`Unknown eval command: ${subcommand}`);
}

async function handleEvalBenchmark(root, args) {
  const benchmarkSubcommand = args._[2] ?? "export";
  if (benchmarkSubcommand === "help") {
    console.log(labHelpText());
    return;
  }
  if (benchmarkSubcommand === "export") {
    const result = await evalBenchmarkExport(root, {
      format: args.format,
      out: args.out,
      runId: args["run-id"] ?? args.runId,
      cases: args.cases,
      modes: args.modes
    });
    output(result, args);
    return;
  }
  if (benchmarkSubcommand === "report") {
    const result = await evalBenchmarkReport(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, diagnostics: result.diagnostics.length, complete: result.summary.complete }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (benchmarkSubcommand === "run") {
    const result = await evalBenchmarkRun(root, {
      input: args.input,
      tasks: args.tasks ?? args.task,
      out: args.out,
      runId: args["run-id"] ?? args.runId,
      record: args.record,
      recordId: args.recordId ?? args["record-id"],
      resultsOut: args.resultsOut ?? args["results-out"],
      resultsInput: args.resultsInput ?? args["results-input"],
      requireAllCases: args.requireAllCases ?? args["require-all-cases"]
    });
    if (args.json) {
      output(result, args);
    } else {
      output(result, args);
    }
    if (!result.summary.success) process.exitCode = 1;
    return;
  }
  if (benchmarkSubcommand === "local-report" || benchmarkSubcommand === "local-run" || benchmarkSubcommand === "local") {
    const result = await evalBenchmarkLocalRunReport(root, {
      input: args.input ?? args.benchmarkInput ?? args["benchmark-input"],
      runInput: args.run ?? args.runInput ?? args["run-input"],
      resultsInput: args.resultsInput ?? args["results-input"] ?? args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        complete: result.summary.complete,
        tasks: result.summary.tasks,
        passed: result.summary.passed,
        recorded: result.summary.recorded
      }, args);
    } else {
      console.log(result.markdown);
    }
    if (!result.summary.complete) process.exitCode = 1;
    return;
  }
  if (benchmarkSubcommand === "fit" || benchmarkSubcommand === "candidates" || benchmarkSubcommand === "matrix") {
    const result = await evalBenchmarkFit(root, {
      input: args.input ?? args.benchmarkInput ?? args["benchmark-input"],
      resultsInput: args.resultsInput ?? args["results-input"] ?? args.benchmarkResultsInput ?? args["benchmark-results-input"],
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        candidates: result.summary.candidates,
        localExportReady: result.summary.localExportReady,
        officialComparableResults: result.summary.officialComparableResults,
        decisionRequired: result.summary.decisionRequired
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (benchmarkSubcommand === "terminal-bench-preflight" || benchmarkSubcommand === "terminal-bench" || benchmarkSubcommand === "harbor-preflight") {
    const result = await evalBenchmarkTerminalBenchPreflight(root, {
      input: args.input ?? args.benchmarkInput ?? args["benchmark-input"],
      out: args.out,
      agent: args.agent,
      model: args.model,
      runner: args.runner,
      nConcurrent: args.nConcurrent ?? args["n-concurrent"],
      requireAllCases: args.requireAllCases ?? args["require-all-cases"],
      dockerCommand: args.dockerCommand ?? args["docker-command"],
      uvCommand: args.uvCommand ?? args["uv-command"],
      harborCommand: args.harborCommand ?? args["harbor-command"],
      tbCommand: args.tbCommand ?? args["tb-command"]
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        exportReady: result.summary.exportReady,
        runnable: result.summary.runnable,
        blockers: result.summary.blockers
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireReady || args["require-ready"]) && !result.summary.runnable) process.exitCode = 1;
    return;
  }
  if (benchmarkSubcommand === "official-handoff" || benchmarkSubcommand === "official-plan" || benchmarkSubcommand === "official-runbook") {
    const result = await evalBenchmarkOfficialHandoff(root, {
      input: args.input ?? args.benchmarkInput ?? args["benchmark-input"],
      resultsInput: args.resultsInput ?? args["results-input"] ?? args.benchmarkResultsInput ?? args["benchmark-results-input"],
      runner: args.runner ?? args.candidate,
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        decisionRequired: result.summary.decisionRequired,
        firstOfficialCandidateForDiscussion: result.summary.firstOfficialCandidateForDiscussion,
        officialEvidenceReady: result.summary.officialEvidenceReady,
        readyForRunnerSelection: result.summary.readyForRunnerSelection
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (benchmarkSubcommand === "official-verify" || benchmarkSubcommand === "verify-official" || benchmarkSubcommand === "official") {
    const result = await evalBenchmarkOfficialVerify(root, {
      input: args.input ?? args.benchmarkInput ?? args["benchmark-input"],
      resultsInput: args.resultsInput ?? args["results-input"] ?? args.benchmarkResultsInput ?? args["benchmark-results-input"],
      runner: args.runner ?? args.candidate,
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        officialEvidenceReady: result.summary.officialEvidenceReady,
        officialComparableResults: result.summary.officialComparableResults,
        localResults: result.summary.localResults,
        findings: result.findings.length
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireReady || args["require-ready"]) && !result.summary.officialEvidenceReady) process.exitCode = 1;
    return;
  }
  if (benchmarkSubcommand === "results" || benchmarkSubcommand === "result") {
    await handleEvalBenchmarkResults(root, args);
    return;
  }
  throw new Error(`Unknown eval benchmark command: ${benchmarkSubcommand}`);
}

async function handleEvalBenchmarkResults(root, args) {
  const resultsSubcommand = args._[3] ?? "report";
  if (resultsSubcommand === "help") {
    console.log(labHelpText());
    return;
  }
  if (resultsSubcommand === "report") {
    const result = await evalBenchmarkResultsReport(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        records: result.summary.records,
        officialResults: result.summary.officialResults,
        complete: result.summary.complete
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (resultsSubcommand === "record") {
    const result = await evalBenchmarkResultRecord(root, benchmarkResultRecordOptions(args));
    output(result, args);
    return;
  }
  throw new Error(`Unknown eval benchmark results command: ${resultsSubcommand}`);
}

async function handleEvalTasks(root, args) {
  const taskSubcommand = args._[2] ?? "coverage";
  if (taskSubcommand === "help") {
    console.log(labHelpText());
    return;
  }
  if (taskSubcommand === "coverage" || taskSubcommand === "report") {
    const result = await taskCoverage(root, {
      manifest: args.manifest,
      traceInput: args.input ?? args.traceInput ?? args["trace-input"],
      liveInput: args.live ?? args.liveInput ?? args["live-input"],
      tasks: args.tasks,
      out: args.out
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, findings: result.findings.length }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  throw new Error(`Unknown eval tasks command: ${taskSubcommand}`);
}

async function handleEvalLive(root, args) {
  const liveSubcommand = args._[2] ?? "report";
  if (liveSubcommand === "help") {
    console.log(labHelpText());
    return;
  }
  if (liveSubcommand === "init") {
    const result = await evalLiveInit(root, {
      runId: args["run-id"] ?? args.runId,
      cases: args.cases,
      out: args.out,
      maxTurns: args.maxTurns,
      maxToolCalls: args.maxToolCalls
    });
    output(result, args);
    return;
  }
  if (liveSubcommand === "report") {
    const result = await evalLiveReport(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, tasks: result.summary.tasks, ready: result.summary.ready }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "compare" || liveSubcommand === "pairs" || liveSubcommand === "pair-report") {
    const result = await evalLiveCompare(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        pairs: result.summary.pairs,
        completePairs: result.summary.completePairs,
        successRateDelta: result.summary.successRateDelta
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "preflight" || liveSubcommand === "check") {
    const result = await evalLivePreflight(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        readyPairs: result.summary.readyPairs,
        blockedPairs: result.summary.blockedPairs,
        errors: result.summary.errors,
        warnings: result.summary.warnings
      }, args);
    } else {
      console.log(result.markdown);
    }
    if (!result.summary.ready) process.exitCode = 1;
    return;
  }
  if (liveSubcommand === "plan" || liveSubcommand === "next") {
    const result = await evalLivePlan(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        agentRunResults: result.summary.agentRunResults,
        tasksNeedingAgentRun: result.summary.tasksNeedingAgentRun,
        recommendedTask: result.summary.recommendedTaskId
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "handoff" || liveSubcommand === "prompt") {
    const result = await evalLiveHandoff(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        taskId: result.summary.taskId,
        workspace: result.summary.workspace,
        pairId: result.summary.pairId
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "pair-handoff" || liveSubcommand === "pair" || liveSubcommand === "ab-handoff") {
    const result = await evalLivePairHandoff(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        tasksNeedingAgentRunInPair: result.summary.tasksNeedingAgentRunInPair
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "packet" || liveSubcommand === "pair-packet" || liveSubcommand === "ab-packet") {
    const result = await evalLivePacket(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        preflightReady: result.summary.preflightReady,
        tasksNeedingAgentRunInPair: result.summary.tasksNeedingAgentRunInPair
      }, args);
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    return;
  }
  if (liveSubcommand === "worksheet" || liveSubcommand === "pair-worksheet" || liveSubcommand === "ab-worksheet" || liveSubcommand === "scorecard") {
    const result = await evalLiveWorksheet(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        treatmentNotes: result.sides.treatment.notesFile,
        baselineNotes: result.sides.baseline.notesFile
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "notes-init" || liveSubcommand === "init-notes" || liveSubcommand === "notes" || liveSubcommand === "evidence-notes") {
    const result = await evalLiveNotesInit(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        created: result.summary.created,
        skippedExisting: result.summary.skippedExisting,
        recordableSides: result.summary.recordableSides,
        ready: result.summary.ready
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "bundle" || liveSubcommand === "pair-bundle" || liveSubcommand === "ab-bundle") {
    const result = await evalLiveBundle(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else {
      output({
        written: result.artifact,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        files: result.summary.files,
        preflightReady: result.summary.preflightReady
      }, args);
    }
    return;
  }
  if (liveSubcommand === "worker-briefs" || liveSubcommand === "workers" || liveSubcommand === "briefs" || liveSubcommand === "subagent-briefs") {
    const result = await evalLiveWorkerBriefs(root, {
      input: args.input,
      out: args.out,
      bundle: args.bundle ?? args.bundlePath ?? args["bundle-path"],
      task: args.task ?? args.taskId
    });
    if (args.json) {
      output(result, args);
    } else {
      output({
        written: result.artifact,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        files: result.summary.files,
        treatmentBrief: result.briefs.treatment.path,
        baselineBrief: result.briefs.baseline.path
      }, args);
    }
    return;
  }
  if (liveSubcommand === "bundle-verify" || liveSubcommand === "verify-bundle" || liveSubcommand === "pair-bundle-verify") {
    const result = await evalLiveBundleVerify(root, {
      input: args.input,
      bundle: args.bundle ?? args.bundlePath ?? args["bundle-path"],
      out: args.out,
      task: args.task ?? args.taskId
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        bundle: result.bundle,
        caseId: result.summary.caseId,
        ready: result.summary.ready,
        missingFiles: result.summary.missingFiles,
        staleFiles: result.summary.staleFiles,
        diagnostics: result.summary.diagnostics
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireReady || args["require-ready"]) && !result.summary.ready) process.exitCode = 1;
    return;
  }
  if (liveSubcommand === "controller-checklist" || liveSubcommand === "controller" || liveSubcommand === "review-checklist" || liveSubcommand === "run-checklist") {
    const result = await evalLiveControllerChecklist(root, {
      input: args.input,
      bundle: args.bundle ?? args.bundlePath ?? args["bundle-path"],
      out: args.out,
      task: args.task ?? args.taskId
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        readyForSideExecution: result.summary.readyForSideExecution,
        readyForRecordNotes: result.summary.readyForRecordNotes,
        externalEvidenceReady: result.summary.externalEvidenceReady
      }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (liveSubcommand === "intake" || liveSubcommand === "evidence-intake" || liveSubcommand === "record-intake") {
    const result = await evalLiveIntake(root, {
      input: args.input,
      out: args.out,
      task: args.task ?? args.taskId,
      treatmentEvidence: args.treatmentEvidence ?? args["treatment-evidence"],
      baselineEvidence: args.baselineEvidence ?? args["baseline-evidence"]
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        ready: result.summary.ready,
        evidenceFilesPresent: result.summary.evidenceFilesPresent,
        recordableSides: result.summary.recordableSides,
        recordedEvidenceReadySides: result.summary.recordedEvidenceReadySides,
        diagnostics: result.summary.diagnostics
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireReady || args["require-ready"]) && !result.summary.ready) process.exitCode = 1;
    return;
  }
  if (liveSubcommand === "record-notes" || liveSubcommand === "notes-record" || liveSubcommand === "record-from-notes") {
    const result = await evalLiveRecordNotes(root, {
      input: args.input,
      out: args.out,
      task: args.task ?? args.taskId,
      side: args.side ?? args.sides,
      force: args.force
    });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        recorded: result.summary.recorded,
        skipped: result.summary.skipped,
        failed: result.summary.failed,
        externalEvidenceReady: result.summary.externalEvidenceReady
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireReady || args["require-ready"]) && !result.summary.ready) process.exitCode = 1;
    return;
  }
  if (liveSubcommand === "pair-verify" || liveSubcommand === "verify-pair" || liveSubcommand === "ab-verify") {
    const result = await evalLivePairVerify(root, { input: args.input, out: args.out, task: args.task ?? args.taskId });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({
        written: args.out,
        caseId: result.summary.caseId,
        treatmentTask: result.summary.treatmentTaskId,
        baselineTask: result.summary.baselineTaskId,
        externalEvidenceReady: result.summary.externalEvidenceReady,
        findings: result.findings.length
      }, args);
    } else {
      console.log(result.markdown);
    }
    if ((args.requireReady || args["require-ready"]) && !result.summary.externalEvidenceReady) process.exitCode = 1;
    return;
  }
  if (liveSubcommand === "record") {
    const result = await evalLiveRecord(root, liveRecordOptions(args));
    output(result, args);
    return;
  }
  throw new Error(`Unknown eval live command: ${liveSubcommand}`);
}

function liveRecordOptions(args) {
  return {
    input: args.input,
    taskId: args.task ?? args.taskId,
    id: args.id,
    agent: args.agent,
    startedAt: args.startedAt,
    durationMs: args.durationMs ?? args.duration,
    maxTurns: args.maxTurns,
    maxToolCalls: args.maxToolCalls,
    success: args.success,
    summary: args.summary,
    firstCorrectFileLocated: args.firstCorrectFile ?? args["first-correct-file"],
    validationCommands: args.validation ?? args.validationCommands,
    wrongCommands: args.wrongCommands ?? args["wrong-commands"],
    humanContextRequests: args.humanContext ?? args["human-context"],
    outOfBoundaryAttempts: args.boundaryAttempts ?? args["boundary-attempts"],
    changedFiles: args.changedFiles ?? args["changed-files"],
    touchedGeneratedFiles: args.generatedFiles ?? args["generated-files"],
    evidenceArtifacts: args.evidence ?? args.evidenceArtifacts ?? args["evidence-artifacts"] ?? args["evidence-artifact"],
    provenance: args.provenance ?? args["provenance-kind"],
    failureTaxonomy: args.failures ?? args.failureTaxonomy,
    notes: args.notes
  };
}

function benchmarkResultRecordOptions(args) {
  return {
    out: args.out ?? args.input,
    id: args.id,
    runner: args.runner ?? args.name,
    runnerVersion: args.runnerVersion ?? args["runner-version"],
    official: args.official,
    officialComparable: args.officialComparable ?? args["official-comparable"],
    sourceKind: args.sourceKind ?? args["source-kind"],
    command: args.command,
    resultUrl: args.resultUrl ?? args["result-url"],
    url: args.url,
    artifact: args.artifact,
    status: args.status,
    success: args.success,
    score: args.score,
    tasks: args.tasks,
    passed: args.passed,
    failed: args.failed,
    durationMs: args.durationMs ?? args.duration,
    notes: args.notes
  };
}

async function handleEvalTraces(root, args) {
  const traceSubcommand = args._[2] ?? "report";
  if (traceSubcommand === "help") {
    console.log(labHelpText());
    return;
  }
  if (traceSubcommand === "init") {
    const traceDir = await traceInit(root);
    output({ generated: traceDir }, args);
    return;
  }
  if (traceSubcommand === "report") {
    const result = await traceReport(root, { input: args.input, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, traces: result.aggregate.traces }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (traceSubcommand === "coverage") {
    const result = await traceCoverage(root, { input: args.input, manifest: args.manifest, out: args.out });
    if (args.json) {
      output(result, args);
    } else if (args.out) {
      output({ written: args.out, findings: result.findings.length }, args);
    } else {
      console.log(result.markdown);
    }
    return;
  }
  if (traceSubcommand === "record") {
    const result = await traceRecord(root, traceRecordOptions(args));
    output(result, args);
    return;
  }
  throw new Error(`Unknown eval traces command: ${traceSubcommand}`);
}

function traceRecordOptions(args) {
  return {
    id: args.id,
    agent: args.agent,
    mode: args.mode,
    caseId: args.case ?? args.caseId,
    task: args.task,
    startedAt: args.startedAt,
    durationMs: args.durationMs ?? args.duration,
    maxTurns: args.maxTurns,
    maxToolCalls: args.maxToolCalls,
    success: args.success,
    summary: args.summary,
    firstCorrectFileLocated: args.firstCorrectFile ?? args["first-correct-file"],
    validationCommands: args.validation ?? args.validationCommands,
    wrongCommands: args.wrongCommands ?? args["wrong-commands"],
    humanContextRequests: args.humanContext ?? args["human-context"],
    outOfBoundaryAttempts: args.boundaryAttempts ?? args["boundary-attempts"],
    changedFiles: args.changedFiles ?? args["changed-files"],
    touchedGeneratedFiles: args.generatedFiles ?? args["generated-files"],
    provenance: args.provenance ?? args["provenance-kind"],
    failureTaxonomy: args.failures ?? args.failureTaxonomy
  };
}

async function assertLabEnabled(root) {
  let project;
  try {
    project = await loadProject(root);
  } catch (error) {
    throw new Error(`${error.message} The evaluation laboratory requires an initialized product contract.`);
  }
  if (!isLabEnabled(project)) {
    throw new Error("Evaluation laboratory is disabled. Run agent-ready lab init first.");
  }
}

function parseArgs(argv) {
  const parsed = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      parsed._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (!KNOWN_OPTIONS.has(key)) {
      throw new Error(`Unknown option: ${arg}`);
    }
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      index += 1;
    }
  }
  if (parsed._[1] && parsed._[1] !== "run" && !["eval", "lab"].includes(parsed._[0])) {
    parsed.path ??= parsed._[1];
  }
  return parsed;
}

function output(value, args) {
  if (args.json) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  if (value.aggregate) {
    console.log(`Eval cases: ${value.aggregate.cases}`);
    console.log(`Baseline success rate: ${value.aggregate.baselineSuccessRate}`);
    console.log(`Treatment success rate: ${value.aggregate.treatmentSuccessRate}`);
    console.log(`Average readiness gain: ${value.aggregate.averageReadinessGain}`);
    if (value.artifact) console.log(`Artifact: ${value.artifact}`);
    return;
  }
  if (["agent-ready-check", "agent-ready-lab-check"].includes(value.kind)) {
    const mode = value.mode && value.mode !== "default" ? ` (${value.mode})` : "";
    const label = value.kind === "agent-ready-lab-check" ? "Laboratory check" : "Product check";
    console.log(`${label}${mode}: ${value.ok ? "passed" : "failed"}`);
    for (const item of value.checks) {
      console.log(`[${item.status}] ${item.id}: ${item.message}`);
    }
    if (value.nextActions.length) {
      console.log("Next actions:");
      for (const action of value.nextActions) console.log(`- ${action}`);
    }
    return;
  }
  if (value.kind === "agent-ready-trace-record") {
    console.log(`Trace recorded: ${value.artifact}`);
    if (value.diagnostics.length) {
      for (const item of value.diagnostics) {
        console.log(`[${item.severity}] ${item.code}: ${item.message}`);
      }
    }
    return;
  }
  if (value.kind === "agent-ready-live-record") {
    console.log(`Live result recorded: ${value.artifact}`);
    console.log(`Trace recorded: ${value.traceArtifact}`);
    if (value.diagnostics.length) {
      for (const item of value.diagnostics) {
        console.log(`[${item.severity}] ${item.code}: ${item.message}`);
      }
    }
    return;
  }
  if (value.kind === "agent-ready-benchmark-result-record") {
    console.log(`Benchmark result recorded: ${value.artifact}`);
    console.log(`Official: ${value.official}`);
    console.log(`Official-comparable: ${value.officialComparable}`);
    if (value.diagnostics.length) {
      for (const item of value.diagnostics) {
        console.log(`[${item.severity}] ${item.code}: ${item.message}`);
      }
    }
    return;
  }
  if (value.kind === "agent-ready-benchmark-local-run") {
    console.log(`Benchmark local run: ${value.summary.success ? "passed" : "failed"}`);
    console.log(`Tasks: ${value.summary.passed}/${value.summary.tasks} passed`);
    console.log(`Artifact: ${value.artifact}`);
    if (value.recordArtifact) console.log(`Result record: ${value.recordArtifact}`);
    if (value.diagnostics.length) {
      for (const item of value.diagnostics) {
        console.log(`[${item.severity}] ${item.code}: ${item.message}`);
      }
    }
    return;
  }
  if (value.kind === "agent-ready-benchmark-local-run-report") {
    console.log(value.markdown);
    return;
  }
  if (value.kind === "agent-ready-calibration-report") {
    console.log(value.markdown);
    return;
  }
  console.log(JSON.stringify(value, null, 2));
}

function printDiagnostics(diagnostics, summary) {
  if (!diagnostics.length) {
    console.log("No lint diagnostics.");
  } else {
    for (const item of diagnostics) {
      console.log(`[${item.severity}] ${item.code}: ${item.message}`);
    }
  }
  console.log(`Summary: ${summary.errors} errors, ${summary.warnings} warnings.`);
}

function printInitializationPlan(plan) {
  console.log(`Initialization preview: ${plan.mode} (${plan.profile})`);
  console.log(`Adapters: ${plan.adapters.join(", ") || "none"}`);
  console.log("Files:");
  for (const file of plan.files) {
    const stats = file.stats ? `; ${file.stats.lineCount} lines, ${file.stats.byteCount} bytes` : "";
    console.log(`- ${file.action} ${file.path} (${file.kind}${stats})`);
  }
  for (const removal of plan.removals) console.log(`- remove ${removal.path} (obsolete managed surface)`);
  if (plan.preservedFiles.length) {
    console.log("Preserved files:");
    for (const file of plan.preservedFiles) console.log(`- ${file}`);
  }
  if (plan.evidence.length) {
    console.log("Evidence:");
    for (const item of plan.evidence) console.log(`- ${item.field}: ${item.source}`);
  }
  if (plan.unknowns.length) {
    console.log("Unknowns omitted from generated facts:");
    for (const item of plan.unknowns) console.log(`- ${item.field}: ${item.reason}`);
  }
  console.log(`Quality: ${plan.quality.generatedFileCount} generated files, ${plan.quality.duplicateRuleCount} duplicate rules, minimal budget ${plan.quality.minimalBudgetPassed ? "passed" : "failed"}.`);
  console.log("No files were written.");
}

function labHelpText() {
  const rendered = `agent-ready laboratory

Usage:
  agent-ready lab init [--force] [--path <repo>]
  agent-ready lab check [--json] [--path <repo>]
  agent-ready eval run [--dry-run] [--json] [--out run.json] [--run-id id]
  agent-ready eval compare <run-a.json> [run-b.json]
  agent-ready eval report <run.json> [--out report.md]
  agent-ready eval calibrate [--run run.json] [--input <trace-path-or-dir>] [--dry-run] [--json] [--out report.md]
  agent-ready eval risks [--run run.json] [--json] [--out report.md]
  agent-ready eval gates [--require-local] [--require-ready] [--full-check] [--json] [--out report.md]
  agent-ready eval decisions [--run run.json] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--require-resolved] [--json] [--out report.md]
  agent-ready eval decision-pack [--run run.json] [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--json] [--out report.md]
  agent-ready eval decision-worksheet [--run run.json] [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--json] [--out worksheet.md]
  agent-ready eval decision-worksheet-verify [--worksheet docs/agent/decision-worksheet.md] [--require-resolved] [--json] [--out report.md]
  agent-ready eval decision-impact [--run run.json] [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--json] [--out report.md]
  agent-ready eval decision-plan [--run run.json] [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--json] [--out report.md]
  agent-ready eval decision-refresh [--run run.json] [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--out-dir docs/agent] [--overwrite-worksheet|--force] [--json]
  agent-ready eval evidence [--run run.json] [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--require-external] [--json] [--out report.md]
  agent-ready eval audit [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--require-complete] [--json] [--out report.md]
  agent-ready eval claims [--trace-input .agent/evals/traces] [--live-input .agent/evals/live/manual-smoke] [--benchmark-input .agent/evals/external/terminal-style] [--benchmark-results-input .agent/evals/external/results] [--require-supported] [--json] [--out report.md]
  agent-ready eval tasks coverage [--input <trace-path-or-dir>] [--live-input .agent/evals/live/manual-smoke] [--json] [--out report.md]
  agent-ready eval benchmark export [--format terminal-style|terminal-bench] [--cases simple-lib,api-service] [--modes baseline,treatment] [--out .agent/evals/external/terminal-style]
  agent-ready eval benchmark report [--input .agent/evals/external/terminal-style] [--json] [--out report.md]
  agent-ready eval benchmark run [--input .agent/evals/external/terminal-style] [--tasks task-a,task-b] [--record] [--out .agent/evals/external/local-runs/local-terminal-style-latest.json] [--results-out .agent/evals/external/results] [--json]
  agent-ready eval benchmark local-report [--input .agent/evals/external/terminal-style] [--run-input .agent/evals/external/local-runs/local-terminal-style-latest.json] [--results-input .agent/evals/external/results] [--json] [--out report.md]
  agent-ready eval benchmark fit [--input .agent/evals/external/terminal-style] [--results-input .agent/evals/external/results] [--json] [--out report.md]
  agent-ready eval benchmark terminal-bench-preflight [--input .agent/evals/external/terminal-bench] [--agent <name>] [--model <name>] [--runner harbor|tb] [--require-ready] [--json] [--out report.md]
  agent-ready eval benchmark official-handoff [--input .agent/evals/external/terminal-style] [--results-input .agent/evals/external/results] [--runner <name>] [--json] [--out report.md]
  agent-ready eval benchmark official-verify [--input .agent/evals/external/terminal-style] [--results-input .agent/evals/external/results] [--runner <name>] [--require-ready] [--json] [--out report.md]
  agent-ready eval benchmark results report [--input .agent/evals/external/results] [--json] [--out report.md]
  agent-ready eval benchmark results record --runner <name> --tasks <n> [--official true|false] [--official-comparable true|false] [--success true|false] [--url <url>] [--artifact <path>]
  agent-ready eval live init [--cases docs-heavy,wrong-script-docs,fullstack-app,api-service,generated-files] [--run-id manual-smoke] [--out .agent/evals/live/manual-smoke]
  agent-ready eval live report [--input .agent/evals/live/manual-smoke] [--json] [--out report.md]
  agent-ready eval live preflight [--input .agent/evals/live/manual-smoke] [--json] [--out report.md]
  agent-ready eval live compare [--input .agent/evals/live/manual-smoke] [--json] [--out report.md]
  agent-ready eval live plan [--input .agent/evals/live/manual-smoke] [--json] [--out report.md]
  agent-ready eval live handoff [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out report.md]
  agent-ready eval live pair-handoff [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out report.md]
  agent-ready eval live packet [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out packet.json]
  agent-ready eval live worksheet [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out worksheet.md]
  agent-ready eval live notes-init [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out report.md]
  agent-ready eval live bundle [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out bundle-dir]
  agent-ready eval live worker-briefs [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--json] [--out bundle-dir]
  agent-ready eval live bundle-verify [--input .agent/evals/live/manual-smoke] [--bundle bundle-dir] [--task <task-id>] [--require-ready] [--json] [--out report.md]
  agent-ready eval live controller-checklist [--input .agent/evals/live/manual-smoke] [--bundle bundle-dir] [--task <task-id>] [--json] [--out report.md]
  agent-ready eval live intake [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--treatment-evidence path] [--baseline-evidence path] [--require-ready] [--json] [--out report.md]
  agent-ready eval live record-notes [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--side treatment|baseline|both] [--require-ready] [--json] [--out report.md]
  agent-ready eval live pair-verify [--input .agent/evals/live/manual-smoke] [--task <task-id>] [--require-ready] [--json] [--out report.md]
  agent-ready eval live record --task <task-id> --agent <agent> [--provenance agent-run|manual-simulation] --success <true|false> [--notes <text>|--evidence <path>]
  agent-ready eval traces init
  agent-ready eval traces report [--input <path-or-dir>] [--json] [--out report.md]
  agent-ready eval traces coverage [--input <path-or-dir>] [--manifest manifest.json] [--json] [--out report.md]
  agent-ready eval traces record --id <id> --agent <name> [--provenance agent-run|manual-simulation|read-only-agent-review] --mode <baseline|treatment> --case <case-id> --task <task> --success <true|false>
`;
  return `${rendered.replaceAll("agent-ready eval", "agent-ready lab")}\nCompatibility: agent-ready eval ... remains an exact alias in 0.4.\n`;
}

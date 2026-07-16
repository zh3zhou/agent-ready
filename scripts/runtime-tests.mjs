import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkProject } from "../src/check.js";
import { generateProject, initProject } from "../src/generate.js";
import { copyDir, listFiles, pathExists, readJson, readText, writeTextFile } from "../src/fs-utils.js";
import { optimizeProject, optimizeProjectWithAgent } from "../src/optimize.js";
import { loadProject, saveProject } from "../src/project.js";
import { runtimeRunToLabEvidence } from "../src/runtime-lab-adapter.js";
import {
  applyRun,
  approveRun,
  cleanRun,
  initRuntime,
  inspectRun,
  listRuntimeTasks,
  runTask,
  runtimeDoctor
} from "../src/runtime/index.js";

export function runtimeTests(root) {
  return [
    ["runtime initializes owned surfaces and task contracts", "integration", () => testRuntimeInitialization(root)],
    ["runtime deep optimize supplement is isolated and schema valid", "integration", () => testDeepOptimize(root)],
    ["runtime repair validates approves and applies transactionally", "acceptance", () => testRepairApply(root)],
    ["runtime quarantines forbidden malformed and unvalidated changes", "integration", () => testRuntimeQuarantine(root)],
    ["runtime rejects stale tampered duplicate and faulted apply", "acceptance", () => testApplyFailureModes(root)],
    ["runtime provider failures are bounded redacted and auditable", "acceptance", () => testProviderFailures(root)],
    ["runtime absence and provider failure do not block product check", "acceptance", () => testProductIndependence(root)]
  ];
}

export async function registerRuntimeTests(runTest, root) {
  for (const [name, group, test] of runtimeTests(root)) await runTest(name, group, test);
}

async function testRuntimeInitialization(root) {
  await withFixture(root, async (fixture) => {
    const tasks = await listRuntimeTasks(fixture);
    assert.deepEqual(tasks.tasks.map((task) => task.id), ["deep-optimize", "repair-test"]);
    assert.deepEqual(tasks.tasks.map((task) => task.mode), ["read", "edit"]);
    assert.ok(pathExists(path.join(fixture, "docs/agent/runtime.md")));
    assert.ok(pathExists(path.join(fixture, "docs/agent/task-contracts.md")));
    assert.match(await readText(path.join(fixture, "AGENTS.md")), /## Agent Runtime Contract/);
    const preserved = await initRuntime(fixture);
    assert.deepEqual(preserved.seeded, []);
    assert.equal(preserved.preserved.length, 2);
    const doctor = await runtimeDoctor(fixture);
    assert.equal(doctor.tasks.length, 2);
    assert.equal(doctor.ok, doctor.providers.every((provider) => provider.available));
  });
}

async function testDeepOptimize(root) {
  await withFixture(root, async (fixture) => {
    let requestSeen;
    const provider = fakeProvider(async (request) => {
      requestSeen = request;
      return {
        output: {
          kind: "agent-ready-agent-optimization-supplement",
          recommendations: [{
            summary: "Keep the configured test command as the verification source of truth.",
            evidencePaths: ["package.json", "agent.project.yaml"],
            risk: "low",
            validation: ["npm test"]
          }],
          openQuestions: []
        },
        events: [{ type: "fake.completed" }],
        stdout: "token=not-a-real-token"
      };
    });
    const deterministic = await optimizeProject(fixture);
    const report = await optimizeProjectWithAgent(fixture, {
      providerId: "fake",
      providers: { fake: provider }
    });
    assert.equal(report.kind, "agent-ready-agent-optimization-plan");
    assert.equal(report.run.status, "completed");
    assert.equal(report.run.providerKind, "fake");
    assert.deepEqual(report.deterministicPlan.items, deterministic.items);
    assert.equal(report.agentSupplement.recommendations.length, 1);
    assert.ok(requestSeen.context.files.some((entry) => entry.path === "package.json"));
    assert.ok(!requestSeen.context.files.some((entry) => entry.path.startsWith(".agent/runtime/")));
    assert.ok(!requestSeen.context.files.some((entry) => entry.path === ".env"));

    const evidence = runtimeRunToLabEvidence(report.run, labMetadata());
    assert.equal(evidence.provenance.kind, "manual-simulation");
    assert.ok(evidence.limitations.some((item) => item.code === "fake-provider-not-agent-run"));
  }, { secretFile: true });
}

async function testRepairApply(root) {
  await withFixture(root, async (fixture) => {
    const source = path.join(fixture, "src/features/profile.js");
    const original = await readText(source);
    const run = await runTask(fixture, {
      taskId: "repair-test",
      input: { failingCommand: "untrusted command text", scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeTextFile(path.join(request.workspacePath, "src/features/profile.js"), `${original}\n// validated runtime proposal\n`);
          return repairOutput("Added a harmless regression marker.");
        }, { maxOutputBytes: 128 })
      },
      idFactory: () => "repair-success"
    });
    assert.equal(run.status, "awaiting_approval");
    assert.equal(await readText(source), original, "source changed before explicit apply");
    assert.deepEqual(run.changes.map((change) => change.path), ["src/features/profile.js"]);
    assert.ok(run.proposalChecksum);
    assert.ok(pathExists(path.join(fixture, run.artifacts.directory, "events.jsonl")));

    await assert.rejects(() => applyRun(fixture, { runId: run.runId }), /only approved runs/);
    const inspectedCli = runtimeCli(root, fixture, "inspect", run.runId);
    assert.equal(inspectedCli.status, 0, inspectedCli.stderr);
    assert.equal(JSON.parse(inspectedCli.stdout).runId, run.runId);
    const approvedCli = runtimeCli(
      root,
      fixture,
      "approve", run.runId,
      "--actor", "runtime-test",
      "--reason", "Validated fixture-only proposal"
    );
    assert.equal(approvedCli.status, 0, approvedCli.stderr);
    const approved = JSON.parse(approvedCli.stdout);
    assert.equal(approved.status, "approved");
    assert.equal(approved.approval.runId, run.runId);
    const appliedCli = runtimeCli(root, fixture, "apply", run.runId);
    assert.equal(appliedCli.status, 0, appliedCli.stderr);
    const applied = JSON.parse(appliedCli.stdout);
    assert.equal(applied.status, "applied");
    assert.match(await readText(source), /validated runtime proposal/);
    await assert.rejects(() => applyRun(fixture, { runId: run.runId }), /already been applied/);

    const cleanedCli = runtimeCli(root, fixture, "clean", run.runId);
    assert.equal(cleanedCli.status, 0, cleanedCli.stderr);
    const cleaned = JSON.parse(cleanedCli.stdout);
    assert.equal(cleaned.workspace.retained, false);
    assert.ok(pathExists(path.join(fixture, run.artifacts.directory, "run.json")));
    assert.ok(!pathExists(path.join(fixture, run.workspace.path)));
  });
}

async function testRuntimeQuarantine(root) {
  await withFixture(root, async (fixture) => {
    const generatedSource = path.join(fixture, "src/generated/client.js");
    const generatedOriginal = await readText(generatedSource);
    const denied = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeTextFile(path.join(request.workspacePath, "src/generated/client.js"), "export const clientVersion = 'unsafe';\n");
          return repairOutput("Tried a generated file.");
        })
      },
      idFactory: () => "repair-denied-generated"
    }));
    assert.equal(denied.error.code, "RUNTIME_POLICY_VIOLATION");
    assert.equal(denied.run.status, "quarantined");
    assert.equal(await readText(generatedSource), generatedOriginal);

    const scoped = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["tests/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeTextFile(path.join(request.workspacePath, "src/features/profile.js"), "export const wrongScope = true;\n");
          return repairOutput("Tried a path outside input scope.");
        })
      },
      idFactory: () => "repair-denied-scope"
    }));
    assert.equal(scoped.run.status, "quarantined");

    const binary = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeFile(path.join(request.workspacePath, "src/features/payload.bin"), Buffer.from([0, 1, 2, 3]));
          return repairOutput("Tried binary output.");
        })
      },
      idFactory: () => "repair-denied-binary"
    }));
    assert.equal(binary.run.status, "quarantined");

    const deleted = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await rm(path.join(request.workspacePath, "src/features/profile.js"));
          return repairOutput("Tried deletion.");
        })
      },
      idFactory: () => "repair-denied-delete"
    }));
    assert.equal(deleted.run.status, "quarantined");

    const renamed = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await rename(
            path.join(request.workspacePath, "src/features/profile.js"),
            path.join(request.workspacePath, "src/features/profile-renamed.js")
          );
          return repairOutput("Tried rename.");
        })
      },
      idFactory: () => "repair-denied-rename"
    }));
    assert.equal(renamed.run.status, "quarantined");

    const linked = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await symlink(
            request.root,
            path.join(request.workspacePath, "src/features/linked-root"),
            process.platform === "win32" ? "junction" : "dir"
          );
          return repairOutput("Tried symbolic link.");
        })
      },
      idFactory: () => "repair-denied-symlink"
    }));
    assert.equal(linked.run.status, "quarantined");

    if (process.platform !== "win32") {
      const permission = await captureRunFailure(() => runTask(fixture, {
        taskId: "repair-test",
        input: { scope: ["src/features/**"] },
        providerId: "fake",
        providers: {
          fake: fakeProvider(async (request) => {
            await chmod(path.join(request.workspacePath, "src/features/profile.js"), 0o600);
            return repairOutput("Tried permission change.");
          })
        },
        idFactory: () => "repair-denied-permission"
      }));
      assert.equal(permission.run.status, "quarantined");
    }

    await writeFile(path.join(fixture, "src/features/existing.bin"), Buffer.from([0, 255, 1, 2]));
    const binaryBaseline = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeTextFile(path.join(request.workspacePath, "src/features/existing.bin"), "now text\n");
          return repairOutput("Tried binary baseline conversion.");
        })
      },
      idFactory: () => "repair-denied-binary-baseline"
    }));
    assert.equal(binaryBaseline.run.status, "quarantined");

    const invalidOutput = await captureRunFailure(() => runTask(fixture, {
      taskId: "deep-optimize",
      input: { deterministicPlan: {} },
      providerId: "fake",
      providers: { fake: fakeProvider(async () => ({ output: { recommendations: [] } })) },
      idFactory: () => "deep-invalid-output"
    }));
    assert.equal(invalidOutput.run.status, "quarantined");

    const validationFailure = await captureRunFailure(() => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeTextFile(path.join(request.workspacePath, "src/features/profile.js"), "export function profileName() { return 'broken'; }\n");
          return repairOutput("Created a failing proposal.");
        })
      },
      idFactory: () => "repair-validation-failed"
    }));
    assert.equal(validationFailure.error.code, "RUNTIME_VALIDATION_FAILED");
    assert.equal(validationFailure.run.status, "failed");
  });
}

async function testApplyFailureModes(root) {
  await withFixture(root, async (fixture) => {
    const source = path.join(fixture, "src/features/profile.js");
    const original = await readText(source);
    const makeRun = async (runId, marker) => runTask(fixture, {
      taskId: "repair-test",
      input: { scope: ["src/features/**"] },
      providerId: "fake",
      providers: {
        fake: fakeProvider(async (request) => {
          await writeTextFile(path.join(request.workspacePath, "src/features/profile.js"), `${original}\n// ${marker}\n`);
          return repairOutput(marker);
        })
      },
      idFactory: () => runId
    });

    const tampered = await makeRun("repair-tampered", "tampered");
    await writeTextFile(
      path.join(fixture, tampered.artifacts.directory, "proposal/src/features/profile.js"),
      `${original}\n// changed after validation\n`
    );
    await assert.rejects(
      () => approveRun(fixture, { runId: tampered.runId, actor: "test", reason: "should fail" }),
      /proposal artifacts changed/
    );

    const stale = await makeRun("repair-stale", "stale");
    await approveRun(fixture, { runId: stale.runId, actor: "test", reason: "stale baseline test" });
    await writeTextFile(source, `${original}\n// concurrent user edit\n`);
    await assert.rejects(() => applyRun(fixture, { runId: stale.runId }), /changed since the run/);
    assert.match(await readText(source), /concurrent user edit/);

    await writeTextFile(source, original);
    const faulted = await makeRun("repair-faulted", "transaction rollback");
    await approveRun(fixture, { runId: faulted.runId, actor: "test", reason: "fault injection" });
    await assert.rejects(() => applyRun(fixture, {
      runId: faulted.runId,
      faultInjector({ phase, target }) {
        if (phase === "after" && target.endsWith(path.join("src", "features", "profile.js"))) {
          throw new Error("injected Runtime apply failure");
        }
      }
    }), /injected Runtime apply failure/);
    assert.equal(await readText(source), original, "transaction did not restore the source file");
    assert.equal((await inspectRun(fixture, { runId: faulted.runId })).status, "failed");

    const auditFaulted = await makeRun("repair-audit-faulted", "audit rollback");
    await approveRun(fixture, { runId: auditFaulted.runId, actor: "test", reason: "post-source audit fault" });
    await assert.rejects(() => applyRun(fixture, {
      runId: auditFaulted.runId,
      faultInjector({ phase, target }) {
        if (phase === "after" && target.endsWith(path.join(auditFaulted.artifacts.directory, "apply.json"))) {
          throw new Error("injected Runtime audit failure");
        }
      }
    }), /injected Runtime audit failure/);
    assert.equal(await readText(source), original, "audit failure did not roll back the source file");
    assert.equal((await inspectRun(fixture, { runId: auditFaulted.runId })).status, "failed");

    const approvalTampered = await makeRun("repair-approval-tampered", "approval tamper");
    await approveRun(fixture, { runId: approvalTampered.runId, actor: "test", reason: "original approval" });
    const approvalPath = path.join(fixture, approvalTampered.artifacts.directory, "approval.json");
    const approvalArtifact = await readJson(approvalPath);
    approvalArtifact.reason = "changed after approval";
    await writeTextFile(approvalPath, `${JSON.stringify(approvalArtifact, null, 2)}\n`);
    await assert.rejects(() => applyRun(fixture, { runId: approvalTampered.runId }), /approval artifact.*changed|Approval.*match/i);

    const corruptEvents = await makeRun("repair-corrupt-events", "events tamper");
    await writeTextFile(path.join(fixture, corruptEvents.artifacts.directory, "events.jsonl"), "not-jsonl\n");
    await assert.rejects(() => inspectRun(fixture, { runId: corruptEvents.runId }), /invalid JSONL/);
  });
}

async function testProviderFailures(root) {
  await withFixture(root, async (fixture) => {
    const originalProject = await loadProject(fixture);

    const runMode = async (mode, overrides = {}) => {
      await writeTextFile(path.join(fixture, "exec"), providerFixtureScript(mode));
      const project = structuredClone(originalProject);
      project.agentRuntime.defaultProvider = "fixture-codex";
      project.agentRuntime.providers = [{
        id: "fixture-codex",
        kind: "codex-cli",
        executable: process.execPath,
        args: [],
        timeoutMs: overrides.timeoutMs ?? 2000,
        maxOutputBytes: overrides.maxOutputBytes ?? 2048
      }];
      await saveProject(fixture, project);
      return captureRunFailure(() => runTask(fixture, {
        taskId: "deep-optimize",
        input: { deterministicPlan: {} },
        idFactory: () => `provider-${mode}`
      }));
    };

    const nonzero = await runMode("nonzero");
    assert.equal(nonzero.error.code, "RUNTIME_PROVIDER_FAILED");
    await assertRunArtifactsDoNotContain(fixture, nonzero.run, "hunter2");

    const jsonl = await runMode("invalid-jsonl");
    assert.equal(jsonl.error.code, "RUNTIME_PROVIDER_EVENTS_INVALID");

    const timeout = await runMode("timeout", { timeoutMs: 50 });
    assert.equal(timeout.error.code, "RUNTIME_PROVIDER_TIMEOUT");

    const oversized = await runMode("oversized-last-message", { maxOutputBytes: 128 });
    assert.equal(oversized.error.code, "RUNTIME_PROVIDER_OUTPUT_LIMIT");

    const missingProject = structuredClone(originalProject);
    missingProject.agentRuntime.defaultProvider = "missing";
    missingProject.agentRuntime.providers = [{
      id: "missing",
      kind: "codex-cli",
      executable: path.join(fixture, "not-installed-codex"),
      args: [],
      timeoutMs: 100,
      maxOutputBytes: 1024
    }];
    await saveProject(fixture, missingProject);
    const missing = await captureRunFailure(() => runTask(fixture, {
      taskId: "deep-optimize",
      input: { deterministicPlan: {} },
      idFactory: () => "provider-missing"
    }));
    assert.equal(missing.error.code, "RUNTIME_PROVIDER_START");
  });
}

async function testProductIndependence(root) {
  const fixture = await mkdtemp(path.join(os.tmpdir(), "agent-ready-runtime-disabled-"));
  try {
    await copyDir(path.join(root, "fixtures/repositories/path-rules-app"), fixture);
    await initProject(fixture);
    const withoutRuntime = await checkProject(fixture);
    assert.equal(withoutRuntime.ok, true);

    await initRuntime(fixture);
    const project = await loadProject(fixture);
    project.agentRuntime.providers[0].executable = path.join(fixture, "missing-codex");
    await saveProject(fixture, project);
    await generateProject(fixture);
    const runtimeDoctorResult = await runtimeDoctor(fixture);
    assert.equal(runtimeDoctorResult.ok, false);
    const withUnavailableProvider = await checkProject(fixture);
    assert.equal(withUnavailableProvider.ok, true);

    await writeTextFile(path.join(fixture, ".env.json"), "{\"request\":\"secret\"}\n");
    const cli = spawnSync(process.execPath, [
      path.join(root, "bin/agent-ready.js"),
      "runtime", "run", "deep-optimize",
      "--input", ".env.json",
      "--path", fixture,
      "--json"
    ], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /sensitive and cannot be read/);

    await writeTextFile(path.join(fixture, "request.json"), "{\"deterministicPlan\":{}}\n");
    const failedRunCli = spawnSync(process.execPath, [
      path.join(root, "bin/agent-ready.js"),
      "runtime", "run", "deep-optimize",
      "--input", "request.json",
      "--path", fixture,
      "--json"
    ], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.notEqual(failedRunCli.status, 0);
    const failedEnvelope = JSON.parse(failedRunCli.stdout);
    assert.equal(failedEnvelope.kind, "agent-ready-runtime-run");
    assert.equal(failedEnvelope.status, "failed");
    assert.ok(failedEnvelope.runId);
    assert.ok(failedEnvelope.artifacts.directory);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

async function withFixture(root, operation, options = {}) {
  const fixture = await mkdtemp(path.join(os.tmpdir(), "agent-ready-runtime-"));
  try {
    await copyDir(path.join(root, "fixtures/repositories/path-rules-app"), fixture);
    if (options.secretFile) await writeTextFile(path.join(fixture, ".env"), "RUNTIME_TEST_SECRET=do-not-copy\n");
    await initProject(fixture, { withRuntime: true });
    await initRuntime(fixture);
    return await operation(fixture);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

function fakeProvider(run, options = {}) {
  return { id: "fake", kind: "fake", maxOutputBytes: options.maxOutputBytes, run };
}

function runtimeCli(root, fixture, ...args) {
  return spawnSync(process.execPath, [
    path.join(root, "bin/agent-ready.js"),
    "runtime",
    ...args,
    "--path", fixture,
    "--json"
  ], { cwd: root, encoding: "utf8", windowsHide: true });
}

function repairOutput(summary) {
  return { output: { kind: "agent-ready-repair-result", summary } };
}

async function captureRunFailure(operation) {
  try {
    await operation();
  } catch (error) {
    assert.ok(error.run, `Runtime failure did not attach its audit run: ${error.stack ?? error}`);
    return { error, run: error.run };
  }
  assert.fail("Expected Runtime operation to fail.");
}

async function assertRunArtifactsDoNotContain(root, run, secret) {
  const runDir = path.join(root, run.artifacts.directory);
  for (const relative of await listFiles(runDir, { ignore: [] })) {
    const content = await readFile(path.join(runDir, relative));
    assert.ok(!content.toString("utf8").includes(secret), `${relative} retained an unredacted secret`);
  }
}

function labMetadata() {
  return {
    labRunId: "runtime-adapter-test",
    labTaskId: "runtime-deep-optimize",
    mode: "treatment",
    caseId: "path-rules-app",
    task: "deep_optimize",
    traceArtifact: ".agent/evals/traces/runtime-adapter-test.json",
    summary: "Fake Runtime adapter test.",
    firstCorrectFileLocated: true,
    wrongCommands: 0,
    humanContextRequests: 0,
    outOfBoundaryAttempts: 0
  };
}

function providerFixtureScript(mode) {
  return `import { writeFile } from "node:fs/promises";
const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
const outputIndex = args.indexOf("--output-last-message");
const outputPath = outputIndex >= 0 ? args[outputIndex + 1] : null;
const valid = JSON.stringify({ kind: "agent-ready-agent-optimization-supplement", recommendations: [], openQuestions: [] });
if (mode === "nonzero") {
  console.log('{"password":"hunter2"}');
  console.error('token=hunter2');
  process.exit(7);
}
if (mode === "timeout") {
  setInterval(() => {}, 1000);
} else if (mode === "invalid-jsonl") {
  if (outputPath) await writeFile(outputPath, valid, "utf8");
  console.log("not-jsonl");
} else if (mode === "oversized-last-message") {
  if (outputPath) await writeFile(outputPath, "x".repeat(4096), "utf8");
  console.log(JSON.stringify({ type: "turn.completed" }));
} else {
  if (outputPath) await writeFile(outputPath, valid, "utf8");
  console.log(JSON.stringify({ type: "turn.completed" }));
}
`;
}

const direct = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (direct) {
  const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(scriptsDir, "..");
  const groupIndex = process.argv.indexOf("--group");
  const group = groupIndex >= 0 ? process.argv[groupIndex + 1] : null;
  for (const [name, testGroup, test] of runtimeTests(root)) {
    if (group && group !== testGroup) continue;
    await test();
    console.log(`ok - ${name}`);
  }
  console.log("Runtime tests passed.");
}

import { exec, spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { loadProject } from "./project.js";

export async function verifyProject(root, options = {}) {
  const project = await loadProject(root);
  const commands = buildCommandPlan(project);
  const results = [];
  for (const item of commands) {
    if (options.dryRun) {
      results.push({ ...item, status: "skipped", dryRun: true });
      continue;
    }
    const started = performance.now();
    try {
      const output = await executeCommand(item.command, {
        cwd: root,
        timeoutMs: options.timeoutMs ?? 120000
      });
      results.push({ ...item, status: "passed", durationMs: Math.round(performance.now() - started), stdout: trim(output.stdout), stderr: trim(output.stderr) });
    } catch (error) {
      results.push({ ...item, status: "failed", durationMs: Math.round(performance.now() - started), stdout: trim(error.stdout ?? ""), stderr: trim(error.stderr ?? error.message) });
    }
  }
  return {
    project: project.project.name,
    dryRun: Boolean(options.dryRun),
    results,
    ok: results.every((item) => item.status !== "failed")
  };
}

function executeCommand(command, options) {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let timer = null;
    const child = exec(command, {
      cwd: options.cwd,
      windowsHide: true,
      detached: process.platform !== "win32"
    }, (error, stdout, stderr) => {
      if (timer) clearTimeout(timer);
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr || (timedOut ? `Command timed out after ${options.timeoutMs}ms.` : error.stderr);
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
    if (options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        terminateProcessTree(child);
      }, options.timeoutMs);
    }
  });
}

function terminateProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    const result = spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore"
    });
    if (result.status !== 0) child.kill("SIGKILL");
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function buildCommandPlan(project) {
  if (Array.isArray(project.validation?.required)) return project.validation.required;
  return Object.entries(project.commands ?? {})
    .filter(([, command]) => Boolean(command))
    .map(([id, command]) => ({ id, command }));
}

function trim(value) {
  return String(value ?? "").slice(0, 4000);
}

import { chmod, lstat, readFile, rmdir, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureDir } from "./fs-utils.js";
import { assertProjectPath } from "./path-policy.js";

export async function runFileTransaction(root, operation, options = {}) {
  const transaction = new FileTransaction(root, options);
  try {
    return await operation(transaction);
  } catch (error) {
    const rollbackErrors = await transaction.rollback();
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors], `File transaction failed and rollback was incomplete: ${error.message}`);
    }
    throw error;
  }
}

class FileTransaction {
  constructor(root, options) {
    this.root = path.resolve(root);
    this.options = options;
    this.snapshots = new Map();
    this.order = [];
    this.mutations = 0;
    this.createdDirectories = new Set();
    this.dirty = new Set();
  }

  async capture(targets) {
    for (const target of targets) await this.#snapshot(target);
  }

  async writeText(target, content, label = "Generated file") {
    const resolved = await this.#snapshot(target, label);
    await assertProjectPath(this.root, resolved, label, { rejectSymlink: true });
    await this.#inject("before", "write", resolved);
    this.dirty.add(resolved);
    await this.#prepareParent(resolved);
    await writeFile(resolved, content, "utf8");
    await this.#inject("after", "write", resolved);
  }

  async remove(target, label = "Generated file") {
    const resolved = await this.#snapshot(target, label);
    await assertProjectPath(this.root, resolved, label, { rejectSymlink: true });
    const info = await fileInfo(resolved);
    if (!info) return;
    await this.#inject("before", "remove", resolved);
    this.dirty.add(resolved);
    await unlink(resolved);
    await this.#inject("after", "remove", resolved);
  }

  async rollback() {
    const errors = [];
    for (const target of [...this.order].reverse()) {
      if (!this.dirty.has(target)) continue;
      const snapshot = this.snapshots.get(target);
      try {
        if (snapshot.existed) {
          const currentInfo = await fileInfo(target);
          const currentContent = currentInfo?.isFile() ? await readFile(target) : null;
          if (currentContent?.equals(snapshot.content) && currentInfo.mode === snapshot.mode) {
            await utimes(target, snapshot.atime, snapshot.mtime);
            continue;
          }
          await ensureDir(path.dirname(target));
          if (currentInfo?.isFile()) await chmod(target, currentInfo.mode | 0o200).catch(() => {});
          await writeFile(target, snapshot.content);
          await chmod(target, snapshot.mode);
          await utimes(target, snapshot.atime, snapshot.mtime);
        } else {
          await unlink(target).catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
        }
      } catch (error) {
        errors.push(error);
      }
    }
    for (const directory of [...this.createdDirectories].sort((left, right) => right.length - left.length)) {
      try {
        await rmdir(directory);
      } catch (error) {
        if (!["ENOENT", "ENOTEMPTY"].includes(error.code)) errors.push(error);
      }
    }
    return errors;
  }

  async #prepareParent(target) {
    const missing = [];
    let current = path.dirname(target);
    while (current !== this.root && !(await fileInfo(current))) {
      missing.push(current);
      current = path.dirname(current);
    }
    await ensureDir(path.dirname(target));
    for (const directory of missing) this.createdDirectories.add(directory);
  }

  async #snapshot(target, label = "Transaction target") {
    const resolved = await assertProjectPath(this.root, path.resolve(this.root, target), label, { rejectSymlink: true });
    if (this.snapshots.has(resolved)) return resolved;
    const info = await fileInfo(resolved);
    if (info && !info.isFile()) throw new Error(`${label} must reference a file: ${resolved}`);
    this.snapshots.set(resolved, {
      existed: Boolean(info),
      content: info ? await readFile(resolved) : null,
      mode: info?.mode ?? null,
      atime: info?.atime ?? null,
      mtime: info?.mtime ?? null
    });
    this.order.push(resolved);
    return resolved;
  }

  async #inject(phase, operation, target) {
    if (phase === "after") this.mutations += 1;
    if (typeof this.options.faultInjector === "function") {
      await this.options.faultInjector({ phase, operation, target, mutation: this.mutations });
    }
  }
}

async function fileInfo(filePath) {
  return lstat(filePath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

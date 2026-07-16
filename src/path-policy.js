import path from "node:path";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { readJson, removeDir } from "./fs-utils.js";

export function assertPathInside(base, target, label, options = {}) {
  const resolvedBase = path.resolve(base);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedBase, resolvedTarget);
  const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (outside || (!options.allowBase && !relative)) {
    throw new Error(`${label} must stay inside the project root and cannot be the project root.`);
  }
  return resolvedTarget;
}

export function assertSafePathSegment(value, label) {
  const segment = String(value ?? "").trim();
  const hasSeparator = segment.includes("/") || segment.includes("\\");
  const hasControlCharacter = /[\u0000-\u001f\u007f]/.test(segment);
  if (!segment || segment === "." || segment === ".." || hasSeparator || hasControlCharacter) {
    throw new Error(`${label} must be a single non-empty path segment without path separators or control characters.`);
  }
  return segment;
}

export async function assertProjectPath(root, target, label, options = {}) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = assertPathInside(resolvedRoot, target, label, { allowBase: Boolean(options.allowRoot) });
  const rootRealPath = await realpath(resolvedRoot);
  const targetInfo = await fileInfo(resolvedTarget);

  if (options.rejectSymlink) {
    await assertNoSymlinkComponents(resolvedRoot, resolvedTarget, label);
  }

  if (targetInfo) {
    const targetRealPath = await realpath(resolvedTarget);
    assertPathInside(rootRealPath, targetRealPath, label, { allowBase: Boolean(options.allowRoot) });
    if (options.directory && !(await stat(resolvedTarget)).isDirectory()) {
      throw new Error(`${label} must reference a directory.`);
    }
    return resolvedTarget;
  }

  if (options.mustExist) {
    throw new Error(`${label} does not exist: ${resolvedTarget}`);
  }

  const existingParent = await nearestExistingParent(path.dirname(resolvedTarget));
  const parentRealPath = await realpath(existingParent);
  assertPathInside(rootRealPath, parentRealPath, label, { allowBase: true });
  return resolvedTarget;
}

export async function resolveProjectDirectory(root, value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} must be a non-empty project-relative directory.`);
  }
  return assertProjectPath(root, path.resolve(root, value), label, {
    directory: true,
    mustExist: true,
    rejectSymlink: true
  });
}

export function assertDisjointPaths(left, right, label) {
  if (containsPath(left, right) || containsPath(right, left)) {
    throw new Error(`${label} must not overlap its source fixture directory.`);
  }
}

export async function prepareMaterializationCases(root, outputRoot, evalCases, label = "Eval") {
  if (!Array.isArray(evalCases)) {
    throw new Error(`${label} manifest cases must be an array.`);
  }
  const prepared = [];
  const seen = new Set();
  for (const evalCase of evalCases) {
    const id = assertSafePathSegment(evalCase?.id, `${label} case id`);
    if (seen.has(id)) throw new Error(`${label} case ids must be unique: ${id}.`);
    seen.add(id);
    const fixtureRoot = await resolveProjectDirectory(root, evalCase?.fixture, `${label} case ${id} fixture`);
    assertDisjointPaths(outputRoot, fixtureRoot, `${label} case ${id} output`);
    prepared.push({ evalCase: { ...evalCase, id }, fixtureRoot });
  }
  return prepared;
}

export async function prepareGeneratedDirectory(root, target, options = {}) {
  const label = options.label ?? "Generated output directory";
  const resolvedTarget = await assertProjectPath(root, target, label, { rejectSymlink: true });
  const targetInfo = await fileInfo(resolvedTarget);
  if (!targetInfo) return resolvedTarget;
  if (!targetInfo.isDirectory()) {
    throw new Error(`${label} must reference a directory.`);
  }

  const entries = await readdir(resolvedTarget);
  if (entries.length && !options.allowUnownedExisting) {
    const markerPath = path.join(resolvedTarget, options.markerFile ?? "manifest.json");
    const marker = await readJson(markerPath).catch(() => null);
    if (!marker || marker.kind !== options.ownerKind) {
      throw new Error(
        `Refusing to ${options.reset ? "replace" : "write into"} ${label}: ` +
        `the existing directory is not owned by ${options.ownerKind}. Choose an empty directory or remove it manually.`
      );
    }
  }

  if (options.reset) await removeDir(resolvedTarget);
  return resolvedTarget;
}

function containsPath(base, target) {
  const relative = path.relative(path.resolve(base), path.resolve(target));
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function nearestExistingParent(start) {
  let current = start;
  while (!(await fileInfo(current))) {
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`Cannot resolve an existing parent for ${start}.`);
    current = parent;
  }
  return current;
}

async function assertNoSymlinkComponents(root, target, label) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  let current = path.resolve(root);
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const info = await fileInfo(current);
    if (!info) break;
    if (info.isSymbolicLink()) {
      throw new Error(`${label} cannot contain symbolic links or junctions: ${current}`);
    }
  }
}

async function fileInfo(filePath) {
  try {
    return await lstat(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

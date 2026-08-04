# agent-ready

> Compile verified repository facts into minimal, drift-checked contracts for coding agents.

[中文说明](./README.zh-CN.md)

`agent-ready` is a local-first CLI for maintainers of JavaScript and TypeScript repositories. It finds commands and boundaries that the repository actually declares, exposes conflicts and unknowns with file-level evidence, and can generate a small `AGENTS.md` without guessing missing facts.

> **Development Preview — `0.6.0-development-preview.0`**
>
> Read-only audit, zero-write preview, minimal contracts, ownership checks, and drift detection are implemented. Human competitor review and the formal Agent pilot are not complete, so this project does not currently claim to outperform another tool or improve coding-Agent task success. This preview is available from source only; it is not an npm release.

## See the evidence before writing anything

```sh
node ./bin/agent-ready.js audit --compact --path ../your-project
```

Real output excerpt from the pinned Chalk demonstration:

```text
Repository evidence audit: chalk
Type: library | Files scanned: 34

Confirmed (5)
- Package manifest: package.json
- Package name: chalk
- Package script: test: xo && c8 ava && tsd
- Declared entrypoints: {"main":"./source/index.js","exports":"./source/index.js"}

Conflicts (0)
- None

Unknown (4)
- No package-manager declaration or lockfile was found; a default package manager was not inferred.

Top actions (4)
1. [high/low friction] Declare the package manager
```

`audit` works before initialization and does not write by default. It reports `confirmed`, `conflicted`, `unknown`, evidence locations, and ranked actions. It emits no global readiness score.

## Try the development preview

Requirements: Node.js 20 or newer and a JavaScript/TypeScript repository with npm, pnpm, Yarn, or Bun evidence.

```sh
git clone --branch preview/v0.6 --single-branch https://github.com/zh3zhou/agent-ready.git
cd agent-ready
npm ci
node ./bin/agent-ready.js audit --compact --path ../your-project
```

Review the evidence, then preview the exact initialization without writing:

```sh
node ./bin/agent-ready.js init --preview --profile minimal --adapters agents --path ../your-project
```

If the preview is correct:

```sh
node ./bin/agent-ready.js init --profile minimal --adapters agents --path ../your-project
node ./bin/agent-ready.js check --path ../your-project
```

The preview lists files to create, update, remove, and preserve; evidence sources; omitted unknowns; line and byte counts; duplicate rules; and the minimal-content budget result.

## What is implemented

- Evidence audit with `confirmed`, `conflicted`, and `unknown` states.
- Text, Markdown, compact, and JSON audit output.
- `minimal` and `complete` generation profiles.
- Explicit adapter selection instead of generating every context format.
- Zero-write initialization preview.
- A managed minimal-contract budget of 50 lines and 3 KB.
- Evidence-backed commands only; an unknown package manager stays unknown.
- User-owned `AGENTS.md` preservation.
- Managed-file ownership markers and source checksums.
- Drift checks for package scripts, lockfiles, CI references, path rules, and generated contracts.
- Compatible CLI and Node.js APIs that work without a live Agent service.

## What minimal means

A managed minimal `AGENTS.md` contains only:

- confirmed entrypoints and repository-native commands;
- required validation backed by declared scripts;
- generated, read-only, and sensitive path boundaries;
- project-specific prohibitions already present in the contract.

It omits generic coding advice, repository marketing, broad architecture summaries, guessed commands, and repeated rules.

## Preserve an existing AGENTS.md

```sh
node ./bin/agent-ready.js init --preview --preserve-agents --profile minimal --adapters agents --path ../your-project
node ./bin/agent-ready.js init --preserve-agents --profile minimal --adapters agents --path ../your-project
```

`--preserve-agents` requires an existing regular root `AGENTS.md`, cannot be combined with `--force`, and preserves that file byte for byte. Later generation only updates files owned by `agent-ready`.

## Complete profile and multiple adapters

Use the larger profile only when the repository needs detailed Agent documentation or several adapters:

```sh
node ./bin/agent-ready.js init --profile complete --adapters agents,claude,gemini,copilot,cline,aider --path ../your-project
```

The new CLI path defaults to `minimal + agents`. For compatibility, the older Node API call `initProject(root)` still defaults to `complete` when no profile is supplied.

## Node.js API

```js
import {
  auditRepository,
  generateProject,
  initProject,
  planProjectInitialization
} from "./src/index.js";

const audit = await auditRepository({ root: process.cwd() });
const preview = await planProjectInitialization({
  root: process.cwd(),
  profile: "minimal",
  adapters: ["agents"]
});

await initProject({
  root: process.cwd(),
  profile: "minimal",
  adapters: ["agents"]
});
await generateProject(process.cwd());
```

Object-style calls are recommended. Compatible `(root, options)` signatures remain supported.

## Current limits

- Mature-repository evidence extraction currently targets JavaScript and TypeScript repositories.
- Python contract extraction is planned for v0.7 and is not yet a supported capability.
- The CLI does not choose product goals, architecture, frameworks, or dependencies.
- A correct contract cannot guarantee correct code or successful Agent tasks.
- Runtime and evaluation-lab commands are advanced, explicit surfaces; normal audit, initialization, generation, and checks do not run a live Agent.
- The npm package, GitHub tag, and GitHub Release do not yet exist for v0.6.

## How this differs from scoring tools

Adjacent tools commonly emphasize broad language coverage, check counts, maturity scores, visual reports, or automated remediation. `agent-ready` is testing a narrower design:

- facts are classified as confirmed, conflicted, or unknown;
- generated clauses point back to repository evidence;
- missing commands remain missing instead of being inferred from convention;
- the default contract has a strict context budget;
- ownership and drift are checked after generation;
- value claims are intended to be tested on real Agent tasks, not inferred from a readiness score.

This is a product-design difference, not evidence that `agent-ready` is better. See the [alternative-tools evidence matrix](./docs/research/competitor-comparison.md).

## Feedback wanted

Please open a [GitHub issue](https://github.com/zh3zhou/agent-ready/issues) if you find:

- a confirmed fact that is wrong;
- a repository conflict that was missed;
- a generated command without supporting evidence;
- an `init --preview` operation that writes to the repository;
- drift that `check` should have detected;
- a minimal contract that is still too long or omits a critical boundary.

Include the commit, Node.js version, command, sanitized output, and a small reproduction where possible. Do not post private repository contents or credentials.

## Research and claim boundary

The literature motivates minimal, relevant, verified context, but it does not establish an `agent-ready` effect. A comparison worksheet and a formal 36-run Agent pilot were designed but are unfinished and kept outside the public source history. Until those gates are complete:

- no competitor ranking is authorized;
- no task-success or cost improvement is claimed;
- repository fixtures are synthetic local test cases, not public benchmark evidence;
- a staged protocol is not treated as an experiment result.

Public background material:

- [literature roles and product implications](./docs/research/literature-and-design.md);
- [alternative-tools evidence matrix](./docs/research/competitor-comparison.md);
- [Chalk audit-to-contract transcript](./docs/research/chalk-demo-transcript.md);
- [development-preview status](./docs/research/development-preview-status.md);
- [Python v0.7 boundary](./docs/research/python-v0.7-roadmap.md).

## Roadmap

1. Collect early-user evidence about incorrect facts, missing conflicts, write safety, and drift detection.
2. Complete the 24-item human comparison review.
3. Freeze the isolated execution environment and run the descriptive 36-run pilot.
4. Decide whether evidence supports a stable v0.6 release and npm publication.
5. Develop and validate the Python adapter separately for v0.7.

## Development verification

```sh
npm ci
npm test
npm run lint
npm run check
npm run verify
npm run public:check
npm run skill:check
npm run pack:check
npm run deploy:check
```

Security reports: [SECURITY.md](./SECURITY.md). License: [MIT](./LICENSE).

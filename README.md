# agent-ready

> Build anything. Keep the repository legible to agents.

[中文说明](./README.zh-CN.md)

`agent-ready` keeps the engineering surface of a code project explicit: real entrypoints, runnable commands, validation rules, path boundaries, and ownership of Agent-facing instructions. It does not decide what you should build or coach product, feature, or architecture choices.

There are two entry paths:

- **Starting a new Codex project:** install the `bootstrap-agent-friendly-project` Skill. It quietly maintains a small, factual contract in the root `AGENTS.md` while the repository takes shape.
- **Working in a maturing JavaScript/TypeScript repository:** use the CLI to scan the repository, generate adapters, diagnose drift, and run its declared validation.

The Skill is content-neutral and language-neutral. The v0.5 CLI scanner is intentionally narrower: it understands npm, pnpm, Yarn, and Bun evidence in JavaScript/TypeScript repositories. It does not claim general Python, Rust, or multi-language project support.

## Best way to use it: ask the Agent

You do not need to memorize the CLI. After installing the Skill, open the project in a new Codex task and say:

```text
Read the repository contents and AGENTS.md. Introduce the project to me, then set it up and run it locally using its repository-native commands. Before changing files, explain the entrypoints, validation commands, generated paths, read-only paths, sensitive paths, and anything still unknown. Do not perform an external or production deployment without my explicit approval.
```

The short form is: **“Read the contents, introduce the project, and deploy it for me.”** Here, “deploy” defaults to installing and running the project locally. Publishing, production writes, credentials, paid actions, and external services still require an explicit user decision.

The Skill or CLI does not optimize product strategy or rewrite architecture by itself. It optimizes the engineering interface between a repository and an Agent:

- **New projects in any language:** the Skill records only confirmed purpose, entrypoints, native commands, deterministic validation, and path boundaries while the repository takes shape.
- **Maturing JS/TS projects:** the CLI additionally detects package-manager and script evidence, generates managed adapters, diagnoses drift, produces a read-only optimization plan, and checks the declared contract.
- **Python, Rust, Go, data, or documentation projects:** the Skill can keep an early project entry contract language-neutral; normal project instructions and native tools perform the actual implementation. The v0.5 CLI does not claim mature-project scanning for these stacks.
- **All supported paths:** the Agent spends less time guessing commands and structure, avoids generated or sensitive files, runs the repository's own validation, and leaves reusable evidence for the next session.

Success means the Agent finds the right entrypoint, uses the right command, stays inside declared boundaries, runs real validation, and reports remaining uncertainty. It does not mean that every code change is automatically correct.

## Start a new project with the Codex Skill

Install the latest Skill release without executing downloaded code.

### PowerShell

```powershell
$archive = Join-Path $env:TEMP "bootstrap-agent-friendly-project.zip"
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }
$skills = Join-Path $codexHome "skills"
New-Item -ItemType Directory -Force -Path $skills | Out-Null
Invoke-WebRequest `
  https://github.com/zh3zhou/agent-ready/releases/latest/download/bootstrap-agent-friendly-project.zip `
  -OutFile $archive
Expand-Archive -LiteralPath $archive -DestinationPath $skills -Force
```

### macOS or Linux

```sh
archive="${TMPDIR:-/tmp}/bootstrap-agent-friendly-project.zip"
skills="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$skills"
curl -fL \
  https://github.com/zh3zhou/agent-ready/releases/latest/download/bootstrap-agent-friendly-project.zip \
  -o "$archive"
unzip -o "$archive" -d "$skills"
```

Confirm that `<CODEX_HOME>/skills/bootstrap-agent-friendly-project/SKILL.md` exists, then start a **new Codex task** in a new or newly scaffolded code project. Skills are discovered when task context is created; the Skill activates from the request and repository state, not through a shell command. It does not add a hook or persistent process.

The Skill may create or update only this marked block in the root `AGENTS.md`:

```text
<!-- agent-friendly-bootstrap:start -->
...
<!-- agent-friendly-bootstrap:end -->
```

It records confirmed facts only. Unknown commands, entrypoints, technology choices, and paths remain unknown. Content outside the block belongs to the user. If markers conflict or are incomplete, the Skill reports the conflict instead of rewriting the file.

Once the project has a real runnable entrypoint and at least one deterministic validation command, the block becomes settled and normal project instructions take over. A settled JS/TS project may receive one quiet suggestion to hand off to the CLI; projects outside current CLI support do not.

## Bring a maturing JS/TS repository under the CLI

Requirements: Node.js 20 or newer and an npm, pnpm, Yarn, or Bun based JS/TS repository.

Install the latest GitHub Release tarball:

```sh
npm install --global https://github.com/zh3zhou/agent-ready/releases/latest/download/agent-ready.tgz
```

If the repository already has a root `AGENTS.md`, preserve its ownership during initialization:

```sh
agent-ready scan --path .
agent-ready init --preserve-agents --path .
agent-ready doctor --path .
agent-ready check --path .
```

`--preserve-agents` requires an existing regular root `AGENTS.md`, is incompatible with `--force`, and keeps that file byte-for-byte unchanged. The generated contract records it as user-owned. Later `generate` runs update managed adapters but never overwrite the user-owned root file.

For a repository without an `AGENTS.md`, use ordinary initialization:

```sh
agent-ready init --path .
```

Core commands:

| Command | Purpose |
| --- | --- |
| `agent-ready scan --json` | Inspect detected repository evidence without writing files. |
| `agent-ready init` | Create `agent.project.yaml` and managed Agent adapters. |
| `agent-ready generate` | Regenerate managed adapters from the contract. |
| `agent-ready doctor` | Diagnose missing or stale repository guidance. |
| `agent-ready optimize --plan` | Produce a read-only optimization plan. |
| `agent-ready check` | Run the local readiness and validation gate. |

The CLI remains usable without access to a live Agent. GitHub and CI integration are optional.

## Node.js API

The package root exposes only the core initialization and regeneration operations:

```js
import { generateProject, initProject } from "agent-ready";

await initProject(process.cwd(), { preserveAgents: true });
await generateProject(process.cwd());
```

`preserveAgents: true` has the same preconditions and ownership behavior as the CLI flag. `initProject` returns `{ project, scan }`; `generateProject` returns the loaded project contract after regenerating managed adapters.

## Releases and reproducible installation

GitHub Releases are the only v0.5 distribution channel; this package is intentionally marked `private` to prevent accidental npm publication.

The `latest` URLs above are convenient moving aliases. For reproducible installation, use the immutable v0.5.0 assets:

```text
https://github.com/zh3zhou/agent-ready/releases/download/v0.5.0/agent-ready-0.5.0.tgz
https://github.com/zh3zhou/agent-ready/releases/download/v0.5.0/bootstrap-agent-friendly-project-0.5.0.zip
```

Every asset has an adjacent `.sha256` file. Verify it before installation when the artifact crosses a trust boundary.

## What this project does not claim

- It does not decide product goals, target users, features, priorities, language, framework, or architecture.
- It does not guarantee better code, fewer hallucinations, or correctness.
- Its bundled repository fixtures are synthetic local test cases for deterministic behavior and regression checks. The provenance-labelled trace fixtures also include sanitized simulations, reviews, and a small number of local Agent runs. They are not public benchmark evidence.
- The optional evaluation laboratory is an internal evidence tool; its results should not be generalized beyond the recorded fixtures and runs.

## Optional Runtime and evaluation lab

The bounded Agent Runtime and evaluation laboratory remain available for explicit use:

```sh
agent-ready runtime help
agent-ready lab help
```

The Runtime uses declared task contracts, isolated workspaces, validation, and explicit approval before applying changes. It is not activated by normal scanning, initialization, generation, or checks.

## Development

```sh
npm ci
npm test
npm run lint
npm run verify
npm run eval:dry
npm run check
npm run public:check
npm run skill:check
npm run pack:check
npm run deploy:check
```

`npm run deploy:check` builds both release assets, installs them into isolated temporary Codex/npm locations, invokes the installed CLI, and initializes/checks a temporary user project while preserving its user-owned `AGENTS.md`. Release assets are built locally into `dist/release/` with `npm run release:build`. A `v*` tag triggers the same checks and publishes a GitHub Release; it never publishes to npm.

## License

[MIT](./LICENSE)

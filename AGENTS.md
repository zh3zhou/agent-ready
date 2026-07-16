<!-- generated_by: agent-ready -->
<!-- adapter_target: agents -->
<!-- source_checksum: 5836df86cb9d7b3d -->

# AGENTS.md

## Project Overview
- Name: agent-ready
- Type: cli
- Summary: Repository contracts, validation rules, and path boundaries that coding agents and humans can follow.
- Agent posture: agent-first, CLI-compatible. Agents should use the documented CLI commands; humans can run the same commands directly.

## Quick Start
- This source checkout: `node ./bin/agent-ready.js`; installed package: `agent-ready`.
- Install: `npm install`
- Build: not configured
- Test: `npm run test`

## For Users
- This repository is `agent-ready`, a cli project: Repository contracts, validation rules, and path boundaries that coding agents and humans can follow.
- This file is both an Agent entrypoint and a user service guide. Use it to understand what the project is, what local commands exist, and what an Agent is allowed to change.
- GitHub or CI integration is optional. The local product path uses `scan`, `doctor`, `optimize --plan`, and `check`; the evaluation laboratory is enabled and run separately.
- The Agent should explain the project situation before major edits: scripts found, validation commands, generated paths, readonly paths, sensitive paths, and any risky drift it sees.

## What Agents Can Help With
- Modify configuration values, package scripts, docs, and source files while keeping references synchronized.
- Change paths or folder names only after checking imports, scripts, tests, docs, and generated adapter references.
- Fix command drift between package scripts, CI snippets, README instructions, and Agent docs.
- Add or repair tests and then run the local verification command listed here.
- Avoid generated, readonly, and sensitive paths unless the user explicitly asks and the project contract allows it.
- Produce a short evidence summary: what changed, what commands ran, what failed, and what still needs user decision.

## Required Verification
- test: `npm run test`
- lint: `npm run lint`
- verify-dry-run: `npm run verify`
- eval-dry-run: `npm run eval:dry`

## Boundaries
- Use npm for this repository until a lockfile/package-manager decision changes.
- The CLI must remain usable without live Agent access.
- The optional Agent Runtime is invoked only through explicit runtime run or optimize --plan --agent commands.
- Runtime task contracts are user-maintained; normal adapter generation must not overwrite them.
- Agent-facing adapters are generated from agent.project.yaml.
- Generated AGENTS.md content must serve users as well as Agents by explaining project situation, useful Agent tasks, path boundaries, and verification commands.
- Do not install hooks or persistent automations without explicit approval.
- Do not present fixture or local Lab results as public benchmark evidence.
- Do not edit generated eval run artifacts by hand.

## Agent Runtime Contract
- Product code must use the Runtime CLI or Node facade; do not invoke command Agents from feature code.
- Every task declares structured input/output, context, edit scope, forbidden actions, validation IDs, and approval policy.
- Global generated, readonly, and sensitive denies override task and input allowlists.
- Runs are isolated under `.agent/runtime/workspaces` and audited under `.agent/runtime/runs`.
- Agent output is untrusted until Runtime policy checks and validators pass; apply always requires an explicit matching approval.
- Do not use the Runtime for secrets, production writes, external uploads, publishing, paid actions, hooks, or persistent workers.
- Inspect: `agent-ready runtime doctor`; tasks: `agent-ready runtime tasks`; details: `docs/agent/runtime.md`.


## Paths
- Generated: dist/**, coverage/**, .agent/evals/runs/**, .agent/evals/external/**, .agent/evals/fixtures/**, .agent/evals/live/**, .agent/evals/traces/**, .agent/product-pilot/**, .agent/runtime/runs/**, .agent/runtime/workspaces/**
- Readonly: node_modules/**
- Sensitive: .env*, .github/workflows/**

## Agent-Ready Commands
- Scan: `agent-ready scan --json`
- Diagnose readiness: `agent-ready doctor`
- Build an optimization plan: `agent-ready optimize --plan`
- Check the project: `agent-ready check`
- Regenerate owned adapters: `agent-ready generate`
- Runtime health: `agent-ready runtime doctor`
- Runtime tasks: `agent-ready runtime tasks`
- Optional lab dry-run: `agent-ready lab run --dry-run`
- Full lab command index: `agent-ready lab help`

## Detailed Docs
- Commands: `docs/agent/commands.md`
- Validation: `docs/agent/validation.md`
- Safety: `docs/agent/safety.md`
- Agent Runtime: `docs/agent/runtime.md`
- Runtime task contracts: `docs/agent/task-contracts.md`
- Evaluation laboratory: `docs/agent/eval-strategy.md`

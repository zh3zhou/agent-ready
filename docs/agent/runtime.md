<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:runtime -->
<!-- source_checksum: 5836df86cb9d7b3d -->

# Agent Runtime

## Purpose
The optional Runtime treats a command-line Agent as a bounded local worker. Product code and scripts submit typed tasks through the Runtime CLI or Node facade; they do not assemble shell commands or call providers directly.

The normal product path remains offline and deterministic. Only `runtime run` and `optimize --plan --agent` may start a configured provider.

## Layout
- Task contracts: `.agent/runtime/tasks/` (user-maintained; ordinary generation does not overwrite them)
- Isolated workspaces: `.agent/runtime/workspaces/`
- Audit artifacts: `.agent/runtime/runs/<run-id>/`
- Runtime workspaces exclude Git metadata, secrets, symlinks, other workspaces, and run artifacts.
- `runtime clean <run-id>` removes only the workspace; it preserves the audit record.

## Lifecycle
`created → prepared → running → policy_checked → validated → completed|awaiting_approval → approved → applying → applied`

A read-only run finishes at `completed`. A valid edit proposal finishes at `awaiting_approval`; approval does not write source files, and only a later explicit `apply` may do so.

Provider, output, boundary, and validation failures end in `failed` or `quarantined`. Those runs cannot be applied.

## Safety Model
- Persisted providers use `kind + executable + args[]`; shell command strings are not supported.
- Read tasks use a read-only provider sandbox. Edit tasks use only the isolated workspace-write sandbox.
- Global generated, readonly, and sensitive path denies override every task allowlist.
- Task input may narrow context and edit scope, never widen the task contract.
- The Runtime calculates its own diff. Agent-reported changed-file lists are not trusted.
- Edit proposals accept only UTF-8 text additions or modifications. Deletes, renames, binary files, symlinks, permission changes, and out-of-scope writes are quarantined.
- Validation commands are referenced by task contract ID and resolved from `agent.project.yaml`; input cannot supply a command string.
- Apply requires a matching approval, proposal checksum, unchanged source baseline, validation on a fresh isolated copy, and a transactional write-back.
- Secrets, production writes, external uploads, publishing, paid actions, hooks, background workers, and automatic apply are outside Runtime v1.

This is a trusted, local, single-user boundary. It isolates source writes and records evidence; it is not a hostile-provider or multi-tenant sandbox.

## Provider Configuration
A provider is configured in `agent.project.yaml` with structured argv. The executable must be installed and authenticated separately.

```yaml
agentRuntime:
  defaultProvider: codex-cli
  providers:
    - id: codex-cli
      kind: codex-cli
      executable: codex
      args: []
```

Run `agent-ready runtime doctor` before the first task. A missing executable, failed authentication, or OS access denial affects Runtime commands only; deterministic product commands still work.

## Input Examples
Read-only supplement:

```json
{ "deterministicPlan": { "kind": "agent-ready-optimization-plan", "items": [] } }
```

Scoped test repair (`repair-test.input.json`):

```json
{
  "failingCommand": "npm test",
  "scope": ["src/parser/**", "tests/parser/**"]
}
```

`failingCommand` is diagnostic context. The Runtime executes only validation command IDs declared by the task contract and resolved from the project contract.

## Commands
```bash
agent-ready runtime init
agent-ready runtime doctor
agent-ready runtime tasks
agent-ready runtime run <task-id> --input <file|->
agent-ready runtime inspect <run-id>
agent-ready runtime approve <run-id> --actor <id> --reason <text>
agent-ready runtime apply <run-id>
agent-ready runtime clean <run-id>
agent-ready optimize --plan --agent
```

## Inspect and Recover
- Inspect `.agent/runtime/runs/<run-id>/events.jsonl`, bounded provider logs, `changes.json`, and validation results before approving.
- `failed` means the provider, output contract, or validator did not complete successfully. Fix the cause and start a new run.
- `quarantined` means a boundary or artifact-integrity rule was violated. It cannot be approved or applied.
- A stale source baseline, changed proposal checksum, duplicate apply, or write transaction failure rejects apply without accepting a partial proposal.

## Node Facade
Import `createAgentRuntime()`, `runTask()`, `inspectRun()`, `approveRun()`, and `applyRun()` from `agent-ready/runtime`. The JSDoc-typed facade shares the CLI implementation and package version; version 0.4 does not promise a separately versioned public SDK.

<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:task-contracts -->
<!-- source_checksum: 5836df86cb9d7b3d -->

# Runtime Task Contracts

Task files under `.agent/runtime/tasks/` are YAML or JSON and use schema version `1.0.0`. They are user-owned after initialization.

## Required Fields
- `schemaVersion`, stable kebab-case `id`, `description`, and `mode` (`read` or `edit`).
- `inputSchema`: the accepted structured input shape.
- `context.include` and `context.exclude`: the maximum context envelope.
- `policy.canEdit`, `policy.cannotEdit`, and `policy.forbiddenActions`.
- `output.kind` and `output.schema`: the machine-readable result contract.
- `validation.commandIds`: references to configured project validation IDs, never command text from input.
- `approval.requiredForApply`: mandatory for edit tasks.

## Permission Algebra
Effective context and edit scope are intersections:

`project boundary ∩ task contract ∩ input narrowing`

Generated, readonly, sensitive, and task `cannotEdit` patterns are unioned into the deny set. Deny always wins. An input path outside the task envelope is invalid rather than an authorization expansion.

## Built-in Tasks
- `deep-optimize`: read-only. Returns evidence-linked suggestions for `optimize --plan --agent`; deterministic findings remain the source of truth and cannot be removed or downgraded.
- `repair-test`: edit. Proposes a scoped UTF-8 text repair in an isolated workspace, runs only referenced validation, and waits for explicit approval before apply.

Example narrowed input for `repair-test`:

```json
{
  "failingCommand": "npm test",
  "scope": ["src/parser/**", "tests/parser/**"]
}
```

The command is context only. Validation always comes from `validation.commandIds` in this contract.

## Evidence Expectations
Every recommendation should include repository evidence paths, risk, validation, and open questions. Every run records the normalized input, immutable task snapshot, context manifest, JSONL events, bounded/redacted logs, independently calculated changes, validation, approval, and apply result.

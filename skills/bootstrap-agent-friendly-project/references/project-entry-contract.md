# Project Entry Contract

Maintain one concise block in the repository-root `AGENTS.md`.

## Safety procedure

1. Read `AGENTS.md` before editing it.
2. If `agent.project.yaml` contains `agentSupport.agentsOwnership: user`, stop and leave `AGENTS.md` unchanged.
3. Count these exact marker lines:

   ```text
   <!-- agent-friendly-bootstrap:start -->
   <!-- agent-friendly-bootstrap:end -->
   ```

4. Do not edit when either marker appears more than once, only one appears, the end precedes the start, or either marker is embedded in other text.
5. With one valid pair, replace only the content between the markers.
6. With no markers, leave the file unchanged if it already states the confirmed purpose, entrypoints, commands, validation, and path boundaries. Otherwise append one block; create the file only when absent.
7. After editing, verify that all content outside the marker pair is byte-for-byte unchanged.

## Block shape

Use only applicable, confirmed facts. Write `unknown — not yet established` for an unconfirmed category; do not manufacture a value. Omit empty path categories when no paths are known.

```markdown
<!-- agent-friendly-bootstrap:start -->
## Agent-Friendly Project Entry

- State: bootstrap
- Purpose: unknown — not yet established
- Run entry: unknown — not yet established
- Native commands: unknown — not yet established
- Deterministic validation: unknown — not yet established
- Generated paths: <confirmed paths>
- Read-only paths: <confirmed paths>
- Sensitive paths: <confirmed paths>
- Maintenance: Update this block when these confirmed engineering facts change; preserve content outside the markers.
<!-- agent-friendly-bootstrap:end -->
```

Use `State: settled` only when both a real run entry and at least one relevant deterministic validation exist. A manifest alone is not a run entry. A planned, unavailable, or unexecuted command may be recorded as a native command, but not as validation evidence.

Keep commands copyable from the repository root or state their working directory. Keep descriptions factual and short. Do not add product advice, feature priorities, architectural preferences, generic best practices, or guessed defaults.

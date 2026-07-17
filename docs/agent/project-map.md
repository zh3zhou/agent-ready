<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:project-map -->
<!-- source_checksum: b7c6530983420484 -->

# Project Map

Audience: coding agents and humans onboarding to this repository.

## Confirmed Facts
- The project contract is `agent.project.yaml`.
- The cross-agent entrypoint is `AGENTS.md`.
- The CLI entrypoint is `bin/agent-ready.js`.

## Major Areas
- `src/`: CLI implementation modules.
- `docs/agent/`: long-form agent-facing docs.
- `.github/instructions/`: generated Copilot path-specific instructions.
- `.clinerules/`: generated Cline workspace rules.
- `.aider.conf.yml`: generated Aider config that loads agent-ready context.
- `skills/bootstrap-agent-friendly-project/`: source of the new-project Codex Skill.
- `fixtures/repositories/`: synthetic JS/TS repositories for deterministic tests.
- `fixtures/evidence/traces/`: sanitized, provenance-labelled regression inputs; not public benchmark evidence.
- `.agent/`: static Runtime task contracts and laboratory seed files.
- `.agent/evals/fixtures/repositories/`: generated local repositories materialized by `lab init`.
- `.agent/evals/runs/`, `.agent/evals/live/`, and `.agent/evals/external/`: ignored local run artifacts.
- `.agent/runtime/tasks`: user-maintained Runtime task contracts.
- `.agent/runtime/workspaces`: generated isolated Runtime workspaces.
- `.agent/runtime/runs`: generated Runtime audit records.

## Maintained Documentation
- `docs/agent/commands.md`: CLI command reference.
- `docs/agent/validation.md`: declared validation and local-to-CI mapping.
- `docs/agent/safety.md`: path and mutation boundaries.
- `docs/agent/runtime.md` and `docs/agent/task-contracts.md`: optional Runtime contracts.
- `docs/agent/eval-strategy.md` and `docs/agent/live-eval.md`: optional laboratory scope and evidence limits.
- `docs/agent/known-failures.md`: known failure handling.

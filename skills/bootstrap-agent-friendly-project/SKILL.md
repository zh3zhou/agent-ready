---
name: bootstrap-agent-friendly-project
description: Keep any new code project agent-friendly from its first files without steering what the project should become. Use automatically when Codex starts a new code project, works in an empty project shell, or implements an early scaffold before stable project instructions exist. Capture only confirmed entrypoints, native commands, validation, and path boundaries in a root AGENTS.md contract while preserving the user's product goal, technology choices, and architecture decisions.
---

# Bootstrap an Agent-Friendly Project

Keep the engineering surface legible while implementing the project the user requested. Do not turn this workflow into product discovery or project coaching.

## Preserve the user's direction

- Accept the user's stated goal, stack, structure, and constraints.
- Do not elicit, rank, or optimize product value, target users, features, roadmap, architecture, package manager, framework, directory layout, API shape, deployment, CI, or test framework.
- Ask only for an engineering fact that blocks the requested implementation and cannot be discovered from the repository.
- Do not choose tools or add infrastructure solely to make the repository more agent-friendly.
- Keep unknown facts unknown. Never infer generic stack defaults from an empty directory.

## Inspect before recording

1. Inspect the root, manifests, lockfiles, entrypoints, scripts, tests, and existing instructions.
2. Treat executable files, manifest scripts, configuration, and successful command evidence as stronger than prose.
3. Record only confirmed project purpose, real entrypoints, repository-native commands, deterministic validation, and generated, read-only, or sensitive paths.
4. Read [references/project-entry-contract.md](references/project-entry-contract.md) before creating or updating the root `AGENTS.md` block.

## Maintain the project entry contract

- Use the exact markers defined in the project-entry contract.
- Preserve every byte outside the managed block. Create, append, or replace only the managed block.
- Fail closed without editing when markers are duplicate, malformed, reversed, or incomplete.
- Leave a sufficient existing root `AGENTS.md` unchanged when it already supplies the same engineering facts without the managed block.
- Never modify root `AGENTS.md` when `agent.project.yaml` declares `agentSupport.agentsOwnership: user`.
- Mark the block `bootstrap` until a real run entry and at least one relevant deterministic validation are confirmed. Mark it `settled` when both exist.
- Once settled, let the project instructions govern routine work. Re-enter only when the contract is missing, structurally invalid, or confirmed engineering facts have changed.

## Keep validation proportional

- Prefer validation already native to the chosen stack and relevant to the changed behavior.
- Add a deterministic validation alongside the first executable behavior when that validation is a natural part of the implementation.
- Do not invent broad quality gates, hooks, CI, or deployment policy.
- Report what ran, what passed, what failed, and what remains unknown.

## Offer the mature-project handoff narrowly

Read [references/agent-ready-handoff.md](references/agent-ready-handoff.md) only after the contract becomes settled. Offer `agent-ready` once and without interrupting the current work only when the project meets the documented JavaScript/TypeScript eligibility rules. Never install or run it without the user's request.

# agent-ready Handoff

Consider the handoff only after the project entry contract is `settled`.

## Eligibility

Offer `agent-ready` only when all are true:

- The repository is an established JavaScript or TypeScript project with a real `package.json`.
- A package-manager choice is confirmed by the repository rather than guessed.
- A real run entry and deterministic validation already exist.
- Root `AGENTS.md` has no marker conflict.
- `agent.project.yaml` is absent.

Do not offer it for Python, Rust, Go, mixed-language repositories without a clear JS/TS project root, empty shells, or speculative future stacks. Do not claim those projects are supported.

## Offer behavior

- Mention the option once per task, after completing the user's requested work.
- Keep it non-blocking: `This JS/TS project is now stable enough for agent-ready to check command and contract drift. If you want that handoff, use agent-ready init --preserve-agents.`
- Do not install, download, or run the CLI without an explicit user request.
- When accepted, use `agent-ready init --preserve-agents --path <repo>` so the user-owned root `AGENTS.md` remains unchanged.
- Do not repeat the offer after acceptance, refusal, or when the repository already contains `agent.project.yaml`.

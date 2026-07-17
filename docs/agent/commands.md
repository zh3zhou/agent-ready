<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:commands -->
<!-- source_checksum: b7c6530983420484 -->

# Commands

## Command Prefix
- This source checkout: `node ./bin/agent-ready.js`; installed package: `agent-ready`.

## Core CLI
- Help: `agent-ready --help`
- Scan: `agent-ready scan --json`
- Init: `agent-ready init`
- Generate: `agent-ready generate`
- Doctor: `agent-ready doctor`
- Optimization plan: `agent-ready optimize --plan`
- Lint: `agent-ready lint`
- Verify dry-run: `agent-ready verify --dry-run`
- Check gate: `agent-ready check`
- CI/strict check gate: `agent-ready check --ci`

## Agent Runtime
- Health: `agent-ready runtime doctor`
- List task contracts: `agent-ready runtime tasks`
- Run a task: `agent-ready runtime run <task-id> --input <file|->`
- Inspect a run: `agent-ready runtime inspect <run-id>`
- Runtime help: `agent-ready runtime help`

## Optional Laboratory
- Initialize: `agent-ready lab init`
- Dry-run: `agent-ready lab run --dry-run`
- Full local gate: `agent-ready lab check`
- Complete command index: `agent-ready lab help`

## Project Commands
- install: `npm install`
- lint: `npm run lint`
- test: `npm run test`
- testTimed: `npm run test:timed`
- testRuntime: `npm run test:runtime`
- check: `npm run check`
- checkCi: `npm run check:ci`
- deployCheck: `npm run deploy:check`
- runtimeDoctor: `npm run runtime:doctor`
- runtimeTasks: `npm run runtime:tasks`
- smoke: `npm run dogfood`

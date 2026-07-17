<!-- generated_by: agent-ready -->
<!-- adapter_target: cline -->
<!-- source_checksum: b7c6530983420484 -->

# Cline Rules

Use `AGENTS.md` as the shared project entrypoint and `agent.project.yaml` as the structured contract.

## Project Contract
- Name: agent-ready
- Type: cli
- Summary: Repository contracts, validation rules, and path boundaries that coding agents and humans can follow.
- Default posture: agent-first, CLI-compatible.

## Commands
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
- evalTraces: `npm run eval:traces`
- evalCoverage: `npm run eval:coverage`
- evalTasks: `npm run eval:tasks`
- evalCalibrate: `npm run eval:calibrate`
- evalRisks: `npm run eval:risks`
- evalGates: `npm run eval:gates`
- evalGatesLocal: `npm run eval:gates:local`
- evalGatesReady: `npm run eval:gates:ready`
- evalGatesFull: `npm run eval:gates:full`
- evalDecisions: `npm run eval:decisions`
- evalDecisionsResolved: `npm run eval:decisions:resolved`
- evalDecisionPack: `npm run eval:decision-pack`
- evalDecisionWorksheet: `npm run eval:decision-worksheet`
- evalDecisionWorksheetVerify: `npm run eval:decision-worksheet:verify`
- evalDecisionWorksheetResolved: `npm run eval:decision-worksheet:resolved`
- evalDecisionImpact: `npm run eval:decision-impact`
- evalDecisionPlan: `npm run eval:decision-plan`
- evalDecisionRefresh: `npm run eval:decision-refresh`
- evalEvidence: `npm run eval:evidence`
- evalEvidenceExternal: `npm run eval:evidence:external`
- evalAudit: `npm run eval:audit`
- evalAuditComplete: `npm run eval:audit:complete`
- evalClaims: `npm run eval:claims`
- evalClaimsSupported: `npm run eval:claims:supported`
- evalBenchmarkExport: `npm run eval:benchmark:export`
- evalBenchmarkTerminalBenchExport: `npm run eval:benchmark:terminal-bench:export`
- evalBenchmarkTerminalBenchPreflight: `npm run eval:benchmark:terminal-bench:preflight`
- evalBenchmarkReport: `npm run eval:benchmark:report`
- evalBenchmarkRun: `npm run eval:benchmark:run`
- evalBenchmarkLocal: `npm run eval:benchmark:local`
- evalBenchmarkFit: `npm run eval:benchmark:fit`
- evalBenchmarkResults: `npm run eval:benchmark:results`
- evalBenchmarkOfficialHandoff: `npm run eval:benchmark:official-handoff`
- evalBenchmarkOfficial: `npm run eval:benchmark:official`
- evalBenchmarkOfficialReady: `npm run eval:benchmark:official-ready`
- evalLiveInit: `npm run eval:live:init`
- evalLivePlan: `npm run eval:live:plan`
- evalLiveHandoff: `npm run eval:live:handoff`
- evalLivePacket: `npm run eval:live:packet`
- evalLiveWorksheet: `npm run eval:live:worksheet`
- evalLiveNotesInit: `npm run eval:live:notes-init`
- evalLiveBundle: `npm run eval:live:bundle`
- evalLiveWorkerBriefs: `npm run eval:live:worker-briefs`
- evalLiveBundleVerify: `npm run eval:live:bundle-verify`
- evalLiveBundleReady: `npm run eval:live:bundle-ready`
- evalLiveControllerChecklist: `npm run eval:live:controller-checklist`
- evalLiveIntake: `npm run eval:live:intake`
- evalLiveIntakeReady: `npm run eval:live:intake-ready`
- evalLiveRecordNotes: `npm run eval:live:record-notes`
- evalLivePairVerify: `npm run eval:live:pair-verify`
- evalLivePairReady: `npm run eval:live:pair-ready`
- evalLive: `npm run eval:live`
- smoke: `npm run dogfood`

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

## Paths
- Generated: dist/**, coverage/**, .agent/evals/runs/**, .agent/evals/external/**, .agent/evals/fixtures/**, .agent/evals/live/**, .agent/evals/traces/**, .agent/product-pilot/**, .agent/runtime/runs/**, .agent/runtime/workspaces/**
- Readonly: node_modules/**
- Sensitive: .env*, .github/workflows/**

## Path Rules
- `src/**`: Keep CLI behavior deterministic and dependency-light.
- `.agent/evals/**`: Preserve fixture integrity and do not present local fixtures as public benchmark evidence.
- `fixtures/repositories/**`: Preserve fixture integrity and do not present local fixtures as public benchmark evidence.
- `fixtures/evidence/**`: Preserve fixture integrity and do not present local fixtures as public benchmark evidence.
- `.agent/runtime/tasks/**`: Task contracts are user-maintained authorization boundaries; keep schemas, validation IDs, and docs synchronized.

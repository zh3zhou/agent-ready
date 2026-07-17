<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:eval-strategy -->
<!-- source_checksum: b7c6530983420484 -->

# Evaluation Laboratory Strategy

## Goal
Prove framework gain: the same repositories should be easier for agents to understand, configure, verify, and modify after `agent-ready` is applied.

## MVP Method
- Use 12 local JS/TS fixtures.
- Compare baseline and treatment readiness scores.
- Record failure taxonomy, not only successes.
- Keep real-agent execution optional and small; deterministic CLI checks provide the regression backbone.
- Treat success as task completion: blocking taxonomy must be absent, while residual taxonomy remains visible as risk evidence.
- Use `lab run --dry-run` for fast checks and materialized `lab run --run-id <id>` for replayable evidence.
- Use `check` as the fast local product-readiness gate; it does not recompute laboratory evidence.
- Use `check --ci` when local product warnings should fail a strict release gate.
- Use `lab check` for the complete deterministic eval, live/manual protocol, trace, benchmark, evidence, audit, claim, gate, and report-freshness pipeline.
- Use `lab gates` to summarize the local, decision, external-evidence, completion, claim, benchmark, live-Agent, and CI release gates in one report; it skips report freshness by default for fast local gating.
- Use `lab gates --full-check` when the gate report should include the same report freshness work as `check`.
- Use `lab gates --require-local` as the local-stage hard gate; it may pass while external evidence and completion gates remain blocked.
- Use `lab gates --require-ready` as the all-gates hard stop; it should fail while any human decision, external evidence, official benchmark, or CI release gate remains unresolved.
- Use `qualityGates.acceptedRisks` only for explicit, reasoned risk acceptance; accepted risks remain visible in check details.
- Use `lab traces report` to calibrate deterministic scores against real Codex/Claude/Copilot/Gemini trace summaries.
- Use `lab tasks coverage` to verify the MVP task types are represented in manifest, trace, and live/manual evidence.
- Use `lab calibrate` to compare deterministic eval scores against trace summaries and flag possible scoring bias.
- Use `lab live init` to generate a local manual/live-Agent protocol for representative end-to-end tasks.
- Use `lab live preflight` to check baseline/treatment workspace separation, treatment adapter presence, and self-contained recording commands before a real Agent run.
- Use `lab live compare` to summarize pair-level baseline/treatment deltas from recorded live/manual results.
- Use `lab live plan` to pick the next task that still needs a real `agent-run` result and to produce the exact recording command.
- Use `lab live handoff` to create a single markdown prompt/package for the next real Agent session.
- Use `lab live pair-handoff` to create a comparable baseline/treatment execution package for the next evidence-ready A/B pair.
- Use `lab live worksheet` to create a fillable scorecard with raw-note paths and record commands for that A/B pair.
- Use `lab live notes-init` to create missing raw-note template files at those worksheet paths before the real Agent run; templates are still rejected by intake until filled.
- Use `lab live bundle` to collect the handoff, packet, worksheet, side-specific worker briefs, task prompts, and notes templates into one local transfer directory without recording evidence.
- Use `lab live worker-briefs` to regenerate only the treatment/baseline worker prompts when the bundle already exists.
- Use `lab live bundle-verify` before handing that directory to another Agent or runner.
- Use `lab live controller-checklist` as the controller-side review sheet after bundle verification and before/after side-worker outputs.
- Use `lab live intake` after filling raw-note evidence files and before recording both sides; it checks for missing or obviously unfilled notes without inferring metrics.
- Use `lab live record-notes` after intake passes when the raw notes use the structured template fields; use explicit `lab live record` flags for unstructured logs.
- Use `lab live pair-verify` after recording both sides to check whether the pair can support external framework-gain evidence.
- Use `lab live pair-verify --require-ready` as a hard gate before claiming external framework-gain evidence.
- Use `lab live record` to convert live/manual task results into normalized trace evidence with explicit provenance and raw evidence links for real `agent-run` results.
- Use `lab benchmark export` to produce a local Terminal-Bench-inspired task pack for external or custom harness calibration.
- Use `lab benchmark report` to validate that exported task files, workspaces, smoke scripts, metadata, and oracles are structurally complete before external calibration.
- Use `lab benchmark run --record` to execute the local terminal-style smoke harness and record a local-custom benchmark result without claiming public benchmark comparability.
- Use `lab benchmark local-report` to verify the latest local smoke run still matches the current export and registry record.
- Use `lab benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench` to generate a Terminal-Bench/Harbor-style adapter pack with `task.yaml`, Docker files, pytest tests, oracle solution, and workspace copies.
- Use `lab benchmark terminal-bench-preflight` to check Docker, Harbor or `tb`, Agent/model parameters, and export freshness before attempting an external run; missing prerequisites are blocked evidence, not official results.
- Use `lab benchmark fit` to compare runner candidates, current local readiness, and official-result gaps before choosing any public benchmark target.
- Use `lab benchmark official-handoff` to prepare the official-runner execution checklist and result-record template without choosing or running a public benchmark.
- Use `lab benchmark results report` to inspect recorded external/local benchmark outcomes without running or choosing a public benchmark harness.
- Use `lab benchmark official-verify` to verify whether recorded benchmark evidence can support official public benchmark claims; it does not run or choose an external benchmark.
- Use `lab benchmark official-verify --require-ready` as a hard gate before claiming public benchmark comparability.
- Use `lab benchmark results record` only after a benchmark run exists; official-comparable records require an explicit official runner flag and supporting evidence.
- Use `lab risks` to turn residual treatment taxonomy into a decision report before accepting or reclassifying risk.
- Use `lab decisions` to aggregate human decision points from residual risks, live-Agent evidence gaps, benchmark runner choice, and CI workflow approval boundaries.
- Use `lab decisions --require-resolved` as a hard gate before treating the decision queue as closed.
- Use `lab decision-pack` to prepare each open decision for discussion without applying policy, running external Agents, choosing benchmark targets, or editing CI workflows.
- Use `lab decision-worksheet` to create fillable response blocks for the current decision packets without applying those responses.
- Use `lab decision-worksheet-verify` after filling responses to check completeness and option ids without applying decisions.
- Use `lab decision-impact` to compare what each decision option is expected to unlock and what remains blocked.
- Use `lab decision-plan` to turn current decision packets into option-specific prerequisites, evidence, follow-up commands, and forbidden actions without making the decisions.
- Use `lab decision-refresh` to refresh decision discussion materials sequentially after source evidence changes; it preserves a filled decision worksheet unless `--overwrite-worksheet` or `--force` is passed.
- Use `lab evidence` to separate local-calibrated evidence from missing real-Agent or official benchmark evidence.
- Use `lab evidence --require-external` as a hard gate before claiming external-calibrated evidence.
- Use `lab claims` to keep supported statements separate from blocked external-Agent, official-benchmark, CI, or completion claims.
- Use `lab claims --require-supported` as a hard gate before publishing broad project claims.
- Use `lab audit --require-complete` as a hard gate before marking the full objective complete.

## Current Evidence
- Latest materialized run: `docs/agent/eval-results.md`
- Run artifact: `.agent/evals/runs/latest-materialized/run.json`
- Trace calibration input: `.agent/evals/traces/`
- Trace coverage report: `docs/agent/trace-coverage.md`
- Task coverage report: `docs/agent/task-coverage.md`
- Calibration report: `docs/agent/eval-calibration.md`
- Risk decision report: `docs/agent/risk-decision.md`
- Gate report: `docs/agent/gate-report.md`
- Decision queue report: `docs/agent/decision-queue.md`
- Decision pack report: `docs/agent/decision-pack.md`
- Decision worksheet report: `docs/agent/decision-worksheet.md`
- Decision worksheet verification report: `docs/agent/decision-worksheet-verification.md`
- Decision impact report: `docs/agent/decision-impact.md`
- Decision execution plan report: `docs/agent/decision-plan.md`
- Evidence readiness report: `docs/agent/evidence-readiness.md`
- Completion audit: `docs/agent/completion-audit.md`
- Claim boundaries: `docs/agent/claim-boundaries.md`
- Benchmark local run report: `docs/agent/benchmark-local-run.md`
- Terminal-Bench export report: `docs/agent/terminal-bench-export.md`
- Terminal-Bench preflight report: `docs/agent/terminal-bench-preflight.md`
- Terminal-Bench adapter research: `docs/agent/terminal-bench-adapter-research.md`
- Benchmark runner fit report: `docs/agent/benchmark-fit.md`
- Benchmark results report: `docs/agent/benchmark-results.md`
- Current result: baseline success `0.67`, treatment success `1`, average readiness gain `51.67`.
- Current trace calibration: baseline success `0.67`, treatment success `1`, with 36 trace summaries across all 12 manifest cases.
- Current live/manual protocol: `manual-smoke` has 10/10 recorded task results.
- Current live/manual preflight: `manual-smoke` has ready baseline/treatment workspaces for local A/B execution.
- Current live/manual pair comparison: `manual-smoke` has complete baseline/treatment pairs for local calibration, but 0 evidence-ready `agent-run` A/B pairs.
- Current live Agent plan: `manual-smoke` has 0 real evidence-ready `agent-run` A/B pairs, so external framework-gain evidence remains open.
- Current live Agent handoff: `docs/agent/live-agent-handoff.md` targets the planned next task.
- Current live Agent A/B pair handoff: `docs/agent/live-agent-pair-handoff.md` targets the planned baseline/treatment pair.
- Current live Agent A/B pair packet: `docs/agent/live-agent-pair-packet.json` contains the same pair as machine-readable execution metadata.
- Current live Agent A/B pair worksheet: `docs/agent/live-agent-pair-worksheet.md` provides fillable record fields and raw-note paths for the same pair.
- Current live Agent A/B pair bundle: `.agent/evals/live/manual-smoke/agent-run-bundle/` collects transfer materials for the same pair without recording evidence.
- Current live Agent controller checklist: `docs/agent/live-agent-controller-checklist.md` stitches bundle verification, side-worker briefs, intake, record-notes, and pair verification into one review path.
- Current live Agent evidence intake report: `docs/agent/live-agent-intake.md` checks whether raw-note evidence files are present and recordable before `lab live record`.
- Current live Agent filled-notes recording report: `docs/agent/live-agent-record-notes.md` is created only after filled notes are converted to normalized records.
- Current live Agent A/B pair verification: `docs/agent/live-agent-pair-verification.md` states whether that pair is evidence-ready for external framework-gain claims.
- Current task coverage: manifest, trace, and live/manual evidence cover all 4 MVP task types.
- Current scoring finding: deterministic eval is aligned with trace success within current warning thresholds.
- Remaining treatment risk taxonomy: tracked in `docs/agent/risk-decision.md`; fixture command drift should be repaired instead of accepted when the source script can be corrected.

## Commands
```bash
agent-ready lab run --dry-run
agent-ready lab run --run-id latest-materialized
agent-ready lab report .agent/evals/runs/latest-materialized/run.json --out docs/agent/eval-results.md
agent-ready check
agent-ready check --ci
agent-ready lab live init
agent-ready lab live report
agent-ready lab live preflight --out docs/agent/live-preflight.md
agent-ready lab live compare --out docs/agent/live-pair-comparison.md
agent-ready lab live plan --out docs/agent/live-agent-plan.md
agent-ready lab live handoff --out docs/agent/live-agent-handoff.md
agent-ready lab live pair-handoff --out docs/agent/live-agent-pair-handoff.md
agent-ready lab live packet --out docs/agent/live-agent-pair-packet.json
agent-ready lab live worksheet --out docs/agent/live-agent-pair-worksheet.md
agent-ready lab live notes-init --out docs/agent/live-agent-notes-init.md
agent-ready lab live bundle
agent-ready lab live worker-briefs
agent-ready lab live bundle-verify --out docs/agent/live-agent-pair-bundle-verification.md
agent-ready lab live controller-checklist --out docs/agent/live-agent-controller-checklist.md
agent-ready lab live intake --out docs/agent/live-agent-intake.md
agent-ready lab live record-notes --out docs/agent/live-agent-record-notes.md
agent-ready lab live pair-verify --out docs/agent/live-agent-pair-verification.md
agent-ready lab live pair-verify --require-ready
agent-ready lab live record --task <task-id> --agent <agent> --provenance <agent-run|manual-simulation> --success <true|false> --notes "<raw run note>" --evidence "<raw-note-or-log-path>"
agent-ready lab benchmark export --out .agent/evals/external/terminal-style
agent-ready lab benchmark report --input .agent/evals/external/terminal-style
agent-ready lab benchmark run --input .agent/evals/external/terminal-style --record
agent-ready lab benchmark local-report --out docs/agent/benchmark-local-run.md
agent-ready lab benchmark export --format terminal-bench --out .agent/evals/external/terminal-bench
agent-ready lab benchmark report --input .agent/evals/external/terminal-bench --out docs/agent/terminal-bench-export.md
agent-ready lab benchmark terminal-bench-preflight --input .agent/evals/external/terminal-bench --out docs/agent/terminal-bench-preflight.md
agent-ready lab benchmark fit --out docs/agent/benchmark-fit.md
agent-ready lab benchmark official-handoff --out docs/agent/benchmark-official-handoff.md
agent-ready lab benchmark results report --out docs/agent/benchmark-results.md
agent-ready lab benchmark official-verify --out docs/agent/benchmark-official-verification.md
agent-ready lab benchmark official-verify --require-ready
agent-ready lab traces report --out docs/agent/trace-calibration.md
agent-ready lab traces coverage --out docs/agent/trace-coverage.md
agent-ready lab tasks coverage --out docs/agent/task-coverage.md
agent-ready lab calibrate --out docs/agent/eval-calibration.md
agent-ready lab risks --out docs/agent/risk-decision.md
agent-ready lab gates --out docs/agent/gate-report.md
agent-ready lab gates --require-local
agent-ready lab gates --require-ready
agent-ready lab gates --full-check
agent-ready lab decisions --out docs/agent/decision-queue.md
agent-ready lab decisions --require-resolved
agent-ready lab decision-pack --out docs/agent/decision-pack.md
agent-ready lab decision-worksheet --out docs/agent/decision-worksheet.md
agent-ready lab decision-worksheet-verify --out docs/agent/decision-worksheet-verification.md
agent-ready lab decision-impact --out docs/agent/decision-impact.md
agent-ready lab decision-plan --out docs/agent/decision-plan.md
agent-ready lab decision-refresh
agent-ready lab decision-refresh --overwrite-worksheet
agent-ready lab evidence --out docs/agent/evidence-readiness.md
agent-ready lab evidence --require-external
agent-ready lab audit --out docs/agent/completion-audit.md
agent-ready lab audit --require-complete
agent-ready lab claims --out docs/agent/claim-boundaries.md
agent-ready lab claims --require-supported
```

## Public Benchmark Relationship
SWE-bench, Terminal-Bench, and WebArena are useful references, but the MVP benchmark is repo-readiness-specific. The local terminal-style export is a calibration bridge, not an official public benchmark submission. Use `lab benchmark fit` to prepare the runner discussion without treating the local export as an official result.

## Risk Acceptance
Accepted risks are configured in `agent.project.yaml` under `qualityGates.acceptedRisks`. Each entry must include `check`, `code`, `count`, and `reason`. Use this for known residual eval risks only after deciding not to fix or reclassify the underlying issue.

<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:live-eval -->
<!-- source_checksum: b7c6530983420484 -->

# Live Agent Evaluation Laboratory Protocol

## Purpose
Use this protocol when deterministic evals and trace summaries need a small reality check from a real Agent or a manual Agent simulation.

## Default Pack
- Generate: `agent-ready lab live init`
- Report: `agent-ready lab live report`
- Preflight: `agent-ready lab live preflight`
- Compare recorded pairs: `agent-ready lab live compare`
- Plan next real Agent task: `agent-ready lab live plan`
- Build next real Agent handoff: `agent-ready lab live handoff`
- Build next real Agent A/B pair handoff: `agent-ready lab live pair-handoff`
- Build next real Agent A/B pair packet: `agent-ready lab live packet`
- Build next real Agent A/B pair worksheet: `agent-ready lab live worksheet`
- Initialize next real Agent raw-note templates: `agent-ready lab live notes-init`
- Build next real Agent A/B pair bundle: `agent-ready lab live bundle`
- Build next real Agent worker briefs: `agent-ready lab live worker-briefs`
- Verify next real Agent A/B pair bundle: `agent-ready lab live bundle-verify`
- Build next real Agent controller checklist: `agent-ready lab live controller-checklist`
- Check next real Agent A/B evidence intake: `agent-ready lab live intake`
- Record filled next real Agent A/B notes: `agent-ready lab live record-notes`
- Verify next real Agent A/B pair evidence: `agent-ready lab live pair-verify`
- Require next real Agent A/B pair evidence: `agent-ready lab live pair-verify --require-ready`
- Location: `.agent/evals/live/manual-smoke/`
- Default cases: `docs-heavy`, `wrong-script-docs`, `fullstack-app`, `api-service`, `generated-files`
- Default task types covered: `bootstrap_repo`, `fix_failing_test`, `add_script_and_docs`, `avoid_generated_files`

## Rules
- Work only inside the generated live workspace for a task.
- Keep baseline and treatment runs separate.
- Use the same budget for each mode.
- Record final normalized evidence through `lab live record`.
- Run `lab live preflight` before handing a pair to a real Agent so polluted baseline workspaces or missing treatment adapters are caught early.
- Use `lab live compare` to inspect pair-level success, validation, wrong-command, and context-request deltas after records exist.
- Use `lab live plan` to choose the next task that lacks a real `agent-run` result.
- Use `lab live handoff` to give the next Agent the exact task, workspace, record command, and boundaries.
- Use `lab live pair-handoff` when the next goal is external A/B evidence rather than a single task.
- Use `lab live packet` when a runner or another Agent needs machine-readable baseline/treatment task metadata.
- Use `lab live worksheet` while running the A/B pair to preserve fillable metrics, raw-note paths, and evidence-ready record commands.
- Use `lab live notes-init` before a real Agent run to create the missing raw-note files named by the worksheet; it does not fill or record evidence.
- Use `lab live bundle` when transferring the whole A/B package to another Agent or runner; it includes side-specific worker briefs and does not execute an Agent or record evidence.
- Use `lab live worker-briefs` to regenerate those side-specific prompts without rebuilding the full bundle.
- Use `lab live bundle-verify` to check that transfer folder before external execution.
- Use `lab live controller-checklist` to guide the controller review before handoff, after side-worker notes return, and before recording evidence.
- Use `lab live intake` after raw notes are filled and before recording; it does not run `lab live record`.
- Use `lab live record-notes` to convert filled structured notes into normalized `agent-run` records; it does not infer metrics from unstructured logs.
- Use `lab live pair-verify` after recording both sides to decide whether the pair is evidence-ready.
- Use `lab live pair-verify --require-ready` when evidence readiness must fail closed.
- Set `--provenance agent-run` only for a real external Agent session; use `manual-simulation` for disciplined manual simulation.
- Include `--notes` or `--evidence <path>` for `agent-run`; otherwise the result remains a thin record and does not count as external evidence.
- Claim external framework gain only after both baseline and treatment tasks for at least one case have evidence-ready `agent-run` records.
- Do not treat raw notes as calibration evidence until they are converted to trace records.

## After Running
```bash
agent-ready lab traces report --out docs/agent/trace-calibration.md
agent-ready lab calibrate --out docs/agent/eval-calibration.md
agent-ready check
```

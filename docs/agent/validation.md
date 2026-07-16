<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:validation -->
<!-- source_checksum: 5836df86cb9d7b3d -->

# Validation

## Deterministic Checks
- Schema and contract lint: `agent-ready lint`
- Command plan verification: `agent-ready verify --dry-run`
- Read-only diagnosis: `agent-ready doctor`
- Read-only optimization plan: `agent-ready optimize --plan`
- Project gate: `agent-ready check`
- CI/strict gate: `agent-ready check --ci`
- Laboratory evidence gates: `agent-ready lab check` when the optional laboratory is enabled

## Required Project Commands
- test: `npm run test`
- lint: `npm run lint`
- verify-dry-run: `npm run verify`

## Optional Laboratory
- Fast deterministic exercise: `agent-ready lab run --dry-run`
- Complete local laboratory gate: `agent-ready lab check`
- Full command index: `agent-ready lab help`
- Laboratory, real-Agent, official-benchmark, and remote-CI evidence remain separate from the product gate.

## Risk Acceptance
- Strict/CI mode treats warnings as failures unless a matching `qualityGates.acceptedRisks` entry exists.
- Each accepted risk needs `check`, `code`, `count`, and `reason`.

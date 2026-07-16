<!-- generated_by: agent-ready -->
<!-- adapter_target: docs:safety -->
<!-- source_checksum: 5836df86cb9d7b3d -->

# Safety

## Default Posture
- Agent-first does not mean unrestricted execution.
- Prefer dry-run verification before executing project commands.
- Do not print secrets, edit generated files, or change CI/deploy paths without explicit approval.

## Sensitive Paths
- .env*
- .github/workflows/**

## Readonly Paths
- node_modules/**

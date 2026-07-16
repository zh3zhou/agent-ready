# Test fixtures and evidence

`fixtures/repositories/` contains synthetic, intentionally small JS/TS repositories. Some contain missing documentation, stale commands, generated paths, or other deliberate defects so tests can exercise deterministic CLI behavior. They are not examples of recommended project structure.

`fixtures/evidence/traces/` contains sanitized local evidence fixtures with an explicit `provenance` field. The set includes deterministic simulations, manual simulations, read-only Agent reviews, and a small number of local Agent runs. These records support regression tests and local calibration only; they are not public or external benchmark evidence and should not be generalized beyond their recorded cases.

Do not add private repository contents, local absolute paths, credentials, raw run workspaces, or unpublished external results here.

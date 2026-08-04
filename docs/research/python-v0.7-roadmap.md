# Python adapter roadmap for v0.7

## Boundary

v0.6 supports evidence extraction from mature JavaScript/TypeScript repositories. The language-neutral launch Skill may improve Python positioning, README structure, demos, installation instructions, and release assets, but it must not claim Python contract auditing.

## Development set

Use two or three personal Python repositories only for adapter development. Record, without guessing:

- project metadata and entrypoints from `pyproject.toml`;
- environment/package-manager evidence from `uv.lock`, `poetry.lock`, `Pipfile.lock`, or other present lockfiles;
- test and environment commands declared by pytest, tox, nox, task runners, and CI;
- generated, read-only, and sensitive paths declared by native configuration or repository policy.

Reuse the existing `confirmed` / `conflicted` / `unknown` audit schema, evidence locations, ownership checksum, drift checks, and 50-line/3 KB minimal budget. Keep the Node API call forms unchanged.

## Holdout acceptance

After the adapter is frozen, evaluate at least three external Python repositories that were not used during development. For each:

1. verify every generated command against native configuration or an executed check;
2. record conflicts and unknowns without filling them by convention;
3. verify `audit` and preview make zero writes;
4. verify minimal output stays within budget and does not overwrite user-owned `AGENTS.md`;
5. publish false-positive and false-negative review separately from the JS/TS pilot.

Python and JS/TS observations must not be pooled into one support or performance claim.

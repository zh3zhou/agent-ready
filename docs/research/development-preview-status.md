# v0.6 Development Preview status

Observed state: 2026-08-04. Public base: `d94b1a592a2e7f7803401a564a41ff0e723188c7`.

## Product state

Implemented in `0.6.0-development-preview.0`:

- read-only evidence audit with confirmed, conflicted, and unknown states;
- compact, text, Markdown, and JSON output;
- zero-write initialization preview;
- minimal and complete generation profiles;
- explicit adapter selection;
- minimal context budget and duplicate/generic-content gates;
- user-file ownership preservation and managed source checksums;
- command, lockfile, CI, path-boundary, and contract drift checks;
- compatible CLI and Node.js API entrypoints.

The Development Preview is distributed from the `preview/v0.6` source branch. The package is marked private to prevent accidental npm publication. No v0.6 tag or GitHub Release exists.

## Evidence state

Confirmed product evidence consists of deterministic tests, clean-package installation smoke tests, zero-write snapshots, generated-contract quality checks, and the public Chalk transcript. These demonstrate implemented behavior; they do not demonstrate improved Agent task performance.

Research work exists in a separate private archive so hidden task material is not placed in public Git history. Current blockers are:

- human competitor review is incomplete;
- the formal 36-run Agent pilot has not been run;
- provider authentication, network isolation, and B-arm context generation are not frozen;
- no held-out confirmatory study has been executed.

Accordingly, comparative and performance-gain claims remain blocked. Negative or null results will be retained if the pilot is eventually run.

## Feedback that can change the product now

Early users can provide useful evidence without participating in the formal study by reporting:

- false confirmed facts;
- missed source conflicts;
- unsupported generated commands;
- unexpected writes during preview;
- missed drift;
- minimal contracts that are too long or omit critical boundaries.

## Next release gates

A stable v0.6 and npm publication require a separate release decision after public-source, package, installation, and documented first-run checks pass. Agent-performance language additionally requires the unfinished human review and experimental evidence; it is not a package-release prerequisite.

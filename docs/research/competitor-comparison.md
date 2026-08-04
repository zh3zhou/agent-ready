# Agent-readiness alternatives: public-surface matrix

## Boundary

This document records adjacent public product surfaces and the evidence needed for a fair comparison. It is not a winner table. Feature descriptions attributed to another project are upstream claims unless a dated local reproduction is explicitly published.

The public sources below were last reviewed during the v0.6 development pass. Versions, maintenance state, and entrypoints can change and must be rechecked before making a current comparison.

## Adjacent tools

| Project | Public emphasis | Relevant difference from `agent-ready` | Evidence still needed |
| --- | --- | --- | --- |
| [Kodus Agent Readiness](https://github.com/kodustech/agent-readiness) | Broad language coverage, multiple checks, scores, JSON/CI, and visual reporting. | `agent-ready` does not optimize for check count or a global maturity score; it exposes evidence-backed facts, conflicts, and unknowns. | Reproduce pinned versions on identical repository snapshots and manually review evidence correctness, write behavior, and actionability. |
| [RepoReady](https://github.com/shidesheng0218/repo-ready) | Repository scanning plus context generation and remediation workflows. | This is the closest workflow neighbor. The meaningful comparison is provenance, unsupported inference, ownership, drift, preview behavior, and first-run friction—not feature count. | Exercise a currently published immutable version and publish the exact protocol and raw, sanitized observations. |
| [Ambient AgentReady](https://github.com/ambient-code/agentready) | Research-oriented scoring, reports, levels, and a public leaderboard. | `agent-ready` avoids converting heterogeneous facts into a single opaque score and focuses on compiling a reviewable working contract. | Freeze the evaluated version, scoring definitions, repository population, optional provider behavior, and reproduction environment. |
| [Factory agent-readiness methodology](https://www.factory.ai/news/agent-readiness) | Proprietary multi-signal readiness methodology and reports. | It is an adjacent methodology article rather than a directly interchangeable local CLI surface verified here. | Independent access to prompts, populations, signal definitions, uncertainty, and outcome validation. |

`Not verified here` does not mean a capability is absent. It means the public Development Preview does not yet carry enough reproducible evidence to assert it.

## Fair comparison unit

A useful comparison should report, per pinned repository and tool:

- time to the first useful result, excluding installation;
- whether each judgment identifies a source location;
- unsupported or incorrect inferences found by human review;
- whether recommendations are directly actionable;
- default write surface and the existence of a zero-write preview;
- machine-readable output and reproducibility;
- version, license, network access, and runtime assumptions.

The outputs are not commensurable as a single “winner” score. A scanner, scorer, report generator, and contract compiler can optimize different outcomes.

## Agent-task evidence

Product-surface comparison alone cannot establish that any tool improves coding-Agent work. That claim requires:

1. immutable repository snapshots and original issue tasks;
2. hidden task oracles outside the Agent workspace;
3. identical model, budget, permissions, container, network, and cache rules;
4. separately reported raw task success, required validation, and boundary compliance;
5. complete failures, timeouts, missing telemetry, and repeated-run variability;
6. a frozen analysis plan and held-out confirmatory tasks.

The `agent-ready` human comparison review and formal Agent pilot remain unfinished and private. Therefore the strongest public conclusion is:

> These tools expose adjacent repository-readiness surfaces with materially different product mechanisms; `agent-ready` is testing a minimal, evidence-backed, drift-checked contract approach.

Forbidden wording includes “best,” “winner,” “proven to improve Agent performance,” or any ranking inferred from README claims, readiness scores, synthetic fixtures, or an unrun protocol.

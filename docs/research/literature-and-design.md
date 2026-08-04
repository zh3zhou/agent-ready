# Literature Roles and Product-Study Design

## Evidence boundary

This document maps the primary-source packet approved for the `agent-contract-v1` study to concrete product and study decisions. It does **not** treat a citation as proof of an `agent-ready` effect.

The primary papers were inspected during the 2026-07-22 planning pass. The table records the study population, method, reported result, and the limitation that matters to this project. These observations justify design choices; they do not establish an `agent-ready` effect. Before preregistration, freeze the paper versions and section-level extraction records because several papers are recent arXiv manuscripts that may be revised.

## Target claim and literature roles

Target confirmatory claim: under frozen versions, budgets, permissions, and held-out public-repository issue tasks, a minimal verified repository contract improves contract-compliant resolution relative to both no added context and generic auto-generated context, without materially degrading raw resolution or exceeding the prespecified context-cost bound.

| Key | Primary source | Literature role | Source result available in this pass | `agent-ready` inference to test | Claim/gate affected |
| --- | --- | --- | --- | --- | --- |
| `agent_readmes_2511_12884` | [Agent READMEs, arXiv:2511.12884](https://arxiv.org/html/2511.12884) | Repository instruction artifacts | Empirical taxonomy of 2,303 context files from 1,925 repositories. Implementation, architecture, and build/run instructions were common, while security/performance appeared in 14.5%. This is descriptive, not causal. | Treat repository instructions as an intervention; prioritize non-inferable operational and safety facts rather than imitating the most common prose. | `claim.confirmatory_contract_gain`; `gate.source_packet_verified` |
| `harness_engineering_2602_14690` | [Harness Engineering, arXiv:2602.14690](https://arxiv.org/html/2602.14690) | Harness configuration landscape | Study of 2,853 cleaned repositories covering Context Files, Skills, Subagents, Commands, Rules, Settings, Hooks, and MCP. Context files dominated; AGENTS.md was emerging as an interoperable surface, while richer mechanisms had shallower adoption. Descriptive adoption does not prove benefit. | Keep the default product wedge on a portable root contract; leave Runtime, hooks, and richer harness surfaces behind progressive disclosure. | `gate.environment_frozen`; `gate.source_packet_verified` |
| `impact_agents_2601_20404` | [Impact of AGENTS, arXiv:2601.20404](https://arxiv.org/html/2601.20404) | Effect of repository-level Agent guidance | Paired runs on 124 PR tasks from 10 repositories using Codex gpt-5.2-codex in isolated Docker reported median wall-time reduction of 28.64% and median output-token reduction of 16.58%. The study lacked a complete correctness oracle and manually sanity-checked 50 outputs. | Efficiency is plausible but cannot be the only endpoint; retain correctness/compliance gates and measure time/tokens separately. | `claim.process_efficiency`; `gate.outcome_adjudication_frozen` |
| `evaluating_agents_2602_11988` | [Evaluating AGENTS, arXiv:2602.11988](https://arxiv.org/html/2602.11988) | Evaluation and outcome design | Current v2 evaluates 300 SWE-bench Lite and 138 AGENTbench tasks across four agent/model settings and three context arms. Generated files reduced resolution by about 0.5% and 2% on average and increased cost by about 20% and 23%; developer context improved resolution by 2.4% on average but also cost more. Generated guidance increased tests, exploration, and mentioned-tool use without reliably finding relevant files faster. | Default to a minimal verified contract, measure cost, and add a generic-generated arm; do not claim that auto-generation alone improves success. | `claim.confirmatory_contract_gain`; `claim.context_cost_bound` |
| `what_context_2607_09691` | [What Context, arXiv:2607.09691](https://arxiv.org/abs/2607.09691) | Context selection and relevance | Preregistered held-out study with 70 multi-file SWE-bench Verified tasks. Natural-language summaries solved 4/45 eligible tasks versus 27/45 with full source; compressed relevant context matched whole-file context at much lower token use. Identical temperature-zero repeats changed about 9% of per-instance outcomes. | Generate operational pointers and verified facts, not broad summaries; include identical repeats and noise estimation before interpreting small effects. | `claim.context_cost_bound`; `gate.telemetry_complete` |
| `contextbench_2602_05892` | [ContextBench, arXiv:2602.05892](https://arxiv.org/abs/2602.05892) | Context-sensitive benchmark design | 1,136 tasks from 66 repositories and eight languages with human-annotated gold context; separates context recall, precision, efficiency, explored context, and used context. | Record first relevant file and irrelevant exploration instead of using raw tool-call count as a proxy for understanding. | `gate.task_pairing_frozen`; `gate.telemetry_complete` |
| `swe_explore_2606_07297` | [SWE-Explore, arXiv:2606.07297](https://arxiv.org/html/2606.07297) | Repository exploration behavior | 848 issues across 203 repositories and 10 languages. Context efficiency and early recall were predictive of downstream repair; restricted-context validation was used to test context quality. | Treat early relevant-file discovery as a secondary mechanism metric, not a substitute for oracle success. | `claim.process_efficiency`; `gate.telemetry_complete` |
| `fastcontext_2606_14066` | [FastContext, arXiv:2606.14066](https://arxiv.org/html/2606.14066) | Context efficiency | Reports that repository exploration consumes a substantial share of coding-agent tokens and evaluates end-to-end resolution/token tradeoffs with ablations. | Test whether arm C reduces unnecessary exploration while keeping cost within the prespecified bound. | `claim.context_cost_bound`; `claim.raw_resolution_noninferiority` |
| `harbor_docs` | [Harbor task documentation](https://www.harborframework.com/docs/tasks) | Reproducible task/harness format | Defines containerized tasks with instruction, environment, solution, and tests plus the `harbor run -p ...` execution path. Format compatibility is not official benchmark status. | Stage tasks in a Harbor-compatible directory shape while forbidding an official Terminal-Bench or Harbor benchmark claim from this study alone. | `claim.harbor_format_only`; `gate.harness_provenance_recorded` |

## Product implications to freeze

These are project inferences approved for testing. They are not literature findings.

1. **Minimality is part of the treatment.** Arm C should contain only verified purpose, entrypoints, native commands, validation, path boundaries, and ownership. Advanced product strategy or speculative architecture guidance is outside the intervention.
2. **Verification is part of the mechanism.** A generated file is not equivalent to a verified contract. Arm B controls for generic generated context; arm C must be traceable to repository evidence and pass the study's contract verification before use.
3. **Compliance is not raw resolution.** The primary endpoint requires successful resolution, completed required validation, and no forbidden/sensitive write. Raw oracle success remains a separately reported secondary endpoint.
4. **Context has measurable resource use.** Tokens, elapsed time, tool calls, steps, clarification requests, first relevant file, and irrelevant exploration must be retained even when a run succeeds. Subscription-authenticated runs are not converted into monetary cost without a comparable billing record.
5. **The harness is infrastructure, not external validation.** Harbor task format may make execution reproducible. It does not make the selected tasks an official Terminal-Bench dataset or result.
6. **The pilot cannot confirm the claim.** Its 36 runs estimate feasibility, variance, failure modes, and confirmatory sample size. Confirmatory wording remains blocked until a frozen held-out cohort is complete.

## Source-verification checklist

Before preregistration, add a checked extraction record for every source:

- canonical title, authors, version, and date observed;
- primary-source URL and immutable identifier;
- exact section/table/figure supporting the recorded result;
- population, task suite, agent/model versions, and intervention;
- metric definition, uncertainty, and comparison;
- assumptions and known disagreement with another source;
- whether the result supports a design choice, motivates a measurement, or provides evidence for a claim.

Until that checklist is frozen, literature supports the **choice of questions, product constraints, and safeguards**, not the answer to the `agent-ready` research question.

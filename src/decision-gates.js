export function impactedGatesForDecision(id) {
  const impacts = {
    "residual-risk:ci-drift:command_drift": ["remote-ci-ready", "decisions-resolved", "lab-completion-ready", "claims-supported"],
    "live-agent-evidence": ["live-agent-pair-ready", "external-calibration-ready", "decisions-resolved", "lab-completion-ready", "claims-supported"],
    "external-benchmark-runner": ["official-benchmark-ready", "external-calibration-ready", "decisions-resolved", "lab-completion-ready", "claims-supported"],
    "ci-workflow-integration": ["remote-ci-ready", "decisions-resolved", "lab-completion-ready", "claims-supported"]
  };
  return impacts[id] ?? ["decisions-resolved", "lab-completion-ready"];
}

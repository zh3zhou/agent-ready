export const FAILURE_TAXONOMY = {
  documentation_missing: "Documentation is missing or too thin for agent bootstrap.",
  command_drift: "Documented or configured command does not match package scripts.",
  path_misread: "Likely path or module boundary confusion.",
  package_manager_error: "Package manager is missing, ambiguous, or contradicted.",
  validation_omitted: "Validation commands are absent or not required.",
  boundary_violation: "Generated/readonly/sensitive boundaries are unclear.",
  context_pollution: "Agent entrypoint is too long or unfocused."
};

# Chalk audit-to-contract demo transcript

- Repository: `chalk/chalk`
- Pre-fix commit: `fc809b686d5048d56fec3a5d96d1ad57dee193bf`
- Flow: `audit → init --preview → isolated init → check`
- Recorded command time: 1347 ms (installation and narration excluded)
- Original repository write surface: none; initialization ran only in a disposable copy.

This transcript is a product demonstration, not Agent-performance or competitor evidence.

## audit

Command: `agent-ready audit --path [CHALK_SOURCE] --format text`

Exit: 0; duration: 294 ms.

```text
Repository evidence audit: chalk
Type: library | Files scanned: 34

Confirmed (5)
- Package manifest: package.json [evidence: evidence.package-json.package-json]
- Package name: chalk [evidence: evidence.package-json.package-json.name]
- Package script: bench: matcha benchmark.js [evidence: evidence.package-script.package-json.scripts-bench]
- Package script: test: xo && c8 ava && tsd [evidence: evidence.package-script.package-json.scripts-test, evidence.ci-command.github-workflows-main-yml]
- Declared entrypoints: {"main":"./source/index.js","exports":"./source/index.js"} [evidence: evidence.package-entrypoint.package-json.main, evidence.package-entrypoint.package-json.exports]

Conflicts (0)
- None

Unknown (4)
- No package-manager declaration or lockfile was found; a default package manager was not inferred.
- No native build script is declared in package.json. [evidence: evidence.package-json.package-json.scripts]
- No native lint script is declared in package.json. [evidence: evidence.package-json.package-json.scripts]
- No structured agent.project.yaml contract was found, so declared path boundaries cannot be verified.

Top actions (4)
1. [high/low friction] Declare the package manager: Declare packageManager in package.json or commit the intended lockfile.
2. [medium/low friction] Review and initialize an agent contract: Review the audit, then initialize a structured contract without guessing unknown facts.
3. [low/medium friction] Confirm a missing validation command: Confirm whether build validation exists; do not generate a command until it is declared. [evidence: evidence.package-json.package-json.scripts]
4. [low/medium friction] Confirm a missing validation command: Confirm whether lint validation exists; do not generate a command until it is declared. [evidence: evidence.package-json.package-json.scripts]

Evidence (8)
- evidence.package-json.package-json: package.json (package-json)
- evidence.package-json.package-json.name: package.json#name (package-json)
- evidence.ci-command.github-workflows-main-yml: .github/workflows/main.yml (ci-command)
- evidence.package-script.package-json.scripts-bench: package.json#scripts.bench (package-script)
- evidence.package-script.package-json.scripts-test: package.json#scripts.test (package-script)
- evidence.package-json.package-json.scripts: package.json#scripts (package-json)
… 2 lines omitted
```

## preview

Command: `agent-ready init --path [CHALK_SOURCE] --preview --profile minimal --adapters agents`

Exit: 0; duration: 333 ms.

```text
Initialization preview: create (minimal)
Adapters: agents
Files:
- create agent.project.yaml (contract; 58 lines, 1112 bytes)
- create AGENTS.md (generated; 13 lines, 297 bytes)
Evidence:
- project.entrypoints: package.json#bin|main|module
- paths.readonly: package.json dependency boundary policy
- paths.sensitive: .github/workflows/main.yml
Unknowns omitted from generated facts:
- environment.packageManager: Package-manager evidence is absent or conflicting, so no executable package command was generated.
- validation.required: No verified executable lint or test command could be produced from repository evidence.
Quality: 1 generated files, 0 duplicate rules, minimal budget passed.
No files were written.
```

## init

Command: `agent-ready init --path [DISPOSABLE_COPY] --profile minimal --adapters agents`

Exit: 0; duration: 432 ms.

```text
{
  "project": {
    "name": "chalk",
    "type": "library",
    "summary": "Agent-ready repository contract generated from local scan.",
    "primaryLanguage": "typescript",
    "entrypoints": [
      "./source/index.js"
    ]
  },
  "generated": true,
  "profile": "minimal",
  "adapters": [
    "agents"
  ],
  "labEnabled": false
}
```

## check

Command: `agent-ready check --path [DISPOSABLE_COPY] --json`

Exit: 0; duration: 288 ms.

```text
{
  "schemaVersion": "0.2.0",
  "kind": "agent-ready-check",
  "createdAt": "2026-07-23T14:42:29.373Z",
  "root": "[DISPOSABLE_COPY]",
  "mode": "default",
  "strict": false,
  "ok": true,
  "readiness": {
    "schemaVersion": "0.2.0",
    "kind": "agent-ready-readiness-snapshot",
    "product": {
      "ready": true,
      "contractValid": true,
      "adaptersCurrent": true,
      "validationPlanValid": true,
      "doctorBlockingFindings": 0,
      "blockers": []
    },
    "lab": {
      "enabled": false,
      "local": false,
      "live": false,
      "officialBenchmark": false,
      "externalCalibration": false,
      "freshness": false,
      "auditComplete": false
    },
    "ci": {
      "localStrict": false,
      "remoteWorkflow": true,
      "remoteReady": false
… 240 lines omitted
```

## Generated minimal contract

```markdown
<!-- generated_by: agent-ready -->
<!-- adapter_target: agents -->
<!-- source_checksum: 971c44e3f1eff0bc -->
# AGENTS.md

## Contract
- Source of truth: `agent.project.yaml`.
- Entrypoint: `./source/index.js`.

## Path Boundaries
- Readonly: `node_modules/**`
- Sensitive: `.github/workflows/**`
```

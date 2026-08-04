# Security Policy

## Reporting a vulnerability

Do not include secrets, private repository contents, or a working exploit in a public issue.

Use GitHub's private vulnerability reporting for this repository when it is available. If that channel is unavailable, open a minimal public issue asking the maintainer for a private contact channel without disclosing the vulnerability details.

Include:

- the affected `agent-ready` version or commit;
- the operating system and Node.js version;
- the command or API surface involved;
- the expected and observed boundary behavior;
- a sanitized reproduction that contains no credentials or private source.

The highest-priority reports are unintended writes, ownership-boundary bypasses, path traversal or symlink escapes, secret exposure, command execution beyond declared validation, and unsafe Runtime apply behavior.

## Supported versions

Security fixes target the latest published release and the current default branch. Older release lines may require upgrading before a fix is available.

## Product boundary

Normal `audit`, `init --preview`, `init`, `generate`, `doctor`, and `check` operations do not require a live Agent. The optional Runtime has a separate bounded task, validation, approval, and apply contract; suspected bypasses of that contract should be reported as security issues.

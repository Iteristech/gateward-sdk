# Security Policy

This SDK holds people's sessions and, on a server, an API key. Please report a vulnerability in private.

## Reporting a vulnerability

**Do not put the details in a public issue.** Use **Security → Report a vulnerability** in this repository: only its maintainers see the
report. If you don't see that button, open an issue that says only that
you have a security report, with no details, and a maintainer will give you a private channel.

Tell us the version, the runtime (browser, Node, edge), how to reproduce it and what someone could do with it. You will hear from us within
**3 business days**, and again when the fix ships. Please give us reasonable time to release before any disclosure.

## Supported versions

Fixes go out in a new version of the latest minor. Older ones get no patches.

## What is in scope

- What this package does with tokens, API keys, one-time codes and personal data: where they are stored, sent, logged or shown in errors.
- Token verification (`verifyToken`, `JwtVerifier`), redirects (`safeNext`) and the session across tabs.
- The release workflow.

Known and documented: `createWebStorage()` keeps the tokens in `localStorage`, where a script injected into your page can read them.

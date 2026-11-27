# Security

## Supported versions

Only the latest release gets security fixes. Please update before reporting.

## Reporting a vulnerability

Report it privately with GitHub's form:
https://github.com/rickysinghmba/openclaw-plugin-testkit/security/advisories/new

Please don't open a public issue for a vulnerability.

The kit runs `openclaw` and `npm pack` on your machine and starts servers on `127.0.0.1` only.
Reports about anything that could touch the real OpenClaw state directory, listen on another
network interface, or leak the sandbox gateway token are especially welcome.

You should get a reply within a week. Fixes are released as a new version, with a note in
[CHANGELOG.md](CHANGELOG.md).

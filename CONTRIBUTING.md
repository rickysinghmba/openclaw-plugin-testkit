# Contributing

Thanks for helping. Bug reports, results on other OpenClaw versions and platforms, and small
focused changes are all welcome.

## Reporting a bug

Open an issue with the bug report form. The OpenClaw version, your operating system and the
output of the failing command save a round of questions. Remove tokens and private paths from
anything you paste.

For a security problem, don't open a public issue. See [SECURITY.md](SECURITY.md).

## Making a change

```bash
npm install
npm test
```

`npm test` builds the kit and runs the unit tests. To also run the end-to-end tests, point
`OPENCLAW_BIN` at an OpenClaw executable or `openclaw.mjs`. They take a few minutes.

- Keep a pull request to one change, and add or update a test for it.
- The kit must never read or write the real OpenClaw state directory. Anything that runs
  `openclaw` goes through the sandbox.
- No runtime dependencies. The kit uses only Node's standard library.
- Update `README.md` when the API changes, and add a line to `CHANGELOG.md`.
- For anything larger than a bug fix, open an issue first. The [roadmap](ROADMAP.md) shows what
  is planned.

## Using AI tools

AI-assisted changes are fine. Say so in the pull request, and only send code you have run and
understand.

## Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).

# Changelog

Notable changes to this project. Versions follow [semantic versioning](https://semver.org).

## 0.1.0 - unreleased

- First version: an isolated OpenClaw sandbox (install a plugin from a folder or tarball, check
  it loads, set config, run an agent turn, run a gateway), a stub OpenAI-compatible chat model with text and tool-call
  replies,
  and the `openclaw-plugin-testkit smoke` command.
- Each sandbox reserves its own gateway port and writes it to the sandbox config, so `openclaw`
  commands never look for a gateway on the default port, where your real gateway may be running.

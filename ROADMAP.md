# Roadmap

Plans, not promises. Please open an issue if something here matters to you or is missing.

## Shipped

- 0.1.0 on npm: throwaway OpenClaw sandboxes, a stub model with text and tool-call replies, and
  the `smoke` command.
- Used by the end-to-end tests of
  [openclaw-ntfy](https://github.com/rickysinghmba/openclaw-ntfy) and
  [openclaw-caldav](https://github.com/rickysinghmba/openclaw-caldav).

## Now

- Test against more OpenClaw versions (2026.10.34 and the current release).
- A way to wait for a channel to connect that does not depend on log lines, which are not
  printed at the default log level.

## Next

- A helper for channel plugins: send an inbound message and wait for the reply.
- A stub transcription endpoint, for testing voice messages without a real speech model.
- Stub endpoints for embeddings and image generation, for provider plugins.
- Run the same test against several OpenClaw versions in one command.

## Later

- A reusable GitHub Action.
- Faster runs by reusing one sandbox across tests.
- Template testing: add a Template to a sandbox and check the agent it creates.

## Not planned

- Calling real models. The point of the kit is tests that are free and repeatable.

# Roadmap

Plans, not promises. Please open an issue if something here matters to you or is missing.

## Now

- Publish to npm.
- Test against more OpenClaw versions (2026.10.34 and the current release) and on Linux.

## Next

- Tool calls in the stub model, so tests can check that an agent calls a plugin's tool.
- Stub endpoints for embeddings, audio transcription and image generation, for provider plugins.
- A helper for channel plugins: send an inbound message and wait for the reply.
- Run the same test against several OpenClaw versions in one command.

## Later

- A reusable GitHub Action.
- Faster runs by reusing one sandbox across tests.

## Not planned

- Calling real models. The point of the kit is tests that are free and repeatable.

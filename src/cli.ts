#!/usr/bin/env node
import { createSandbox } from "./sandbox.js";
import { startStubModel } from "./stub-model.js";

const HELP = `openclaw-plugin-testkit: test an OpenClaw plugin in a throwaway OpenClaw

Usage:
  openclaw-plugin-testkit smoke [plugin-dir-or-tgz] [options]

Packs the plugin, installs it into an isolated OpenClaw, and checks that it
loads. Your real OpenClaw installation is never touched.

Options:
  --gateway          Also start a gateway and check the plugin survives startup
  --agent-turn       Also run one agent turn against a stub model (no real model is called)
  --openclaw <path>  OpenClaw executable or openclaw.mjs (default: OPENCLAW_BIN,
                     the project's openclaw package, then PATH)
  --keep             Keep the sandbox directory for debugging
  -h, --help         Show this help
`;

async function main(argv: string[]): Promise<number> {
  const args = [...argv];
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    console.log(HELP);
    return args.length === 0 ? 1 : 0;
  }
  const command = args.shift();
  if (command !== "smoke") {
    console.error(`Unknown command "${command}".\n\n${HELP}`);
    return 1;
  }
  let source = ".";
  let openclawBin: string | undefined;
  let withGateway = false;
  let withAgentTurn = false;
  let keep = false;
  while (args.length > 0) {
    const arg = args.shift()!;
    if (arg === "--gateway") withGateway = true;
    else if (arg === "--agent-turn") withAgentTurn = true;
    else if (arg === "--keep") keep = true;
    else if (arg === "--openclaw") {
      openclawBin = args.shift();
      if (!openclawBin) {
        console.error("--openclaw needs a path");
        return 1;
      }
    } else if (arg.startsWith("-")) {
      console.error(`Unknown option "${arg}".\n\n${HELP}`);
      return 1;
    } else source = arg;
  }

  const step = (text: string) => console.log(`• ${text}`);
  const sandbox = await createSandbox({ ...(openclawBin ? { openclawBin } : {}), keep });
  const stub = withAgentTurn ? await startStubModel({ reply: "testkit stub reply" }) : undefined;
  try {
    step(`OpenClaw ${await sandbox.version()} in ${sandbox.stateDir}`);
    const installed = await sandbox.installPlugin(source);
    step(`installed plugin "${installed.id}"`);
    const plugin = await sandbox.assertPluginLoaded(installed.id);
    step(`plugin loaded (version ${String(plugin.version ?? "unknown")})`);
    if (stub) {
      await sandbox.useStubModel(stub);
      const turn = await sandbox.agentTurn("Say hello.");
      if (stub.requests.length === 0) {
        throw new Error("the agent turn did not reach the stub model");
      }
      step(`agent turn reached the stub model and replied: ${JSON.stringify(turn.text.slice(0, 80))}`);
    }
    if (withGateway) {
      const gateway = await sandbox.startGateway();
      step(`gateway ready on port ${gateway.port}`);
      const failure = gateway
        .logs()
        .split("\n")
        .find((line) => line.includes(installed.id) && /failed to load|load failed|register failed/i.test(line));
      if (failure) {
        throw new Error(`gateway reported a problem with the plugin: ${failure}`);
      }
      await sandbox.assertPluginLoaded(installed.id);
      step("plugin still loaded with the gateway running");
    }
    console.log("PASS");
    return 0;
  } catch (error) {
    console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await stub?.close();
    await sandbox.cleanup();
    if (keep) {
      console.log(`sandbox kept at ${sandbox.stateDir}`);
    }
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);

// End-to-end tests against a real OpenClaw. They run when OPENCLAW_BIN is set
// (a path to the openclaw executable or openclaw.mjs) and are skipped otherwise.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox, startStubModel } from "../dist/index.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const skip = process.env.OPENCLAW_BIN ? false : "set OPENCLAW_BIN to run the end-to-end tests";

test("installs a plugin, runs an agent turn on the stub model, and runs a gateway", { skip, timeout: 900_000 }, async (t) => {
  const sandbox = await createSandbox();
  const stub = await startStubModel({ reply: (request) => `echo:${request.userText.includes("marker-123") ? "saw-marker" : "no-marker"}` });
  t.after(async () => {
    await stub.close();
    await sandbox.cleanup();
    assert.equal(existsSync(sandbox.stateDir), false, "cleanup removes the sandbox directory");
  });

  assert.match(await sandbox.version(), /^\d{4}\.\d+\.\d+/);
  // The sandbox has its own gateway port, so the CLI never looks for a gateway on
  // OpenClaw's default port, where the user's real gateway may be listening.
  assert.ok(sandbox.gatewayPort > 0);
  assert.notEqual(sandbox.gatewayPort, 18789);
  const configuredPort = await sandbox.cli(["config", "get", "gateway.port"]);
  assert.match(configuredPort.stdout, new RegExp(String(sandbox.gatewayPort)));
  const installed = await sandbox.installPlugin(join(fixtures, "hello-plugin"));
  assert.equal(installed.id, "testkit-hello");
  const plugin = await sandbox.assertPluginLoaded("testkit-hello");
  assert.equal(plugin.version, "0.0.1");

  await sandbox.useStubModel(stub);
  const turn = await sandbox.agentTurn("Please repeat marker-123.");
  assert.equal(turn.text, "echo:saw-marker");
  assert.ok(stub.requests.length >= 1);

  const gateway = await sandbox.startGateway();
  assert.equal(gateway.port, sandbox.gatewayPort);
  assert.match(gateway.logs(), /\[gateway\] ready/);
  // The CLI keeps working while the gateway owns the state directory.
  await sandbox.setConfig("agents.defaults.model.primary", stub.modelRef);
  await sandbox.assertPluginLoaded("testkit-hello");
  await assert.rejects(gateway.waitForLog("this line never appears", 200), /did not log/);
  await gateway.stop();
});

test("a plugin that throws while loading is reported, not passed", { skip, timeout: 600_000 }, async (t) => {
  const sandbox = await createSandbox();
  t.after(() => sandbox.cleanup());
  await assert.rejects(async () => {
    const installed = await sandbox.installPlugin(join(fixtures, "broken-plugin"));
    await sandbox.assertPluginLoaded(installed.id);
  });
});

test("a failing command throws with OpenClaw's output, unless allowFailure is set", { skip, timeout: 300_000 }, async (t) => {
  const sandbox = await createSandbox();
  t.after(() => sandbox.cleanup());
  await assert.rejects(sandbox.cli(["plugins", "inspect", "no-such-plugin-xyz", "--json"]), /exited with code/);
  const result = await sandbox.cli(["plugins", "inspect", "no-such-plugin-xyz", "--json"], { allowFailure: true });
  assert.notEqual(result.code, 0);
});

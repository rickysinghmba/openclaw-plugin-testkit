import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { StubModel } from "./stub-model.js";

export type CliResult = { code: number; stdout: string; stderr: string; output: string };

export type SandboxOptions = {
  /**
   * OpenClaw to test against: a path to the `openclaw` executable or to
   * `openclaw.mjs`. Default: `OPENCLAW_BIN`, then the `openclaw` package
   * installed in the current project, then `openclaw` on PATH.
   */
  openclawBin?: string;
  /** Directory used to find the project's `openclaw` package. Default: process.cwd(). */
  cwd?: string;
  /** Extra environment variables for every OpenClaw command. */
  env?: Record<string, string | undefined>;
  /** Keep the state directory after cleanup(), for debugging. */
  keep?: boolean;
};

export type CliOptions = {
  /** Default 180 seconds. */
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  /** Return the result instead of throwing when the command exits non-zero. */
  allowFailure?: boolean;
};

export type GatewayOptions = {
  /** Default: a free port. */
  port?: number;
  env?: Record<string, string | undefined>;
  /** How long to wait for "[gateway] ready". Default 180 seconds. */
  readyTimeoutMs?: number;
};

export type Gateway = {
  readonly port: number;
  readonly pid: number | undefined;
  /** Everything the gateway has printed so far. */
  logs(): string;
  /** Resolves with the first log line (past or future) that matches. */
  waitForLog(pattern: RegExp | string, timeoutMs?: number): Promise<string>;
  stop(): Promise<void>;
};

export type InstalledPlugin = { id: string; tarball: string; output: string };

export type Sandbox = {
  /** The isolated OpenClaw state directory. Your real ~/.openclaw is never touched. */
  readonly stateDir: string;
  /** Token the sandbox gateway requires; the CLI reads it from the sandbox config. */
  readonly gatewayToken: string;
  /** Port reserved for the sandbox gateway, so the CLI never looks for one on the default port. */
  readonly gatewayPort: number;
  /** Runs `openclaw <args>` inside the sandbox. Throws on a non-zero exit unless allowFailure is set. */
  cli(args: readonly string[], options?: CliOptions): Promise<CliResult>;
  /** Runs a command that prints JSON and returns the parsed value. */
  cliJson<T = unknown>(args: readonly string[], options?: CliOptions): Promise<T>;
  /** OpenClaw's version string, for example "2026.11.9". */
  version(): Promise<string>;
  /** Sets a config value. Objects and arrays are sent as JSON; strings are sent as they are. */
  setConfig(path: string, value: unknown): Promise<void>;
  /** Points the default agent model at a stub model. */
  useStubModel(stub: StubModel): Promise<void>;
  /**
   * Installs a plugin from a project directory (it is packed with `npm pack`,
   * so `prepack` runs and the real published files are tested) or a .tgz.
   */
  installPlugin(source: string): Promise<InstalledPlugin>;
  /** The plugin's entry from `openclaw plugins inspect --runtime --json`. */
  inspectPlugin(id: string): Promise<Record<string, unknown>>;
  /** Throws, with OpenClaw's diagnostics, unless the plugin's status is "loaded". */
  assertPluginLoaded(id: string): Promise<Record<string, unknown>>;
  /** Runs one agent turn in-process (`openclaw agent --local`) and returns the reply text. */
  agentTurn(message: string, options?: { sessionId?: string; timeoutMs?: number }): Promise<{ text: string; raw: unknown }>;
  /** Starts a gateway on loopback and waits until it is ready. */
  startGateway(options?: GatewayOptions): Promise<Gateway>;
  /** Stops any gateway and deletes the state directory (unless `keep` was set). */
  cleanup(): Promise<void>;
};

type Launcher = { command: string; prefix: string[] };

function resolveLauncher(options: SandboxOptions): Launcher {
  const explicit = options.openclawBin ?? process.env.OPENCLAW_BIN;
  if (explicit) {
    return /\.(mjs|cjs|js)$/.test(explicit)
      ? { command: process.execPath, prefix: [resolve(explicit)] }
      : { command: explicit, prefix: [] };
  }
  try {
    const require = createRequire(join(resolve(options.cwd ?? process.cwd()), "package.json"));
    const entry = join(dirname(require.resolve("openclaw/package.json")), "openclaw.mjs");
    if (existsSync(entry)) {
      return { command: process.execPath, prefix: [entry] };
    }
  } catch {
    // Not installed in the project: fall back to PATH.
  }
  return { command: "openclaw", prefix: [] };
}

function run(
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number },
): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, [...args], { env: options.env, cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk;
      output += chunk;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk;
      output += chunk;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out after ${options.timeoutMs} ms: ${command} ${args.join(" ")}\n${output.slice(-2000)}`));
    }, options.timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`could not run ${command}: ${error.message}`));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? -1, stdout, stderr, output });
    });
  });
}

/** Parses the first JSON value in command output, skipping any log lines before it. */
export function parseJsonOutput<T = unknown>(text: string): T {
  for (let start = 0; start < text.length; start++) {
    const char = text[start];
    if (char !== "{" && char !== "[") {
      continue;
    }
    // Only consider a brace that begins a line: log lines can contain braces.
    if (start > 0 && text[start - 1] !== "\n") {
      continue;
    }
    for (let end = text.length; end > start; end--) {
      const last = text[end - 1];
      if (last !== "}" && last !== "]") {
        continue;
      }
      try {
        return JSON.parse(text.slice(start, end)) as T;
      } catch {
        // Try a shorter candidate.
      }
    }
  }
  throw new Error(`no JSON found in command output:\n${text.slice(0, 2000)}`);
}

async function freePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolvePromise(port));
    });
  });
}

function findText(value: unknown): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  if (Array.isArray(value)) {
    const parts = value.map((item) => findText(item)).filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key of ["text", "reply", "output", "content", "message"]) {
    if (typeof record[key] === "string" && record[key]) {
      return record[key] as string;
    }
  }
  for (const key of ["payloads", "replies", "result", "response", "outputs", "messages"]) {
    const nested = findText(record[key]);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

/**
 * Creates an isolated OpenClaw: its own state directory, config, plugins and
 * gateway token. Nothing is read from or written to your real installation.
 */
export async function createSandbox(options: SandboxOptions = {}): Promise<Sandbox> {
  const launcher = resolveLauncher(options);
  const stateDir = await mkdtemp(join(tmpdir(), "openclaw-testkit-"));
  const packDir = join(stateDir, "testkit-packs");
  await mkdir(packDir, { recursive: true });
  const gatewayToken = randomBytes(24).toString("hex");
  const baseEnv: NodeJS.ProcessEnv = { ...process.env, ...options.env, OPENCLAW_STATE_DIR: stateDir };
  const gateways = new Set<{ stop(): Promise<void> }>();
  let sessionCounter = 0;

  const cli: Sandbox["cli"] = async (args, cliOptions = {}) => {
    const result = await run(launcher.command, [...launcher.prefix, ...args], {
      env: { ...baseEnv, ...cliOptions.env },
      timeoutMs: cliOptions.timeoutMs ?? 180_000,
    });
    if (result.code !== 0 && !cliOptions.allowFailure) {
      throw new Error(`openclaw ${args.join(" ")} exited with code ${result.code}:\n${result.output.slice(-4000)}`);
    }
    return result;
  };

  const cliJson: Sandbox["cliJson"] = async (args, cliOptions) => {
    const result = await cli(args, cliOptions);
    return parseJsonOutput(result.stdout || result.output);
  };

  const setConfig: Sandbox["setConfig"] = async (path, value) => {
    await cli(["config", "set", path, typeof value === "string" ? value : JSON.stringify(value)]);
  };

  // A local gateway with its own port and token. The port matters even before a
  // gateway is started: without it the CLI looks for a gateway on OpenClaw's
  // default port, which is where the user's real gateway listens. The CLI reads
  // both values from the sandbox config, so commands keep working while the
  // sandbox gateway is running.
  const gatewayPort = await freePort();
  await setConfig("gateway", { mode: "local", port: gatewayPort, auth: { mode: "token", token: gatewayToken } });

  const sandbox: Sandbox = {
    stateDir,
    gatewayToken,
    gatewayPort,
    cli,
    cliJson,
    setConfig,
    async version() {
      const { stdout } = await cli(["--version"]);
      return /\d{4}\.\d+\.\d+[^\s)]*/.exec(stdout)?.[0] ?? stdout.trim();
    },
    async useStubModel(stub) {
      await setConfig("models", stub.modelsConfig());
      await setConfig("agents.defaults.model.primary", stub.modelRef);
    },
    async installPlugin(source) {
      const path = resolve(source);
      let tarball = path;
      if (statSync(path).isDirectory()) {
        const before = new Set(readdirSync(packDir));
        const packed = await run("npm", ["pack", "--pack-destination", packDir], {
          env: process.env,
          cwd: path,
          timeoutMs: 600_000,
        });
        if (packed.code !== 0) {
          throw new Error(`npm pack failed in ${path}:\n${packed.output.slice(-4000)}`);
        }
        const created = readdirSync(packDir).filter((name) => name.endsWith(".tgz") && !before.has(name));
        if (created.length !== 1) {
          throw new Error(`expected npm pack to create one tarball in ${packDir}, found ${created.length}`);
        }
        tarball = join(packDir, created[0]!);
      }
      const result = await cli(["plugins", "install", `npm-pack:${tarball}`, "--force", "--accept-capabilities"], {
        timeoutMs: 600_000,
      });
      let id = /Installed plugin: (\S+)/.exec(result.output)?.[1];
      if (!id && statSync(path).isDirectory() && existsSync(join(path, "openclaw.plugin.json"))) {
        id = (JSON.parse(readFileSync(join(path, "openclaw.plugin.json"), "utf8")) as { id?: string }).id;
      }
      if (!id) {
        throw new Error(`could not tell which plugin was installed:\n${result.output.slice(-2000)}`);
      }
      return { id, tarball, output: result.output };
    },
    async inspectPlugin(id) {
      const data = await cliJson<Record<string, unknown>>(["plugins", "inspect", id, "--runtime", "--json"]);
      return (data.plugin as Record<string, unknown> | undefined) ?? data;
    },
    async assertPluginLoaded(id) {
      const plugin = await sandbox.inspectPlugin(id);
      if (plugin.status !== "loaded") {
        throw new Error(
          `plugin "${id}" is not loaded (status: ${String(plugin.status)}):\n${JSON.stringify(plugin, null, 2).slice(0, 4000)}`,
        );
      }
      return plugin;
    },
    async agentTurn(message, turnOptions = {}) {
      sessionCounter += 1;
      const raw = await cliJson([
        "agent",
        "--local",
        "--json",
        "--session-id",
        turnOptions.sessionId ?? `testkit-${sessionCounter}`,
        "-m",
        message,
      ], { timeoutMs: turnOptions.timeoutMs ?? 300_000 });
      return { text: findText(raw) ?? "", raw };
    },
    async startGateway(gatewayOptions = {}) {
      const port = gatewayOptions.port ?? gatewayPort;
      if (port !== gatewayPort) {
        await setConfig("gateway.port", port);
      }
      const child: ChildProcess = spawn(
        launcher.command,
        [...launcher.prefix, "gateway", "run", "--port", String(port), "--bind", "loopback", "--auth", "token", "--token", gatewayToken],
        { env: { ...baseEnv, ...gatewayOptions.env }, stdio: ["ignore", "pipe", "pipe"] },
      );
      let log = "";
      let exited: number | null | undefined;
      const watchers = new Set<() => void>();
      const onData = (chunk: Buffer) => {
        log += chunk;
        for (const watcher of [...watchers]) {
          watcher();
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      const closed = new Promise<void>((resolveClosed) => {
        child.once("close", (code) => {
          exited = code;
          for (const watcher of [...watchers]) {
            watcher();
          }
          resolveClosed();
        });
      });
      child.once("error", (error) => {
        log += `\n[testkit] could not start gateway: ${error.message}\n`;
        exited = -1;
        for (const watcher of [...watchers]) {
          watcher();
        }
      });

      const waitForLog: Gateway["waitForLog"] = (pattern, timeoutMs = 60_000) =>
        new Promise<string>((resolveLine, reject) => {
          const find = () => {
            for (const line of log.split("\n")) {
              if (typeof pattern === "string" ? line.includes(pattern) : pattern.test(line)) {
                return line;
              }
            }
            return undefined;
          };
          const check = () => {
            const line = find();
            if (line !== undefined) {
              done();
              resolveLine(line);
            } else if (exited !== undefined) {
              done();
              reject(new Error(`gateway exited (code ${String(exited)}) before logging ${String(pattern)}:\n${log.slice(-4000)}`));
            }
          };
          const timer = setTimeout(() => {
            done();
            reject(new Error(`gateway did not log ${String(pattern)} within ${timeoutMs} ms:\n${log.slice(-4000)}`));
          }, timeoutMs);
          const done = () => {
            clearTimeout(timer);
            watchers.delete(check);
          };
          watchers.add(check);
          check();
        });

      const gateway: Gateway = {
        port,
        pid: child.pid,
        logs: () => log,
        waitForLog,
        async stop() {
          gateways.delete(gateway);
          if (exited !== undefined) {
            return;
          }
          child.kill("SIGTERM");
          const killTimer = setTimeout(() => child.kill("SIGKILL"), 20_000);
          await closed;
          clearTimeout(killTimer);
        },
      };
      gateways.add(gateway);
      try {
        await waitForLog("[gateway] ready", gatewayOptions.readyTimeoutMs ?? 180_000);
      } catch (error) {
        await gateway.stop();
        throw error;
      }
      return gateway;
    },
    async cleanup() {
      for (const gateway of [...gateways]) {
        await gateway.stop();
      }
      if (!options.keep) {
        await rm(stateDir, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  };
  return sandbox;
}

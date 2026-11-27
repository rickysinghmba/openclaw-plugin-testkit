import http from "node:http";
import type { AddressInfo } from "node:net";

/** One chat-completions request the stub received. */
export type StubModelRequest = {
  /** The parsed request body. */
  body: Record<string, unknown>;
  /** Text of every user message, oldest first. */
  userTexts: string[];
  /**
   * All user messages joined with newlines. Match on this with `includes`:
   * OpenClaw wraps what the person wrote in an envelope and adds its own
   * context messages, so their words are rarely the whole last message.
   */
  userText: string;
  /** Text of the last user message ("" when there is none). Often OpenClaw context, not the person's words. */
  lastUserText: string;
  /** Text of the system prompt ("" when there is none). */
  systemText: string;
  /** Names of the tools OpenClaw offered the model in this request. */
  toolNames: string[];
  /** Text of every tool result in the conversation so far, oldest first. */
  toolResults: string[];
  stream: boolean;
  receivedAt: number;
};

/** Makes the model call tools instead of answering with text. */
export type StubToolCalls = { toolCalls: Array<{ name: string; arguments?: Record<string, unknown> }> };
export type StubModelAnswer = string | StubToolCalls;
export type StubModelReply = StubModelAnswer | ((request: StubModelRequest) => StubModelAnswer | Promise<StubModelAnswer>);

export type StubModelOptions = {
  /** What the model answers. Default: "Stub model reply." */
  reply?: StubModelReply;
  /** Port to listen on. Default: a free port. */
  port?: number;
  /** Model id reported to OpenClaw. Default: "stub-1". */
  modelId?: string;
  /** Provider id used in OpenClaw config. Default: "stub". */
  providerId?: string;
};

export type StubModel = {
  /** Base URL including /v1, for example http://127.0.0.1:41234/v1 */
  readonly url: string;
  readonly port: number;
  /** Model reference for OpenClaw config, for example "stub/stub-1". */
  readonly modelRef: string;
  /** Every chat request received so far, oldest first. */
  readonly requests: StubModelRequest[];
  /** Change the reply for later requests. */
  setReply(reply: StubModelReply): void;
  /** Resolves with the first request (past or future) that matches. */
  waitForRequest(match?: (request: StubModelRequest) => boolean, timeoutMs?: number): Promise<StubModelRequest>;
  /** The `models` config section that points OpenClaw at this stub. */
  modelsConfig(): Record<string, unknown>;
  close(): Promise<void>;
};

function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("");
  }
  return "";
}

function describeRequest(body: Record<string, unknown>): StubModelRequest {
  const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role?: string; content?: unknown }>) : [];
  const userTexts = messages.filter((m) => m.role === "user").map((m) => contentText(m.content));
  const systemText = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => contentText(m.content))
    .join("\n");
  const tools = Array.isArray(body.tools) ? (body.tools as Array<{ name?: string; function?: { name?: string } }>) : [];
  return {
    body,
    toolNames: tools.map((tool) => tool.function?.name ?? tool.name ?? "").filter(Boolean),
    toolResults: messages.filter((m) => m.role === "tool").map((m) => contentText(m.content)),
    userTexts,
    userText: userTexts.join("\n"),
    lastUserText: userTexts.at(-1) ?? "",
    systemText,
    stream: body.stream === true,
    receivedAt: Date.now(),
  };
}

/**
 * Starts a tiny OpenAI-compatible chat model on 127.0.0.1. It never calls a
 * real model: every request gets the configured reply, so tests are free,
 * fast and repeatable.
 */
export async function startStubModel(options: StubModelOptions = {}): Promise<StubModel> {
  const modelId = options.modelId ?? "stub-1";
  const providerId = options.providerId ?? "stub";
  let reply: StubModelReply = options.reply ?? "Stub model reply.";
  const requests: StubModelRequest[] = [];
  const waiters: Array<{ match: (r: StubModelRequest) => boolean; resolve: (r: StubModelRequest) => void }> = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (req.method === "GET" && path.endsWith("/models")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ object: "list", data: [{ id: modelId, object: "model", owned_by: "testkit" }] }));
      return;
    }
    if (req.method !== "POST" || !path.endsWith("/chat/completions")) {
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { message: `stub model: no route for ${req.method} ${path}` } }));
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
    } catch {
      res.statusCode = 400;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { message: "stub model: request body is not JSON" } }));
      return;
    }
    const request = describeRequest(body);
    requests.push(request);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i]!;
      if (waiter.match(request)) {
        waiters.splice(i, 1);
        waiter.resolve(request);
      }
    }
    let answer: StubModelAnswer;
    try {
      answer = typeof reply === "function" ? await reply(request) : reply;
    } catch (error) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { message: `stub model reply function threw: ${String(error)}` } }));
      return;
    }
    const text = typeof answer === "string" ? answer : "";
    const toolCalls =
      typeof answer === "string"
        ? []
        : answer.toolCalls.map((call, index) => ({
            index,
            id: `call_stub_${requests.length}_${index}`,
            type: "function" as const,
            function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
          }));
    const finishReason = toolCalls.length > 0 ? "tool_calls" : "stop";
    const id = `chatcmpl-stub-${requests.length}`;
    const created = Math.floor(Date.now() / 1000);
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (request.stream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const send = (delta: Record<string, unknown>, finish: string | null, extra: Record<string, unknown> = {}) =>
        res.write(
          `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: modelId, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`,
        );
      send({ role: "assistant" }, null);
      send(toolCalls.length > 0 ? { tool_calls: toolCalls } : { content: text }, null);
      send({}, finishReason, { usage });
      res.end("data: [DONE]\n\n");
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id,
        object: "chat.completion",
        created,
        model: modelId,
        choices: [
          {
            index: 0,
            message:
              toolCalls.length > 0
                ? { role: "assistant", content: null, tool_calls: toolCalls.map(({ index: _index, ...call }) => call) }
                : { role: "assistant", content: text },
            finish_reason: finishReason,
          },
        ],
        usage,
      }),
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/v1`;

  return {
    url,
    port,
    modelRef: `${providerId}/${modelId}`,
    requests,
    setReply(next) {
      reply = next;
    },
    waitForRequest(match = () => true, timeoutMs = 30_000) {
      const existing = requests.find(match);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise<StubModelRequest>((resolve, reject) => {
        const waiter = {
          match,
          resolve: (request: StubModelRequest) => {
            clearTimeout(timer);
            resolve(request);
          },
        };
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) {
            waiters.splice(index, 1);
          }
          reject(new Error(`stub model: no matching request within ${timeoutMs} ms (${requests.length} received)`));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    modelsConfig() {
      return {
        mode: "merge",
        providers: {
          [providerId]: {
            baseUrl: url,
            api: "openai-completions",
            apiKey: "stub-key",
            request: { allowPrivateNetwork: true },
            models: [{ id: modelId, name: "Stub model" }],
          },
        },
      };
    },
    close() {
      return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}

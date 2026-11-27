import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJsonOutput, startStubModel } from "../dist/index.js";

const chat = (stub, body) =>
  fetch(`${stub.url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("answers a plain chat request and records it", async (t) => {
  const stub = await startStubModel({ reply: "hello from stub" });
  t.after(() => stub.close());
  const response = await chat(stub, {
    model: "stub-1",
    messages: [
      { role: "system", content: "be brief" },
      { role: "user", content: "first" },
      { role: "user", content: [{ type: "text", text: "second" }] },
    ],
  });
  const data = await response.json();
  assert.equal(data.choices[0].message.content, "hello from stub");
  assert.equal(stub.requests.length, 1);
  assert.deepEqual(stub.requests[0].userTexts, ["first", "second"]);
  assert.equal(stub.requests[0].lastUserText, "second");
  assert.equal(stub.requests[0].userText, "first\nsecond");
  assert.equal(stub.requests[0].systemText, "be brief");
  assert.equal(stub.requests[0].stream, false);
});

test("streams in server-sent events when asked", async (t) => {
  const stub = await startStubModel({ reply: (request) => `you said: ${request.lastUserText}` });
  t.after(() => stub.close());
  const response = await chat(stub, { stream: true, messages: [{ role: "user", content: "ping" }] });
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const text = await response.text();
  const chunks = text
    .split("\n\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)));
  assert.equal(chunks.map((chunk) => chunk.choices[0].delta.content ?? "").join(""), "you said: ping");
  assert.equal(chunks.at(-1).choices[0].finish_reason, "stop");
  assert.ok(text.trimEnd().endsWith("data: [DONE]"));
});

test("setReply, waitForRequest, models list and config", async (t) => {
  const stub = await startStubModel({ providerId: "fake", modelId: "m1" });
  t.after(() => stub.close());
  assert.equal(stub.modelRef, "fake/m1");
  const models = await (await fetch(`${stub.url}/models`)).json();
  assert.equal(models.data[0].id, "m1");
  const config = stub.modelsConfig();
  assert.equal(config.providers.fake.baseUrl, stub.url);
  assert.equal(config.providers.fake.api, "openai-completions");

  const waiting = stub.waitForRequest((request) => request.lastUserText.includes("needle"));
  stub.setReply("changed");
  await chat(stub, { messages: [{ role: "user", content: "hay" }] });
  const data = await (await chat(stub, { messages: [{ role: "user", content: "a needle" }] })).json();
  assert.equal(data.choices[0].message.content, "changed");
  assert.equal((await waiting).lastUserText, "a needle");
  await assert.rejects(stub.waitForRequest((request) => request.lastUserText === "never", 50), /no matching request/);
});

test("unknown routes and bad JSON get clear errors", async (t) => {
  const stub = await startStubModel();
  t.after(() => stub.close());
  assert.equal((await fetch(`${stub.url}/embeddings`, { method: "POST", body: "{}" })).status, 404);
  const bad = await fetch(`${stub.url}/chat/completions`, { method: "POST", body: "{not json" });
  assert.equal(bad.status, 400);
});

test("parseJsonOutput skips log lines before the JSON", () => {
  assert.deepEqual(parseJsonOutput('[plugins] loading {x}\nwarning: something\n{\n  "a": [1, 2]\n}\n'), { a: [1, 2] });
  assert.deepEqual(parseJsonOutput('[\n {"id": 1}\n]\ntrailing log line'), [{ id: 1 }]);
  assert.throws(() => parseJsonOutput("no json here"), /no JSON found/);
});

test("can answer with tool calls, and reports offered tools and tool results", async (t) => {
  const stub = await startStubModel({
    reply: (request) =>
      request.toolResults.length === 0 ? { toolCalls: [{ name: "get_weather", arguments: { city: "Paris" } }] } : `tool said: ${request.toolResults[0]}`,
  });
  t.after(() => stub.close());
  const tools = [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }];
  const first = await (await chat(stub, { tools, messages: [{ role: "user", content: "weather?" }] })).json();
  assert.equal(first.choices[0].finish_reason, "tool_calls");
  const call = first.choices[0].message.tool_calls[0];
  assert.equal(call.function.name, "get_weather");
  assert.deepEqual(JSON.parse(call.function.arguments), { city: "Paris" });
  assert.deepEqual(stub.requests[0].toolNames, ["get_weather"]);

  const streamed = await (await chat(stub, { stream: true, tools, messages: [{ role: "user", content: "weather?" }] })).text();
  const chunks = streamed.split("\n\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)));
  assert.equal(chunks.find((chunk) => chunk.choices[0].delta.tool_calls).choices[0].delta.tool_calls[0].function.name, "get_weather");
  assert.equal(chunks.at(-1).choices[0].finish_reason, "tool_calls");

  const second = await (
    await chat(stub, {
      tools,
      messages: [
        { role: "user", content: "weather?" },
        { role: "assistant", content: null, tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: "sunny" },
      ],
    })
  ).json();
  assert.equal(second.choices[0].message.content, "tool said: sunny");
});

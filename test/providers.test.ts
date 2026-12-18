import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { mockServer, json, ndjson, sse, openaiTurn } from "./helpers/mock-server.ts";
import { OllamaProvider } from "../src/providers/ollama.ts";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.ts";
import { AnthropicProvider } from "../src/providers/anthropic.ts";
import { ProviderError, redact } from "../src/providers/types.ts";
import { defineTool, toolSchema, toolSpec, validateArgs, textResult } from "../src/tools.ts";
import { ollamaCapabilities, eligible, recommend, lmstudioCapabilities, openrouterCapabilities } from "../src/providers/capabilities.ts";

process.env.BLINK_KEYCHAIN = "off";
const tool = defineTool("open_app", "Open an app", { name: z.string() }, async () => textResult("ok"));
const spec = [toolSpec(tool)];

test("Ollama: capabilities come from /api/show, embedding models are excluded", () => {
  assert.deepEqual(ollamaCapabilities({ capabilities: ["embedding"] }).embeddingOnly, true);
  const qwen = ollamaCapabilities({ capabilities: ["completion", "tools", "thinking"], model_info: { "qwen3.context_length": 40960 } });
  assert.equal(qwen.tools, true);
  assert.equal(qwen.vision, false);
  assert.equal(qwen.contextTokens, 40960);
  assert.equal(eligible({ id: "bge-m3", capabilities: ollamaCapabilities({ capabilities: ["embedding"] }) }).ok, false);
  assert.equal(eligible({ id: "x", capabilities: { tools: false, vision: false } }).ok, false);
  assert.equal(eligible({ id: "x", capabilities: { tools: "unknown", vision: "unknown" } }).ok, false);
  assert.equal(eligible({ id: "x", capabilities: { tools: "unknown", vision: "unknown" } }, true).ok, true);
});

test("Ollama: streamed tool calls arrive whole, usage and first-token time are reported", async () => {
  const srv = await mockServer({
    "POST /api/show": json({ capabilities: ["completion", "tools", "thinking"], model_info: {} }),
    "POST /api/chat": ndjson([
      { message: { role: "assistant", content: "Opening" }, done: false },
      { message: { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { index: 0, name: "open_app", arguments: { name: "Safari" } } }] }, done: false },
      { message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 140, eval_count: 20 },
    ], 5),
  });
  try {
    const p = new OllamaProvider(srv.url);
    const r = await p.chat({ model: "qwen3:0.6b", messages: [{ role: "user", content: "open safari" }], tools: spec });
    assert.deepEqual(r.toolCalls, [{ id: "c1", name: "open_app", arguments: { name: "Safari" } }]);
    assert.equal(r.text, "Opening");
    assert.equal(r.usage.inputTokens, 140);
    assert.equal(r.usage.outputTokens, 20);
    assert.ok(r.ttftMs !== undefined);
    const body = srv.seen.find((s) => s.url === "/api/chat")!.body;
    assert.equal(body.think, false, "thinking is off unless asked for");
    assert.equal(body.tools[0].function.name, "open_app");
    assert.equal(body.stream, true);
  } finally { await srv.close(); }
});

test("Ollama: embedding-only, tool-less and missing models fail clearly without a chat request", async () => {
  const srv = await mockServer({
    "POST /api/show": (req, res) => {
      const m = req.body.model;
      if (m === "missing") { res.writeHead(404); res.end(JSON.stringify({ error: "model 'missing' not found" })); return; }
      res.writeHead(200); res.end(JSON.stringify({ capabilities: m === "bge-m3" ? ["embedding"] : ["completion"] }));
    },
  });
  try {
    const p = new OllamaProvider(srv.url);
    const msg = [{ role: "user" as const, content: "hi" }];
    await assert.rejects(p.chat({ model: "bge-m3", messages: msg, tools: spec }), /embedding model/);
    await assert.rejects(p.chat({ model: "gemma", messages: msg, tools: spec }), /doesn't support tool calling/);
    await assert.rejects(p.chat({ model: "missing", messages: msg, tools: spec }), (e: ProviderError) => e.kind === "not_found" && /ollama pull missing/.test(e.message) && !e.retryable);
    assert.equal(srv.seen.filter((s) => s.url === "/api/chat").length, 0);
  } finally { await srv.close(); }
});

test("Ollama not running is a retryable network error, detected quickly", async () => {
  const p = new OllamaProvider("http://127.0.0.1:9"); // nothing listens on the discard port
  const h = await p.health();
  assert.equal(h.ok, false);
  assert.ok(h.ms < 1600);
  await assert.rejects(p.chat({ model: "m", messages: [{ role: "user", content: "x" }] }), (e: ProviderError) => e.kind === "network" && e.retryable);
});

test("OpenAI-compatible: fragmented tool arguments become one call only after the stream ends", async () => {
  const srv = await mockServer({ "POST /chat/completions": sse(openaiTurn({ text: "On it", calls: [{ name: "open_app", args: '{"name":"Google Chrome"}' }], usage: { prompt_tokens: 50, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 10 } } })) });
  try {
    const p = new OpenAICompatibleProvider("openai", { baseUrl: srv.url, key: "sk-test-123456789" });
    const r = await p.chat({ model: "gpt-6-luna", messages: [{ role: "user", content: "open chrome" }], tools: spec, maxTokens: 300 });
    assert.deepEqual(r.toolCalls.map((c) => [c.name, c.arguments]), [["open_app", { name: "Google Chrome" }]]);
    assert.equal(r.text, "On it");
    assert.deepEqual([r.usage.inputTokens, r.usage.outputTokens, r.usage.cachedInputTokens], [50, 9, 10]);
    const req = srv.seen[0];
    assert.equal(req.headers.authorization, "Bearer sk-test-123456789");
    assert.equal(req.body.max_completion_tokens, 300, "OpenAI uses max_completion_tokens");
    assert.deepEqual(req.body.stream_options, { include_usage: true });
  } finally { await srv.close(); }
});

test("OpenAI-compatible: truncated or malformed arguments are reported and never returned as calls", async () => {
  const events = [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "a", function: { name: "open_app", arguments: '{"name":"Saf' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "length" }] }, "[DONE]",
  ];
  const srv = await mockServer({ "POST /chat/completions": sse(events) });
  try {
    const p = new OpenAICompatibleProvider("groq", { baseUrl: srv.url, key: "gsk_abcdefghijkl" });
    const r = await p.chat({ model: "m", messages: [{ role: "user", content: "x" }], tools: spec });
    assert.equal(r.toolCalls.length, 0);
    assert.equal(r.invalidToolCalls.length, 1);
    assert.match(r.invalidToolCalls[0].error, /cut off/);
    assert.equal(srv.seen[0].body.stream_options, undefined, "only providers that document include_usage get it");
  } finally { await srv.close(); }
});

test("DeepSeek gets reasoning back with tools and thinking off for quick commands; Gemini gets its thought signatures back", async () => {
  const srv = await mockServer({ "POST /chat/completions": sse(openaiTurn({ text: "ok" })) });
  try {
    const ds = new OpenAICompatibleProvider("deepseek", { baseUrl: srv.url, key: "sk-deepseek-123456" });
    const history = [
      { role: "user" as const, content: "open safari" },
      { role: "assistant" as const, content: "", reasoning: "need open_app", toolCalls: [{ id: "c1", name: "open_app", arguments: { name: "Safari" }, extra: { extra_content: { google: { thought_signature: "sig" } } } }] },
      { role: "tool" as const, toolCallId: "c1", name: "open_app", content: "ok" },
    ];
    await ds.chat({ model: "deepseek-flash", messages: history, tools: spec });
    const d = srv.seen[0].body;
    assert.equal(d.messages[1].reasoning_content, "need open_app");
    assert.deepEqual(d.thinking, { type: "disabled" });
    assert.equal(d.messages[1].tool_calls[0].extra_content, undefined, "only Gemini gets extra_content back");
    const gem = new OpenAICompatibleProvider("gemini", { baseUrl: srv.url, key: "AIzaSyTESTKEYTESTKEYTESTKEY" });
    await gem.chat({ model: "gemini-3.8-flash", messages: history, tools: spec });
    const g = srv.seen[1].body;
    assert.deepEqual(g.messages[1].tool_calls[0].extra_content, { google: { thought_signature: "sig" } });
    assert.equal(g.messages[1].reasoning_content, undefined);
    assert.equal(g.messages[2].role, "tool");
    assert.equal(g.messages[2].name, undefined, "no messages[].name: Groq rejects it");
  } finally { await srv.close(); }
});

test("OpenRouter's reported cost is kept; a key never appears in an error", async () => {
  const srv = await mockServer({
    "POST /chat/completions": sse(openaiTurn({ text: "hi", usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.00042 } })),
    "GET /models": json({ error: { message: "bad key sk-or-v1-abcdefghijklmnop" } }, 401),
  });
  try {
    const p = new OpenAICompatibleProvider("openrouter", { baseUrl: srv.url, key: "sk-or-v1-abcdefghijklmnop" });
    const r = await p.chat({ model: "x/y", messages: [{ role: "user", content: "hi" }] });
    assert.equal(r.usage.costUsd, 0.00042);
    assert.equal(srv.seen[0].headers["x-title"], "Blink");
    const h = await p.health();
    assert.equal(h.ok, false);
    assert.doesNotMatch(h.reason!, /abcdefghijklmnop/);
    assert.match(redact("Bearer abcdefghijklmnopqrstu and sk-ant-api03-xyzxyzxyz"), /^Bearer \[redacted\]|\[redacted\] and \[redacted\]/);
  } finally { await srv.close(); }
});

test("a stalled stream times out and a stop cancels mid-stream", async () => {
  const srv = await mockServer({
    "POST /chat/completions": async (_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "a" } }] })}\n\n`); /* never ends */ },
  });
  try {
    const p = new OpenAICompatibleProvider("custom", { baseUrl: srv.url });
    const t = performance.now();
    await assert.rejects(p.chat({ model: "m", messages: [{ role: "user", content: "x" }], timeoutMs: 300 }), (e: ProviderError) => e.kind === "timeout");
    assert.ok(performance.now() - t < 2000);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 100);
    await assert.rejects(p.chat({ model: "m", messages: [{ role: "user", content: "x" }], signal: ctl.signal }), (e: ProviderError) => e.kind === "cancelled" && !e.retryable);
  } finally { await srv.close(); }
});

test("Anthropic Messages: tool input assembled from json deltas, usage includes cached input", async () => {
  const srv = await mockServer({
    "POST /v1/messages": sse([
      { type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "open_app", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"name":' } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"Notes"}' } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 12 } },
    ]),
  });
  try {
    const p = new AnthropicProvider({ baseUrl: srv.url, key: "sk-ant-test-12345678" });
    const r = await p.chat({ model: "claude-haiku-5-5", messages: [{ role: "system", content: "be brief" }, { role: "user", content: "open notes" }], tools: spec });
    assert.deepEqual(r.toolCalls, [{ id: "toolu_1", name: "open_app", arguments: { name: "Notes" } }]);
    assert.deepEqual([r.usage.inputTokens, r.usage.cachedInputTokens, r.usage.outputTokens], [100, 90, 12]);
    assert.equal(srv.seen[0].body.system, "be brief");
    assert.equal(srv.seen[0].headers["x-api-key"], "sk-ant-test-12345678");
    assert.equal(srv.seen[0].body.tools[0].input_schema.type, "object");
  } finally { await srv.close(); }
});

test("tool schemas work for every provider and arguments are validated before any handler runs", () => {
  const t = defineTool("drag", "Drag", { app: z.string(), from: z.tuple([z.number(), z.number()]), note: z.string().optional() }, async () => textResult("ok"));
  const s = toolSchema(t);
  assert.equal(JSON.stringify(s).includes("additionalProperties"), false);
  assert.equal(JSON.stringify(s).includes("$schema"), false);
  assert.deepEqual((s.properties as any).from.items, { type: "number" });
  assert.equal((s.properties as any).from.minItems, 2);
  assert.equal(validateArgs(t, { app: "Chrome", from: [1, 2] }).ok, true);
  assert.equal(validateArgs(t, { app: "Chrome", from: [1] }).ok, false);
  assert.equal(validateArgs(t, { app: 3, from: [1, 2] }).ok, false);
  assert.equal(validateArgs(t, null).ok, false);
});

test("LM Studio and OpenRouter capability fields; local recommendations respect 8 GB and free disk", () => {
  assert.equal(lmstudioCapabilities({ type: "embedding" }).embeddingOnly, true);
  assert.equal(lmstudioCapabilities({ type: "llm", capabilities: { vision: true, trained_for_tool_use: true } }).tools, true);
  assert.equal(openrouterCapabilities({ supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } }).vision, true);
  const r = recommend({ totalBytes: 8 * 1024 ** 3, freeDiskBytes: 3.2e9, installed: ["qwen3:0.6b"] });
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.equal(by["qwen3:4b"].fitsMemory, true);
  assert.equal(by["qwen3:8b"].fitsMemory, false);
  assert.equal(by["qwen3-vl:4b"].fitsMemory, false);
  assert.equal(by["qwen3:4b"].fitsDisk, false, "2.5 GB would leave under 1.5 GB free");
  assert.equal(by["qwen3:1.7b"].ok, true);
  assert.equal(by["qwen3:0.6b"].installed, true);
});

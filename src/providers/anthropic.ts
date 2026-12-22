// Claude. Blink's main Claude engine is still the Agent SDK session in src/agent.ts (warm process, prompt caching,
// steps executed while they stream). This adapter covers what the SDK doesn't: checking keys, listing models,
// health, and a Messages API client so Claude can also run in the generic loop and the provider benchmark.
import { PROVIDERS } from "./registry.ts";
import { readKey } from "./keys.ts";
import { exchange, getJson, ProviderError, type ChatMessage, type ChatRequest, type ChatResult, type Health, type ModelInfo, type Provider, type ToolCall, type InvalidToolCall, type Usage } from "./types.ts";

const VERSION = "2023-06-01";

export class AnthropicProvider implements Provider {
  id = "anthropic" as const;
  label = "Claude";
  local = false;
  private overrides: { baseUrl?: string; key?: string };
  constructor(overrides: { baseUrl?: string; key?: string } = {}) { this.overrides = overrides; }
  get base() { return this.overrides.baseUrl ?? PROVIDERS.anthropic.baseUrl(); }
  private key() { return this.overrides.key ?? readKey("anthropic"); }
  configured() { return !!this.key(); }
  private headers() { return { "content-type": "application/json", "x-api-key": this.key() ?? "", "anthropic-version": VERSION }; }

  async health(signal?: AbortSignal): Promise<Health> {
    const t = performance.now();
    if (!this.key()) return { ok: false, ms: 0, reason: "no API key" };
    try { await getJson(`${this.base}/v1/models?limit=1`, { headers: this.headers(), timeoutMs: 6000, signal }); return { ok: true, ms: Math.round(performance.now() - t) }; }
    catch (err) { return { ok: false, ms: Math.round(performance.now() - t), reason: (err as Error).message }; }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const r = await getJson<{ data?: { id: string; display_name?: string }[] }>(`${this.base}/v1/models?limit=100`, { headers: this.headers(), timeoutMs: 8000, signal });
    // Every Claude model in the Messages API supports tool use and image input (https://docs.claude.com/en/docs/build-with-claude/tool-use/overview).
    return (r.data ?? []).map((m) => ({ provider: "anthropic", id: m.id, label: m.display_name, local: false, capabilities: { tools: true, vision: true } }));
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const t0 = performance.now();
    if (!this.key()) throw new ProviderError("auth", "Claude: no API key. Add one with: blink keys set anthropic");
    const system = req.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxTokens ?? 2048, stream: true, messages: toAnthropic(req.messages) };
    if (system) body.system = system;
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const ex = await exchange(`${this.base}/v1/messages`, { method: "POST", headers: this.headers(), body: JSON.stringify(body), signal: req.signal, timeoutMs: req.timeoutMs ?? 120000, idleMs: 60000 });
    let text = "", ttftMs: number | undefined, finishReason: string | undefined;
    const usage: Usage = {};
    const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();
    for await (const line of ex.lines()) {
      if (!line.startsWith("data:")) continue;
      let ev: Record<string, any>;
      try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev.type === "error") throw new ProviderError(ev.error?.type === "overloaded_error" ? "server" : "bad_request", `Claude: ${ev.error?.message ?? "stream error"}`);
      if (ev.type === "message_start") {
        const u = ev.message?.usage ?? {};
        usage.inputTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        usage.cachedInputTokens = u.cache_read_input_tokens;
      } else if (ev.type === "content_block_start") {
        if (ttftMs === undefined) { ttftMs = Math.round(performance.now() - t0); req.onFirstToken?.(ttftMs); }
        blocks.set(ev.index, { type: ev.content_block.type, id: ev.content_block.id, name: ev.content_block.name, json: "" });
      } else if (ev.type === "content_block_delta") {
        const b = blocks.get(ev.index);
        if (ev.delta.type === "text_delta") { text += ev.delta.text; req.onText?.(ev.delta.text); }
        else if (ev.delta.type === "input_json_delta" && b) b.json += ev.delta.partial_json;
      } else if (ev.type === "message_delta") {
        if (ev.usage?.output_tokens !== undefined) usage.outputTokens = ev.usage.output_tokens;
        if (ev.delta?.stop_reason) finishReason = ev.delta.stop_reason;
      }
    }
    const toolCalls: ToolCall[] = [], invalid: InvalidToolCall[] = [];
    for (const [, b] of [...blocks.entries()].sort((a, b) => a[0] - b[0])) {
      if (b.type !== "tool_use") continue;
      try {
        const args = b.json.trim() ? JSON.parse(b.json) : {};
        if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("not an object");
        toolCalls.push({ id: b.id ?? `toolu_${toolCalls.length}`, name: b.name ?? "", arguments: args });
      } catch { invalid.push({ id: b.id ?? "", name: b.name ?? "", raw: b.json.slice(0, 300), error: finishReason === "max_tokens" ? "arguments cut off (output limit reached)" : "arguments are not valid JSON" }); }
    }
    return { text: text.trim(), toolCalls, invalidToolCalls: invalid, usage, finishReason, ttftMs, ms: Math.round(performance.now() - t0) };
  }
}

// Anthropic wants tool results as user content blocks and consecutive same-role messages merged.
function toAnthropic(messages: ChatMessage[]): Record<string, unknown>[] {
  const out: { role: "user" | "assistant"; content: Record<string, unknown>[] }[] = [];
  const push = (role: "user" | "assistant", blocks: Record<string, unknown>[]) => {
    const last = out.at(-1);
    if (last && last.role === role) last.content.push(...blocks); else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") push("user", typeof m.content === "string" ? [{ type: "text", text: m.content }]
      : m.content.map((p) => p.type === "text" ? { type: "text", text: p.text } : { type: "image", source: { type: "base64", media_type: p.mimeType, data: p.data } }));
    else if (m.role === "assistant") push("assistant", [...(m.content ? [{ type: "text", text: m.content }] : []),
      ...(m.toolCalls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.arguments }))]);
    else push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content }]);
  }
  return out;
}

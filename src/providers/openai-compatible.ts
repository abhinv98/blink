// Chat Completions over server-sent events, shared by OpenAI, Gemini, DeepSeek, OpenRouter, Groq, LM Studio and
// custom endpoints. The providers differ in small ways (see Quirks in registry.ts); those differences live here
// and nowhere else. Tool-call arguments arrive in fragments and are executed only once the stream has ended and
// the arguments parse as a JSON object.
import { PROVIDERS, isLocalProvider, type ProviderDef } from "./registry.ts";
import { readKey } from "./keys.ts";
import { exchange, getJson, ProviderError, type ChatMessage, type ChatRequest, type ChatResult, type Health, type InvalidToolCall, type ModelInfo, type Provider, type ProviderId, type ToolCall, type Usage } from "./types.ts";
import { lmstudioCapabilities, looksNonChat, openrouterCapabilities, withProbe } from "./capabilities.ts";

export class OpenAICompatibleProvider implements Provider {
  id: ProviderId;
  label: string;
  def: ProviderDef;
  private overrides: { baseUrl?: string; key?: string };
  constructor(id: ProviderId, overrides: { baseUrl?: string; key?: string } = {}) {
    this.overrides = overrides;
    this.id = id;
    this.def = PROVIDERS[id];
    this.label = this.def.label;
  }
  get base() { return this.overrides.baseUrl ?? this.def.baseUrl(); }
  get local() { return this.overrides.baseUrl ? isLocalUrl(this.overrides.baseUrl) : isLocalProvider(this.id); }
  private key() { return this.overrides.key ?? readKey(this.id); }
  configured() { return !!this.base && (!this.def.keyRequired || !!this.key()); }

  private headers(): Record<string, string> {
    const key = this.key();
    return { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...(this.def.quirks.headers ?? {}) };
  }

  async health(signal?: AbortSignal): Promise<Health> {
    const t = performance.now();
    if (!this.base) return { ok: false, ms: 0, reason: "no endpoint configured" };
    if (this.def.keyRequired && !this.key()) return { ok: false, ms: 0, reason: "no API key" };
    try {
      await getJson(`${this.base}/models`, { headers: this.headers(), timeoutMs: this.local ? 1500 : 6000, signal });
      return { ok: true, ms: Math.round(performance.now() - t) };
    } catch (err) {
      return { ok: false, ms: Math.round(performance.now() - t), reason: (err as Error).message };
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (this.id === "lmstudio") {
      const native = this.base.replace(/\/v1$/, "") + "/api/v1/models";
      const r = await getJson<{ models?: { key: string; type?: string; display_name?: string; size_bytes?: number; params_string?: string; loaded_instances?: unknown[]; quantization?: { name?: string }; capabilities?: { vision?: boolean; trained_for_tool_use?: boolean }; max_context_length?: number }[] }>(native, { headers: this.headers(), timeoutMs: 3000, signal }).catch(() => null);
      if (r?.models) return r.models.map((m) => withProbe({ provider: this.id, id: m.key, label: m.display_name, local: this.local, capabilities: lmstudioCapabilities(m),
        sizeBytes: m.size_bytes, parameters: m.params_string ?? undefined, quantization: m.quantization?.name, loaded: !!m.loaded_instances?.length }));
    }
    const r = await getJson<{ data?: Record<string, unknown>[] }>(`${this.base}/models`, { headers: this.headers(), timeoutMs: 8000, signal });
    return (r.data ?? []).map((m) => {
      const id = String(m.id ?? "").replace(/^models\//, "");
      const caps = this.id === "openrouter" ? openrouterCapabilities(m as never)
        : { tools: "unknown" as const, vision: "unknown" as const, embeddingOnly: looksNonChat(id) || undefined };
      return withProbe({ provider: this.id, id, local: this.local, capabilities: caps });
    }).filter((m) => m.id);
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const t0 = performance.now();
    const q = this.def.quirks;
    if (!this.base) throw new ProviderError("bad_request", `${this.label}: no endpoint configured`);
    if (this.def.keyRequired && !this.key()) throw new ProviderError("auth", `${this.label}: no API key. Add one with: blink keys set ${this.id}`);
    const body: Record<string, unknown> = { model: req.model, stream: true, messages: req.messages.map((m) => toOpenAI(m, q.reasoningEcho, q.extraContentEcho)) };
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    if (req.maxTokens) body[q.maxTokensField ?? "max_tokens"] = req.maxTokens;
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (q.streamUsage) body.stream_options = { include_usage: true };
    if (q.deepseekThinking) body.thinking = { type: req.reasoning && req.reasoning !== "off" ? "enabled" : "disabled" };
    else if (q.reasoningEffort && req.reasoning && req.reasoning !== "off") body.reasoning_effort = req.reasoning;
    const ex = await exchange(`${this.base}/chat/completions`, { method: "POST", headers: this.headers(), body: JSON.stringify(body), signal: req.signal, timeoutMs: req.timeoutMs ?? 120000, idleMs: 60000 });

    let text = "", reasoning = "", ttftMs: number | undefined, finishReason: string | undefined, done = false;
    const usage: Usage = {};
    const parts = new Map<number, { id?: string; name: string; args: string; extra?: Record<string, unknown> }>();
    for await (const line of ex.lines()) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") { done = true; continue; }
      if (!data) continue;
      let chunk: Record<string, any>;
      try { chunk = JSON.parse(data); } catch { throw new ProviderError("protocol", `${this.label} sent an unreadable stream event`); }
      if (chunk.error) throw new ProviderError("server", `${this.label}: ${String(chunk.error.message ?? chunk.error).slice(0, 240)}`);
      const u = chunk.usage ?? chunk.x_groq?.usage;
      if (u) readUsage(u, usage);
      for (const choice of chunk.choices ?? []) {
        const d = choice.delta ?? choice.message ?? {};
        const r = d[q.reasoningField ?? "reasoning_content"] ?? d.reasoning_content ?? d.reasoning;
        if ((d.content || r || d.tool_calls?.length) && ttftMs === undefined) { ttftMs = Math.round(performance.now() - t0); req.onFirstToken?.(ttftMs); }
        if (typeof d.content === "string" && d.content) { text += d.content; req.onText?.(d.content); }
        if (typeof r === "string") reasoning += r;
        for (const tc of d.tool_calls ?? []) {
          const i = typeof tc.index === "number" ? tc.index : parts.size;
          const p = parts.get(i) ?? { name: "", args: "" };
          if (tc.id) p.id = tc.id;
          if (tc.function?.name) p.name += tc.function.name;
          if (tc.function?.arguments !== undefined) p.args += typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments);
          if (tc.extra_content) p.extra = { extra_content: tc.extra_content };
          parts.set(i, p);
        }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
    }
    // A stream that stopped with neither a finish reason nor [DONE] was cut off: tool calls that look complete may be
    // missing later ones, so nothing from it runs. Transport errors are retried once.
    if (!done && !finishReason) throw new ProviderError("network", `${this.label}'s stream ended before the reply was complete`);
    // The stream is over: only now do tool calls become real, and only those whose arguments are a JSON object.
    const callBase = `${Date.now().toString(36)}${(replySeq++).toString(36)}`; // ids for servers that send none: unique across replies, so none is mistaken for one that already ran
    const toolCalls: ToolCall[] = [], invalid: InvalidToolCall[] = [];
    for (const [i, p] of [...parts.entries()].sort((a, b) => a[0] - b[0])) {
      const id = p.id ?? `call_${callBase}_${i + 1}`;
      if (!p.name) { invalid.push({ id, name: "", raw: p.args.slice(0, 300), error: "tool call without a name" }); continue; }
      let args: unknown;
      try { args = p.args.trim() ? JSON.parse(p.args) : {}; }
      catch { invalid.push({ id, name: p.name, raw: p.args.slice(0, 300), error: finishReason === "length" ? "arguments cut off (output limit reached)" : "arguments are not valid JSON" }); continue; }
      if (!args || typeof args !== "object" || Array.isArray(args)) { invalid.push({ id, name: p.name, raw: p.args.slice(0, 300), error: "arguments are not a JSON object" }); continue; }
      toolCalls.push({ id, name: p.name, arguments: args as Record<string, unknown>, extra: p.extra });
    }
    return { text: text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim(), toolCalls, invalidToolCalls: invalid, reasoning: reasoning || undefined, usage, finishReason, ttftMs, ms: Math.round(performance.now() - t0) };
  }
}

let replySeq = 0;
const isLocalUrl = (u: string) => { try { const h = new URL(u).hostname; return h === "localhost" || h === "::1" || h === "[::1]" || /^127\./.test(h); } catch { return false; } };

function readUsage(u: Record<string, any>, out: Usage) {
  if (typeof u.prompt_tokens === "number") out.inputTokens = u.prompt_tokens;
  if (typeof u.completion_tokens === "number") out.outputTokens = u.completion_tokens;
  const cached = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens;
  if (typeof cached === "number") out.cachedInputTokens = cached;
  const rt = u.completion_tokens_details?.reasoning_tokens;
  if (typeof rt === "number") out.reasoningTokens = rt;
  if (typeof u.cost === "number") out.costUsd = u.cost;
}

export function toOpenAI(m: ChatMessage, echoReasoning?: boolean, echoExtra?: boolean): Record<string, unknown> {
  switch (m.role) {
    case "system": return { role: "system", content: m.content };
    case "user":
      return { role: "user", content: typeof m.content === "string" ? m.content : m.content.map((p) => p.type === "text"
        ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:${p.mimeType};base64,${p.data}` } }) };
    case "assistant": {
      const out: Record<string, unknown> = { role: "assistant", content: m.content || (m.toolCalls?.length ? null : "") };
      if (m.toolCalls?.length) out.tool_calls = m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) }, ...(echoExtra && c.extra ? c.extra : {}) }));
      if (echoReasoning && m.reasoning) out.reasoning_content = m.reasoning;
      return out;
    }
    case "tool": return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  }
}

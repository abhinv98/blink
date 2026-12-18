// Ollama through its native API (https://docs.ollama.com/api). The native API reports each model's capabilities,
// lets Blink unload models when memory is short, and streams tool calls as complete objects, so a partial
// tool call can never be executed.
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { PROVIDERS, isLoopback, isCloudModelName } from "./registry.ts";
import { exchange, getJson, ProviderError, type ChatMessage, type ChatRequest, type ChatResult, type Health, type ModelInfo, type Provider, type ToolCall, type InvalidToolCall } from "./types.ts";
import { ollamaCapabilities } from "./capabilities.ts";

type Show = { capabilities?: string[]; model_info?: Record<string, unknown>; details?: { parameter_size?: string; quantization_level?: string; family?: string }; remote_host?: string; remote_model?: string };
const remote = (name: string, s: Show) => !!(s.remote_host || s.remote_model) || isCloudModelName("ollama", name);
type Tag = { name: string; model: string; size: number; details?: { parameter_size?: string; quantization_level?: string } };

export function ollamaInstalled(): { cli?: string; app?: string } {
  const app = ["/Applications/Ollama.app", `${process.env.HOME}/Applications/Ollama.app`].find((p) => existsSync(p));
  let cli: string | undefined;
  try { cli = execFileSync("/usr/bin/which", ["ollama"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined; } catch {}
  return { cli, app };
}

export class OllamaProvider implements Provider {
  id = "ollama" as const;
  label = "Ollama";
  private shows = new Map<string, Show>();
  private base: string;
  constructor(base = PROVIDERS.ollama.baseUrl()) { this.base = base; }
  get local() { return isLoopback(this.base); }
  configured() { return true; }

  async health(signal?: AbortSignal): Promise<Health> {
    const t = performance.now();
    try {
      const v = await getJson<{ version?: string }>(`${this.base}/api/version`, { timeoutMs: 1500, signal });
      return { ok: true, ms: Math.round(performance.now() - t), version: v.version };
    } catch (err) {
      return { ok: false, ms: Math.round(performance.now() - t), reason: (err as Error).message };
    }
  }

  async show(model: string, signal?: AbortSignal): Promise<Show> {
    const hit = this.shows.get(model);
    if (hit) return hit;
    const s = await (await exchange(`${this.base}/api/show`, { method: "POST", body: JSON.stringify({ model }), timeoutMs: 8000, signal })).json<Show>();
    this.shows.set(model, s);
    return s;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const [tags, ps] = await Promise.all([
      getJson<{ models?: Tag[] }>(`${this.base}/api/tags`, { timeoutMs: 4000, signal }),
      getJson<{ models?: { name: string }[] }>(`${this.base}/api/ps`, { timeoutMs: 4000, signal }).catch(() => ({ models: [] })),
    ]);
    const loaded = new Set((ps.models ?? []).map((m) => m.name));
    return Promise.all((tags.models ?? []).map(async (t): Promise<ModelInfo> => {
      const s = await this.show(t.name, signal).catch(() => ({} as Show));
      return {
        provider: "ollama", id: t.name, local: this.local && !remote(t.name, s), capabilities: { ...ollamaCapabilities(s), remote: remote(t.name, s) || undefined }, sizeBytes: t.size,
        parameters: t.details?.parameter_size ?? s.details?.parameter_size, quantization: t.details?.quantization_level ?? s.details?.quantization_level,
        loaded: loaded.has(t.name),
      };
    }));
  }

  async loaded(): Promise<{ name: string; size: number; size_vram?: number }[]> {
    return (await getJson<{ models?: { name: string; size: number; size_vram?: number }[] }>(`${this.base}/api/ps`, { timeoutMs: 2000 }).catch(() => ({ models: [] }))).models ?? [];
  }

  // keep_alive 0 frees the model's memory right away (https://docs.ollama.com/faq#how-do-i-keep-a-model-loaded-in-memory-or-make-it-unload-immediately).
  async unload(model: string) {
    await (await exchange(`${this.base}/api/generate`, { method: "POST", body: JSON.stringify({ model, keep_alive: 0 }), timeoutMs: 5000 })).json().catch(() => {});
  }

  // Loads a model into memory without generating anything, so the first command doesn't pay the load time.
  async preload(model: string, keepAlive = keepAliveSetting()) {
    await (await exchange(`${this.base}/api/generate`, { method: "POST", body: JSON.stringify({ model, keep_alive: keepAlive }), timeoutMs: 60000 })).json();
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const t0 = performance.now();
    const show = await this.show(req.model, req.signal).catch((err) => {
      if (err instanceof ProviderError && err.kind === "not_found") throw new ProviderError("not_found", `Ollama has no model "${req.model}". Install it with: ollama pull ${req.model}`, 404);
      throw err;
    });
    if (req.requireLocal && remote(req.model, show)) throw new ProviderError("bad_request", `${req.model} is an Ollama cloud model: it runs on ollama.com, not on this Mac. Local Only can't use it.`);
    const caps = ollamaCapabilities(show);
    if (caps.embeddingOnly) throw new ProviderError("bad_request", `${req.model} is an embedding model and can't run commands. Choose a chat model with tool support.`);
    if (req.tools?.length && caps.tools !== true) throw new ProviderError("bad_request", `${req.model} doesn't support tool calling, which Blink needs to act. Choose another model (blink models ollama).`);
    const body: Record<string, unknown> = {
      model: req.model, stream: true, messages: req.messages.map(toOllama), keep_alive: keepAliveSetting(),
      options: { num_ctx: Number(process.env.BLINK_OLLAMA_NUM_CTX ?? 8192), ...(req.temperature !== undefined ? { temperature: req.temperature } : {}), ...(req.maxTokens ? { num_predict: req.maxTokens } : {}) },
    };
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    // Thinking costs seconds on a small Mac; only on when asked for and only for models that have it.
    if (caps.thinking) body.think = req.reasoning !== undefined && req.reasoning !== "off";
    if (req.format) body.format = req.format; // structured output: https://docs.ollama.com/capabilities/structured-outputs
    const ex = await exchange(`${this.base}/api/chat`, { method: "POST", body: JSON.stringify(body), signal: req.signal, timeoutMs: req.timeoutMs ?? 120000, idleMs: 60000 });
    let text = "", reasoning = "", ttftMs: number | undefined, finishReason: string | undefined;
    const toolCalls: ToolCall[] = [], invalid: InvalidToolCall[] = [];
    const usage: ChatResult["usage"] = {};
    for await (const line of ex.lines()) {
      if (!line.trim()) continue;
      let chunk: { message?: { content?: string; thinking?: string; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] }; done?: boolean; done_reason?: string; error?: string; prompt_eval_count?: number; eval_count?: number };
      try { chunk = JSON.parse(line); } catch { throw new ProviderError("protocol", "Ollama sent an unreadable stream line"); }
      if (chunk.error) throw new ProviderError(/not found/i.test(chunk.error) ? "not_found" : "server", `Ollama: ${chunk.error}`);
      const m = chunk.message;
      if (m && ttftMs === undefined && (m.content || m.thinking || m.tool_calls?.length)) { ttftMs = Math.round(performance.now() - t0); req.onFirstToken?.(ttftMs); }
      if (m?.content) { text += m.content; req.onText?.(m.content); }
      if (m?.thinking) reasoning += m.thinking;
      for (const c of m?.tool_calls ?? []) {
        const id = c.id || `call_${toolCalls.length + invalid.length + 1}`;
        const name = c.function?.name ?? "";
        let args = c.function?.arguments;
        if (typeof args === "string") { try { args = JSON.parse(args); } catch { invalid.push({ id, name, raw: String(args).slice(0, 300), error: "arguments are not valid JSON" }); continue; } }
        if (!name || !args || typeof args !== "object" || Array.isArray(args)) { invalid.push({ id, name, raw: JSON.stringify(args ?? null).slice(0, 300), error: "missing tool name or arguments" }); continue; }
        toolCalls.push({ id, name, arguments: args as Record<string, unknown> });
      }
      if (chunk.done) {
        finishReason = chunk.done_reason;
        usage.inputTokens = chunk.prompt_eval_count;
        usage.outputTokens = chunk.eval_count;
      }
    }
    return { text: stripThink(text), toolCalls, invalidToolCalls: invalid, reasoning: reasoning || undefined, usage, finishReason, ttftMs, ms: Math.round(performance.now() - t0) };
  }
}

export const keepAliveSetting = () => process.env.BLINK_OLLAMA_KEEP_ALIVE ?? "10m";

// Some local models print their reasoning inline when thinking can't be switched off.
export const stripThink = (s: string) => s.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();

function toOllama(m: ChatMessage): Record<string, unknown> {
  switch (m.role) {
    case "system": return { role: "system", content: m.content };
    case "user": {
      if (typeof m.content === "string") return { role: "user", content: m.content };
      return { role: "user", content: m.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n"),
        images: m.content.filter((p) => p.type === "image").map((p) => (p as { data: string }).data) };
    }
    case "assistant": return { role: "assistant", content: m.content, ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c, i) => ({ function: { index: i, name: c.name, arguments: c.arguments } })) } : {}) };
    case "tool": return { role: "tool", tool_name: m.name, content: m.content };
  }
}

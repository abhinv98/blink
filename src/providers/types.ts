// The contract every intelligence provider implements. Engines (src/loop-agent.ts) only talk to this interface,
// so adding a provider never touches tools, safety or routing.
import type { ToolSpec } from "../tools.ts";

export type ProviderId = "anthropic" | "ollama" | "openai" | "gemini" | "deepseek" | "openrouter" | "groq" | "lmstudio" | "custom";

// "unknown" means nobody has checked: the model is not offered for agent work until a probe or the user says so.
export type Capabilities = {
  tools: boolean | "unknown";
  vision: boolean | "unknown";
  thinking?: boolean;
  embeddingOnly?: boolean;
  remote?: boolean; // served elsewhere even though a local server answers (Ollama cloud models)
  contextTokens?: number;
  toolsVerified?: boolean; // a live probe returned a valid tool call
};

export type ModelInfo = {
  provider: ProviderId;
  id: string;
  label?: string;
  local: boolean;
  capabilities: Capabilities;
  sizeBytes?: number;
  parameters?: string;
  quantization?: string;
  loaded?: boolean;
};

export type ContentPart = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export type ToolCall = { id: string; name: string; arguments: Record<string, unknown>; extra?: Record<string, unknown> };
// A call the model streamed but whose arguments never became valid JSON. It is reported, never executed.
export type InvalidToolCall = { id: string; name: string; raw: string; error: string };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; reasoning?: string; extra?: Record<string, unknown> }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type Usage = {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  costUsd?: number; // only when the provider itself reports what it charged (OpenRouter)
};

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
  reasoning?: "off" | "low" | "medium" | "high";
  onText?: (delta: string) => void;
  onFirstToken?: (ms: number) => void;
  requireLocal?: boolean; // the caller counted on this model running on this Mac: refuse one that doesn't
  format?: Record<string, unknown>; // a JSON schema the reply must follow (structured output), where supported
};

export type ChatResult = {
  text: string;
  toolCalls: ToolCall[];
  invalidToolCalls: InvalidToolCall[];
  reasoning?: string;
  extra?: Record<string, unknown>; // provider fields that must travel back with the assistant message
  usage: Usage;
  finishReason?: string;
  ttftMs?: number;
  ms: number;
};

export type Health = { ok: boolean; ms: number; reason?: string; version?: string };

// Thrown for anything that is not a model answer. `retryable` is true only for transport problems and overload,
// never for bad requests, missing models or rejected keys.
export class ProviderError extends Error {
  status?: number;
  retryable: boolean;
  kind: "network" | "timeout" | "cancelled" | "auth" | "not_found" | "rate_limit" | "server" | "bad_request" | "protocol";
  constructor(kind: ProviderError["kind"], message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryable = kind === "network" || kind === "timeout" || kind === "rate_limit" || kind === "server";
  }
}

export interface Provider {
  id: ProviderId;
  label: string;
  local: boolean;
  configured(): boolean;
  health(signal?: AbortSignal): Promise<Health>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  chat(req: ChatRequest): Promise<ChatResult>;
  unload?(model: string): Promise<void>;
}

type Init = RequestInit & { timeoutMs?: number; idleMs?: number; signal?: AbortSignal };

// An open HTTP exchange. The deadline, the idle timer and the caller's cancellation stay attached until the body is
// read or close() runs, so a stalled stream or a stop ends it instead of hanging.
export class Exchange {
  res!: Response;
  private ctl = new AbortController();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private idle?: ReturnType<typeof setTimeout>;
  private unlink: () => void = () => {};
  readonly host: string;
  private url: string;
  private init: Init;
  constructor(url: string, init: Init) { this.url = url; this.init = init; this.host = new URL(url).host; }

  async open(): Promise<this> {
    const { signal, timeoutMs = 60000 } = this.init;
    this.timers.push(setTimeout(() => this.fail(new ProviderError("timeout", `${this.host} took longer than ${Math.round(timeoutMs / 1000)} s`)), timeoutMs));
    const onAbort = () => this.fail(new ProviderError("cancelled", "Cancelled"));
    if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
    this.unlink = () => signal?.removeEventListener("abort", onAbort);
    this.touch();
    try {
      this.res = await fetch(this.url, { ...this.init, signal: this.ctl.signal });
    } catch (err) {
      this.close();
      throw this.mapped(err);
    }
    if (!this.res.ok) {
      const body = (await this.res.text().catch(() => "")).slice(0, 400);
      this.close();
      throw statusError(this.res.status, body, this.host);
    }
    return this;
  }

  async json<T = Record<string, unknown>>(): Promise<T> {
    try { return await this.res.json() as T; }
    catch (err) { throw this.mapped(err, "protocol"); }
    finally { this.close(); }
  }

  async *lines(): AsyncGenerator<string> {
    const reader = this.res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        this.touch();
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          yield line;
        }
      }
      if (buf.trim()) yield buf;
    } catch (err) {
      throw this.mapped(err);
    } finally {
      reader.releaseLock();
      this.close();
    }
  }

  close() {
    for (const t of this.timers) clearTimeout(t);
    clearTimeout(this.idle);
    this.unlink();
  }

  private touch() {
    if (!this.init.idleMs) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.fail(new ProviderError("timeout", `${this.host} stopped sending for ${Math.round(this.init.idleMs! / 1000)} s`)), this.init.idleMs);
  }
  private fail(e: ProviderError) { if (!this.ctl.signal.aborted) this.ctl.abort(e); }
  private mapped(err: unknown, fallback: ProviderError["kind"] = "network"): ProviderError {
    if (err instanceof ProviderError) return err;
    if (this.ctl.signal.aborted && this.ctl.signal.reason instanceof ProviderError) return this.ctl.signal.reason;
    const cause = (err as Error)?.cause as { code?: string; message?: string } | undefined;
    const why = cause?.code === "ECONNREFUSED" ? "connection refused (is it running?)" : cause?.message ?? (err as Error)?.message ?? String(err);
    return new ProviderError(fallback, fallback === "protocol" ? `${this.host} sent an unreadable reply: ${why}` : `Can't reach ${this.host}: ${why}`);
  }
}

export const exchange = (url: string, init: Init) => new Exchange(url, init).open();
export async function getJson<T = Record<string, unknown>>(url: string, init: Init = {}): Promise<T> {
  return (await exchange(url, { timeoutMs: 8000, ...init })).json<T>();
}

// Error bodies can echo request details; keep them short and strip anything that looks like a key.
export function statusError(status: number, body: string, host: string): ProviderError {
  const clean = redact(body).replace(/\s+/g, " ").trim();
  const kind = status === 401 || status === 403 ? "auth" : status === 404 ? "not_found" : status === 429 ? "rate_limit" : status >= 500 ? "server" : "bad_request";
  return new ProviderError(kind, `${host} returned ${status}${clean ? `: ${clean.slice(0, 240)}` : ""}`, status);
}

// Keys must never reach a log, an audit row or an error message.
export const redact = (s: string) => s.replace(/(sk-[A-Za-z0-9_\-]{8,}|sk_[A-Za-z0-9_\-]{8,}|AIza[0-9A-Za-z_\-]{20,}|gsk_[A-Za-z0-9]{10,}|Bearer\s+[A-Za-z0-9._\-]{10,}|key=[A-Za-z0-9._\-]{10,})/g, "[redacted]");

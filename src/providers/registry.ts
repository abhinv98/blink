// Every provider Blink can think with: where it lives, how it authenticates, and the ways its API differs from
// plain OpenAI Chat Completions. Suggested model IDs were checked against each provider's own pricing or model
// pages on 18 December 2026; setup lists the models your account actually has.
import type { ProviderId } from "./types.ts";

export type Quirks = {
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  streamUsage?: boolean; // send stream_options.include_usage
  reasoningField?: "reasoning_content" | "reasoning"; // where streamed reasoning arrives
  reasoningEcho?: boolean; // DeepSeek: reasoning_content must be sent back on requests that carry tools
  extraContentEcho?: boolean; // Gemini: tool_calls[].extra_content carries thought signatures that must come back
  deepseekThinking?: boolean; // DeepSeek: {"thinking": {"type": "enabled" | "disabled"}}
  reasoningEffort?: boolean; // accepts reasoning_effort
  reportsCost?: boolean; // usage.cost is what the provider charged
  headers?: Record<string, string>;
};

export type ProviderDef = {
  id: ProviderId;
  label: string;
  kind: "anthropic" | "ollama" | "openai-compatible";
  baseUrl: () => string;
  keyEnv?: string;
  keyRequired: boolean;
  keyUrl?: string;
  docsUrl: string;
  suggested?: { fast?: string; smart?: string; vision?: string };
  quirks: Quirks;
  blurb: string;
};

const env = (name: string, fallback: string) => (process.env[name] || fallback).replace(/\/+$/, "");

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  ollama: {
    id: "ollama", label: "Ollama", kind: "ollama", keyRequired: false,
    baseUrl: () => env("BLINK_OLLAMA_URL", "http://127.0.0.1:11434"),
    docsUrl: "https://docs.ollama.com/api", quirks: {},
    blurb: "Local AI on this Mac. No API fees; nothing leaves the Mac.",
  },
  anthropic: {
    id: "anthropic", label: "Claude", kind: "anthropic", keyEnv: "ANTHROPIC_API_KEY", keyRequired: true,
    baseUrl: () => env("BLINK_ANTHROPIC_URL", "https://api.anthropic.com"),
    keyUrl: "https://platform.claude.com/settings/keys", docsUrl: "https://docs.claude.com/en/api/messages",
    suggested: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5", vision: "claude-sonnet-5-5" }, quirks: {},
    blurb: "Anthropic's API, through the Claude Agent SDK. Pay per use.",
  },
  openai: {
    id: "openai", label: "OpenAI", kind: "openai-compatible", keyEnv: "OPENAI_API_KEY", keyRequired: true,
    baseUrl: () => env("BLINK_OPENAI_URL", "https://api.openai.com/v1"),
    keyUrl: "https://platform.openai.com/api-keys", docsUrl: "https://developers.openai.com/api/docs",
    suggested: { fast: "gpt-6-luna", smart: "gpt-6.1-terra", vision: "gpt-6.1-terra" },
    quirks: { maxTokensField: "max_completion_tokens", streamUsage: true, reasoningEffort: true },
    blurb: "OpenAI's API with your own key. Pay per use.",
  },
  gemini: {
    id: "gemini", label: "Google Gemini", kind: "openai-compatible", keyEnv: "GEMINI_API_KEY", keyRequired: true,
    baseUrl: () => env("BLINK_GEMINI_URL", "https://generativelanguage.googleapis.com/v1beta/openai"),
    keyUrl: "https://aistudio.google.com/apikey", docsUrl: "https://aistudio.google.com/docs/openai",
    suggested: { fast: "gemini-3.5-flash-lite", smart: "gemini-3.8-flash", vision: "gemini-3.8-flash" },
    // Token counts in the stream: without them a priced call would have no cost (Google's OpenAI-compatibility docs send this).
    quirks: { extraContentEcho: true, reasoningEffort: true, streamUsage: true },
    blurb: "Gemini through Google's OpenAI-compatible endpoint. Free tier or pay per use.",
  },
  deepseek: {
    id: "deepseek", label: "DeepSeek", kind: "openai-compatible", keyEnv: "DEEPSEEK_API_KEY", keyRequired: true,
    baseUrl: () => env("BLINK_DEEPSEEK_URL", "https://api.deepseek.com"),
    keyUrl: "https://platform.deepseek.com/api_keys", docsUrl: "https://api-docs.deepseek.com",
    suggested: { fast: "deepseek-flash", smart: "deepseek-v4-pro", vision: "deepseek-flash" },
    quirks: { streamUsage: true, reasoningField: "reasoning_content", reasoningEcho: true, deepseekThinking: true, reasoningEffort: true },
    blurb: "DeepSeek's API. Low prices, servers in China.",
  },
  openrouter: {
    id: "openrouter", label: "OpenRouter", kind: "openai-compatible", keyEnv: "OPENROUTER_API_KEY", keyRequired: true,
    baseUrl: () => env("BLINK_OPENROUTER_URL", "https://openrouter.ai/api/v1"),
    keyUrl: "https://openrouter.ai/settings/keys", docsUrl: "https://openrouter.ai/docs",
    quirks: { reportsCost: true, reasoningField: "reasoning", headers: { "HTTP-Referer": "https://use2blink.dev", "X-Title": "Blink" } },
    blurb: "One key for many models; reports the exact cost of each request.",
  },
  groq: {
    id: "groq", label: "Groq", kind: "openai-compatible", keyEnv: "GROQ_API_KEY", keyRequired: true,
    baseUrl: () => env("BLINK_GROQ_URL", "https://api.groq.com/openai/v1"),
    keyUrl: "https://console.groq.com/keys", docsUrl: "https://console.groq.com/docs/openai",
    quirks: { reasoningField: "reasoning" },
    blurb: "Very fast hosted open models. Pay per use.",
  },
  lmstudio: {
    id: "lmstudio", label: "LM Studio", kind: "openai-compatible", keyEnv: "LM_API_TOKEN", keyRequired: false,
    baseUrl: () => env("BLINK_LMSTUDIO_URL", "http://127.0.0.1:1234/v1"),
    docsUrl: "https://lmstudio.ai/docs/developer", quirks: { streamUsage: true, reasoningField: "reasoning_content" },
    blurb: "Local models served by the LM Studio app. No API fees.",
  },
  custom: {
    id: "custom", label: "Custom OpenAI-compatible", kind: "openai-compatible", keyEnv: "BLINK_CUSTOM_API_KEY", keyRequired: false,
    baseUrl: () => env("BLINK_CUSTOM_URL", ""),
    docsUrl: "https://github.com/abhinv98/blink/blob/main/docs/providers.md#custom-endpoints", quirks: { streamUsage: process.env.BLINK_CUSTOM_STREAM_USAGE === "1" },
    blurb: "Any server that speaks OpenAI Chat Completions (vLLM, llama.cpp, LiteLLM…).",
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

// Local means the request never leaves this Mac: loopback addresses only. A LAN server is not local.
export function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch { return false; }
}
// A custom server on this Mac may be a proxy to a cloud model (LiteLLM and the like), so it counts as local only when
// you say the model runs here (BLINK_CUSTOM_LOCAL=1).
export const isLocalProvider = (p: ProviderId) =>
  p === "ollama" || p === "lmstudio" ? isLoopback(PROVIDERS[p].baseUrl())
  : p === "custom" ? isLoopback(PROVIDERS[p].baseUrl()) && process.env.BLINK_CUSTOM_LOCAL === "1" : false;

// Ollama cloud models ("gpt-oss:120b-cloud", "gemma4:cloud") are reached through the local server but run on
// ollama.com (https://docs.ollama.com/cloud). Their names say so; /api/show's remote_host confirms it at run time.
export const isCloudModelName = (p: ProviderId, model: string) => p === "ollama" && /(^|[:\-])cloud$/i.test(model.trim());
export const isLocalTarget = (p: ProviderId, model: string) => isLocalProvider(p) && !isCloudModelName(p, model);

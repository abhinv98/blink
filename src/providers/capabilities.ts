// What a model can actually do, from what its provider reports. Nothing here is assumed from a model's name:
// a capability no API reports stays "unknown" until a probe (blink models --probe) confirms it.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { totalmem } from "node:os";
import path from "node:path";
import type { Capabilities, ModelInfo, ProviderId } from "./types.ts";

export function ollamaCapabilities(show: { capabilities?: string[]; model_info?: Record<string, unknown> }): Capabilities {
  const c = show.capabilities ?? [];
  const ctxKey = Object.keys(show.model_info ?? {}).find((k) => k.endsWith(".context_length"));
  const embeddingOnly = c.includes("embedding") && !c.includes("completion");
  return {
    tools: c.length ? c.includes("tools") : "unknown",
    vision: c.length ? c.includes("vision") : "unknown",
    thinking: c.includes("thinking"),
    embeddingOnly,
    contextTokens: ctxKey ? Number(show.model_info![ctxKey]) : undefined,
  };
}

// LM Studio's /api/v1/models (https://lmstudio.ai/docs/developer/rest/list).
export function lmstudioCapabilities(m: { type?: string; capabilities?: { vision?: boolean; trained_for_tool_use?: boolean; reasoning?: unknown }; max_context_length?: number | null }): Capabilities {
  if (m.type && m.type !== "llm") return { tools: false, vision: false, embeddingOnly: m.type === "embedding" };
  return { tools: m.capabilities ? !!m.capabilities.trained_for_tool_use : "unknown", vision: m.capabilities ? !!m.capabilities.vision : "unknown",
    thinking: !!m.capabilities?.reasoning, contextTokens: m.max_context_length ?? undefined };
}

// OpenRouter's /models lists supported parameters and input modalities per model.
export function openrouterCapabilities(m: { supported_parameters?: string[]; architecture?: { input_modalities?: string[]; output_modalities?: string[] }; context_length?: number }): Capabilities {
  const out = m.architecture?.output_modalities;
  return { tools: m.supported_parameters ? m.supported_parameters.includes("tools") : "unknown",
    vision: m.architecture?.input_modalities ? m.architecture.input_modalities.includes("image") : "unknown",
    thinking: m.supported_parameters?.includes("reasoning"), embeddingOnly: out ? !out.includes("text") : undefined, contextTokens: m.context_length };
}

// Names that mark embedding, speech, image and moderation models on APIs that report nothing else.
const NOT_CHAT = /(embed|embedding|whisper|tts|transcribe|dall-e|image|moderation|rerank|guard|audio|realtime|veo|imagen|lyria|genie|bge-|nomic-embed)/i;
export const looksNonChat = (id: string) => NOT_CHAT.test(id);

// May this model run Blink's agent tools? Tool support must be reported or verified, or the user must have picked it.
export function eligible(m: Pick<ModelInfo, "capabilities" | "id">, userChosen = false): { ok: boolean; reason?: string } {
  const c = m.capabilities;
  if (c.embeddingOnly) return { ok: false, reason: "embedding model" };
  if (c.tools === false) return { ok: false, reason: "no tool calling" };
  if (c.tools === "unknown" && !c.toolsVerified && !userChosen) return { ok: false, reason: "tool calling not verified" };
  return { ok: true };
}

// ---------- probe results, kept between runs (~/.blink/capabilities.json) ----------
const FILE = () => path.join(process.env.BLINK_HOME ?? path.join(process.env.HOME ?? "", ".blink"), "capabilities.json");
type Probe = { tools: boolean; at: string; ms: number; note?: string };
export function probes(): Record<string, Probe> {
  try { return existsSync(FILE()) ? JSON.parse(readFileSync(FILE(), "utf8")) : {}; } catch { return {}; }
}
export function saveProbe(provider: ProviderId, model: string, p: Probe) {
  const all = probes();
  all[`${provider}:${model}`] = p;
  mkdirSync(path.dirname(FILE()), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(all, null, 1) + "\n");
}
export function withProbe(m: ModelInfo): ModelInfo {
  const p = probes()[`${m.provider}:${m.id}`];
  return p ? { ...m, capabilities: { ...m.capabilities, toolsVerified: p.tools, tools: m.capabilities.tools === "unknown" ? p.tools : m.capabilities.tools } } : m;
}

// ---------- local models worth trying on this Mac ----------
// Download sizes from ollama.com/library on 18 December 2026; Ollama lists tool support for each family.
// Capability is confirmed again with /api/show after download, and quality only by benchmark.
export const LOCAL_CANDIDATES = [
  { id: "qwen3:0.6b", bytes: 523e6, role: "fast", vision: false, note: "smallest with tool calling; quick but often misses multi-step commands" },
  { id: "qwen3:1.7b", bytes: 1.4e9, role: "fast", vision: false, note: "fast model for most 8 GB Macs" },
  { id: "llama3.2:3b", bytes: 2.0e9, role: "fast", vision: false, note: "alternative fast model" },
  { id: "qwen3:4b", bytes: 2.5e9, role: "reasoning", vision: false, note: "reasoning model for 8 GB Macs; slower" },
  { id: "qwen3-vl:2b", bytes: 1.9e9, role: "vision", vision: true, note: "smallest vision model with tool calling" },
  { id: "qwen3-vl:4b", bytes: 3.3e9, role: "vision", vision: true, note: "better vision; needs 16 GB to run beside another model" },
  { id: "qwen3:8b", bytes: 5.2e9, role: "reasoning", vision: false, note: "16 GB Macs and up" },
] as const;

// A model fits when its weights take at most a share of total memory, leaving room for macOS, the browser and Blink.
export function recommend(opts: { totalBytes?: number; freeDiskBytes?: number; installed?: string[] } = {}) {
  const total = opts.totalBytes ?? totalmem();
  const share = total <= 8.6e9 ? 0.33 : total <= 16.6e9 ? 0.4 : 0.5;
  const budget = total * share;
  return LOCAL_CANDIDATES.map((c) => {
    const installed = opts.installed?.includes(c.id) ?? false;
    const fitsMemory = c.bytes <= budget;
    const fitsDisk = installed || opts.freeDiskBytes === undefined || c.bytes + 1.5e9 <= opts.freeDiskBytes; // keep 1.5 GB free for swap
    return { ...c, installed, fitsMemory, fitsDisk, ok: fitsMemory && fitsDisk };
  });
}

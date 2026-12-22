// One Provider object per provider, created on first use.
import type { Provider, ProviderId } from "./types.ts";
import { PROVIDERS } from "./registry.ts";
import { OllamaProvider } from "./ollama.ts";
import { OpenAICompatibleProvider } from "./openai-compatible.ts";
import { AnthropicProvider } from "./anthropic.ts";

const made = new Map<ProviderId, Provider>();
export function getProvider(id: ProviderId): Provider {
  let p = made.get(id);
  if (!p) {
    const kind = PROVIDERS[id].kind;
    p = kind === "ollama" ? new OllamaProvider() : kind === "anthropic" ? new AnthropicProvider() : new OpenAICompatibleProvider(id);
    made.set(id, p);
  }
  return p;
}
export const setProvider = (id: ProviderId, p: Provider) => { made.set(id, p); }; // tests and benchmarks
export const resetProviders = () => made.clear();
export * from "./types.ts";

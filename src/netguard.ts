// Local Only, enforced in Blink's own process: once installed, fetch() refuses any address that isn't this Mac.
// The router already never chooses a cloud model in Local Only; this guard catches anything that would slip past it
// (a bug, a new code path, a dependency). It covers Blink's process only: the browser opening a site you asked for is
// a separate app, and is not AI inference.
import { isLoopback } from "./providers/registry.ts";

export class NetworkBlocked extends Error {}
let installed: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | null = null;
export const blockedAttempts: string[] = [];

export function installLocalOnlyGuard(): void {
  if (installed) return;
  const real = globalThis.fetch;
  installed = real;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isLoopback(url)) {
      let host = url; try { host = new URL(url).host; } catch {}
      blockedAttempts.push(host);
      throw new NetworkBlocked(`Local Only: Blink refused a request to ${host}`);
    }
    return real(input, init);
  }) as typeof fetch;
}

export function removeLocalOnlyGuard(): void {
  if (installed) { globalThis.fetch = installed; installed = null; }
}

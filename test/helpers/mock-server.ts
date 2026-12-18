// A local HTTP server that plays a provider's API, so adapter tests run without network, keys or cost.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type Handler = (req: IncomingMessage & { body: any }, res: ServerResponse) => void | Promise<void>;

export async function mockServer(routes: Record<string, Handler>) {
  const seen: { method: string; url: string; body: any; headers: IncomingMessage["headers"] }[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : undefined;
    seen.push({ method: req.method ?? "", url: req.url ?? "", body, headers: req.headers });
    const key = `${req.method} ${(req.url ?? "").split("?")[0]}`;
    const h = routes[key] ?? routes[(req.url ?? "").split("?")[0]];
    if (!h) { res.writeHead(404); res.end(JSON.stringify({ error: "no route " + key })); return; }
    await h(Object.assign(req, { body }), res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

export const json = (obj: unknown, status = 200): Handler => (_req, res) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };

export const ndjson = (chunks: unknown[], delayMs = 0): Handler => async (_req, res) => {
  res.writeHead(200, { "content-type": "application/x-ndjson" });
  for (const c of chunks) { res.write(JSON.stringify(c) + "\n"); if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); }
  res.end();
};

export const sse = (events: unknown[], delayMs = 0): Handler => async (_req, res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) { res.write(`data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`); if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); }
  res.end();
};

// OpenAI-style stream for one assistant turn: text, then tool calls with their arguments split into fragments.
export function openaiTurn(o: { text?: string; calls?: { name: string; args: string }[]; usage?: Record<string, unknown>; extra?: Record<string, unknown>; reasoning?: string }) {
  const ev: unknown[] = [];
  if (o.reasoning) ev.push({ choices: [{ index: 0, delta: { reasoning_content: o.reasoning } }] });
  if (o.text) for (const w of o.text.match(/.{1,6}/g) ?? []) ev.push({ choices: [{ index: 0, delta: { content: w } }] });
  (o.calls ?? []).forEach((c, i) => {
    ev.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `call_${i}`, type: "function", function: { name: c.name, arguments: "" }, ...(o.extra ? { extra_content: o.extra } : {}) }] } }] });
    for (const piece of c.args.match(/.{1,5}/g) ?? []) ev.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: piece } }] } }] });
  });
  ev.push({ choices: [{ index: 0, delta: {}, finish_reason: o.calls?.length ? "tool_calls" : "stop" }] });
  if (o.usage) ev.push({ choices: [], usage: o.usage });
  ev.push("[DONE]");
  return ev;
}

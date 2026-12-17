import { randomUUID } from "node:crypto";

const inbox = "98abrai@gmail.com";
const site = "https://use2blink.dev";
const origins = new Set([site, "https://blink-groundup.vercel.app"]);
const hits = new Map();

// A small burst limit per warm instance, in addition to the honeypot.
function limited(ip, now) {
  for (const [key, value] of hits) if (value.until <= now) hits.delete(key);
  const entry = hits.get(ip) || { count: 0, until: now + 60000 };
  hits.set(ip, entry);
  return ++entry.count > 4;
}

async function save(record) {
  const { put } = await import("@vercel/blob");
  await put(`contact/${record.received.slice(0, 10)}/${record.id}.json`, JSON.stringify(record), {
    access: "private", contentType: "application/json", addRandomSuffix: false
  });
}

async function notify({ name, email, message }) {
  const response = await fetch("https://formsubmit.co/ajax/" + inbox, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Origin: site, Referer: site + "/contact/" },
    body: JSON.stringify({ name, email, message, _subject: "Blink · New contact message", _url: site + "/contact/", _template: "table" }),
    signal: AbortSignal.timeout(12000)
  });
  const result = await response.json();
  if (/activat|confirm your email/i.test(String(result.message))) return "activation";
  return response.ok && String(result.success) === "true" ? "accepted" : "unconfirmed";
}

export function contactHandler(store, send) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const fail = code => res.status(code).json({ saved: false });
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return fail(405);
    }
    if (!origins.has(req.headers.origin)) return fail(403);
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return fail(415);
    if (Number(req.headers["content-length"]) > 16384) return fail(413);
    let fields;
    try { fields = req.body; } catch { return fail(400); }
    if (!fields || fields.website) return fail(400);
    const [name, email, message] = ["name", "email", "message"].map(key =>
      typeof fields[key] === "string" ? fields[key].trim() : "");
    if (!name || name.length > 90 || /[\r\n\0]/.test(name) ||
        email.length > 254 || !/^[^\s@<>\0]+@[^\s@<>\0]+\.[^\s@<>\0]+$/.test(email) ||
        !message || message.length > 3000 || message.includes("\0")) return fail(422);
    if (limited(req.headers["x-vercel-forwarded-for"] || req.socket?.remoteAddress, Date.now())) return fail(429);
    const record = { id: randomUUID(), received: new Date().toISOString(), name, email, message };
    try { await store(record); } catch (error) {
      console.error("contact: private storage unavailable", error.name);
      return fail(503);
    }
    let delivery;
    try { delivery = await send(record); } catch { delivery = "unconfirmed"; }
    if (delivery !== "accepted") console.warn("contact: notification", delivery, record.id);
    return res.status(201).json({ saved: true, delivery });
  };
}

export default contactHandler(save, notify);

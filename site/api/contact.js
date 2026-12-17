import { randomUUID } from "node:crypto";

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

export function contactHandler(store) {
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
    return res.status(201).json({ saved: true });
  };
}

export default contactHandler(save);

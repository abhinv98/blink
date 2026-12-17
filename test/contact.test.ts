import { test } from "node:test";
import assert from "node:assert/strict";
import { contactHandler } from "../site/api/contact.js";

const fields = { name: "Lee", email: "lee@example.org", message: "Question about Blink" };
async function run(body = fields, overrides = {}, store = async () => {}, send = async () => "accepted") {
  const req = { method: "POST", headers: { origin: "https://use2blink.dev", "content-type": "application/json" }, body, ...overrides };
  const response = { setHeader() {}, status(code: number) { return { json(data: object) { return { code, ...data }; } }; } };
  return contactHandler(store, send)(req, response);
}

test("contact rejects invalid and unsolicited requests", async () => {
  assert.equal((await run(fields, { method: "GET" })).code, 405);
  assert.equal((await run(fields, { headers: { origin: "https://example.org" } })).code, 403);
  for (const bad of [{ name: " " }, { email: "a@b.c\nbcc:other" }, { message: "x".repeat(3001) }, { website: "spam" }]) {
    assert.ok((await run({ ...fields, ...bad })).code >= 400);
  }
});
test("contact only sends after storage succeeds", async () => {
  const order: string[] = [];
  const result = await run(fields, {}, async () => { order.push("store"); }, async () => { order.push("send"); return "accepted"; });
  assert.deepEqual(order, ["store", "send"]);
  assert.deepEqual(result, { code: 201, saved: true, delivery: "accepted" });
  let sent = false;
  const failed = await run(fields, {}, async () => { throw Error(); }, async () => { sent = true; return "accepted"; });
  assert.equal(failed.code, 503);
  assert.equal(sent, false);
  const saved = await run(fields, {}, undefined, async () => { throw Error(); });
  assert.deepEqual(saved, { code: 201, saved: true, delivery: "unconfirmed" });
});

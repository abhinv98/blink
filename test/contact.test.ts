import { test } from "node:test";
import assert from "node:assert/strict";
import { contactHandler } from "../site/api/contact.js";

const fields = { name: "Lee", email: "lee@example.org", message: "Question about Blink" };
async function run(body = fields, overrides = {}, store: (record: unknown) => Promise<void> = async () => {}) {
  const req = { method: "POST", headers: { origin: "https://use2blink.dev", "content-type": "application/json" }, body, ...overrides };
  const response = { setHeader() {}, status(code: number) { return { json(data: object) { return { code, ...data }; } }; } };
  return contactHandler(store)(req, response);
}

test("contact rejects invalid and unsolicited requests", async () => {
  assert.equal((await run(fields, { method: "GET" })).code, 405);
  assert.equal((await run(fields, { headers: { origin: "https://example.org" } })).code, 403);
  for (const bad of [{ name: " " }, { email: "a@b.c\nbcc:other" }, { message: "x".repeat(3001) }, { website: "spam" }]) {
    assert.ok((await run({ ...fields, ...bad })).code >= 400);
  }
});
test("contact acknowledges only successful private writes", async () => {
  const records: unknown[] = [];
  const result = await run(fields, {}, async (record: unknown) => { records.push(record); });
  assert.equal(records.length, 1);
  assert.deepEqual(result, { code: 201, saved: true });
  const failed = await run(fields, {}, async () => { throw Error(); });
  assert.deepEqual(failed, { code: 503, saved: false });
});

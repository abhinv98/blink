import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const NATIVE_URL = new URL("../src/native.ts", import.meta.url).href;

test("native socket carries ready, requests, replies, and desktop input without spawning blinkd", async (t) => {
  const socketPath = process.platform === "win32"
    ? `\\\\.\\pipe\\blink-native-${randomUUID()}`
    : path.join(tmpdir(), `blink-native-${randomUUID()}.sock`);
  const server = createServer();
  const clients = new Set<Socket>();
  const received: Record<string, unknown>[] = [];
  let peer: Socket | undefined;
  server.on("connection", (socket) => {
    peer = socket;
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    socket.write(JSON.stringify({ event: "ready", actionPolicy: 1, accessibility: true }) + "\n");
    createInterface({ input: socket }).on("line", (line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      received.push(msg);
      if (msg.cmd !== "unanswered") socket.write(JSON.stringify({ id: msg.id, ok: true, ms: 1, echo: msg.value }) + "\n");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });

  const old = { app: process.env.BLINK_APP, socket: process.env.BLINK_NATIVE_SOCKET, resources: process.env.BLINK_RESOURCES };
  process.env.BLINK_APP = "1";
  process.env.BLINK_NATIVE_SOCKET = socketPath;
  process.env.BLINK_RESOURCES = ROOT;
  const { Native } = await import(NATIVE_URL);
  const native = new Native();
  t.after(async () => {
    native.close();
    for (const client of clients) client.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (process.platform !== "win32") rmSync(socketPath, { force: true });
    for (const [key, value] of Object.entries(old)) {
      const envKey = `BLINK_${key === "app" ? "APP" : key === "socket" ? "NATIVE_SOCKET" : "RESOURCES"}`;
      if (value === undefined) delete process.env[envKey]; else process.env[envKey] = value;
    }
  });

  assert.equal((await native.ready).actionPolicy, 1);
  assert.equal(native.proc, null);
  const reply = await native.call("echo", { value: 42 });
  assert.equal(reply.ok, true);
  assert.equal(reply.echo, 42);

  const input = new Promise<Record<string, unknown>>((resolve) => native.once("desktop_input", resolve));
  peer!.write(JSON.stringify({ event: "desktop_input", text: "Open Safari" }) + "\n");
  assert.equal((await input).text, "Open Safari");

  await native.call("desktop_event", { name: "audit", data: { text: "Open Safari", ok: true } });
  const audit = received.find((msg) => msg.cmd === "desktop_event");
  assert.equal(audit?.name, "audit");
  assert.deepEqual(audit?.data, { text: "Open Safari", ok: true });

  const pending = native.call("unanswered", {}, 10000);
  native.close();
  assert.equal((await pending).ok, false);
});

test("app mode requires a socket instead of trying to spawn blinkd", () => {
  const env: NodeJS.ProcessEnv = { ...process.env, BLINK_APP: "1" };
  delete env.BLINK_NATIVE_SOCKET;
  const script = `const { Native } = await import(${JSON.stringify(NATIVE_URL)});
    try { new Native(); console.log("no error"); } catch (err) { console.log(String(err)); }`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /BLINK_NATIVE_SOCKET is required/);
});

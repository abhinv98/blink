// Loaded with node --import: writes every TCP connection this process opens (host:port) to BLINK_CONNECTION_LOG.
// It wraps net.Socket.prototype.connect, which fetch (undici), http, https and tls all go through.
import net from "node:net";
import { appendFileSync } from "node:fs";

const log = process.env.BLINK_CONNECTION_LOG;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  try {
    const o = typeof args[0] === "object" && args[0] !== null ? (Array.isArray(args[0]) ? args[0][0] : args[0]) : { port: args[0], host: args[1] };
    const target = o.path ? `unix:${o.path}` : `${o.host ?? "localhost"}:${o.port}`;
    if (log) appendFileSync(log, target + "\n");
  } catch {}
  return connect.apply(this, args);
};

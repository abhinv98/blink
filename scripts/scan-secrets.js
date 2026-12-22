#!/usr/bin/env node
// Looks for credentials in the repository: every tracked file, and with --history every commit's added lines.
// Prints where, with the match redacted (never the secret itself), and exits 1 if anything is found.
//   node scripts/scan-secrets.js            tracked files
//   node scripts/scan-secrets.js --history  every line ever added, on every branch
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PATTERNS = [
  ["OpenAI key", /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}\b/],
  ["Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{32,}\b/],
  ["OpenRouter key", /\bsk-or-v1-[a-f0-9]{48,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Groq key", /\bgsk_[A-Za-z0-9]{40,}\b/],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{20,}\b/],
  ["Private key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ["Bearer token in code", /\bBearer\s+[A-Za-z0-9._~+/-]{40,}={0,2}/],
];
const redact = (s) => (s.length <= 10 ? "***" : `${s.slice(0, 6)}…${"*".repeat(4)} (${s.length} chars)`);
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 30 });
const findings = [];
function scan(where, text) {
  text.split("\n").forEach((line, i) => {
    for (const [name, re] of PATTERNS) {
      const m = line.match(re);
      if (m) findings.push(`${where}${where.includes(":") ? "" : `:${i + 1}`}  ${name}: ${redact(m[0])}`);
    }
  });
}

if (process.argv.includes("--history")) {
  let commit = "", file = "";
  for (const line of git("log", "-p", "--all", "--no-color", "--format=commit %H").split("\n")) {
    if (line.startsWith("commit ")) { commit = line.slice(7, 19); continue; }
    if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
    if (line.startsWith("+") && !line.startsWith("+++")) scan(`${commit} ${file}:`, line.slice(1));
  }
} else {
  for (const f of git("ls-files", "-z").split("\0").filter(Boolean)) {
    let text;
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    if (text.includes("\0")) continue; // binary
    scan(f, text);
  }
}
if (findings.length) {
  console.error(`Possible credentials (${findings.length}):\n${findings.map((x) => `  ${x}`).join("\n")}`);
  process.exit(1);
}
console.log(process.argv.includes("--history") ? "No credentials found in any commit." : "No credentials found in tracked files.");

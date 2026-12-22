import type { NativeReply, Reply } from "./native.ts";

type Request = (cmd: string, args: Record<string, unknown>) => Promise<NativeReply>;
type Ask = (question: string) => Promise<string>;

// Only the native helper can issue a challenge. Neither a model's "confirm" tool
// nor a previous voice answer can authorize a new operation.
export async function checkedCall(request: Request, cmd: string, args: Record<string, unknown>, ask?: Ask): Promise<Reply> {
  const first = await request(cmd, args);
  if (first.safety !== "confirm") return first;
  const { challenge, question } = first;
  const started = performance.now();
  let approved = false;
  try {
    if (ask && typeof challenge === "string" && typeof question === "string") {
      approved = /^yes[.!]?$/i.test((await ask(question)).trim());
    }
  } finally {
    if (!approved) await request("cancel_approval", { token: challenge });
  }
  const waitMs = Math.round(performance.now() - started);
  if (!approved) return { id: first.id, ok: false, ms: first.ms, waitMs, safety: "blocked",
    error: ask ? "Action not approved. Stop." : "Confirmation unavailable. Complete this action manually." };
  const retry = await request(cmd, { ...args, approval: challenge });
  if (!retry.ok) {
    await request("cancel_approval", { token: challenge });
    // The approved action timed out: it may have happened (the send went through, say). Say so, and keep it uncertain
    // so nothing repeats it.
    if ((retry as Reply).uncertain) return { id: retry.id, ok: false, ms: first.ms + retry.ms, waitMs, safety: "blocked", uncertain: true,
      error: `${cmd} timed out after you approved it and may have happened. Blink stopped so it isn't repeated: check the screen.` };
    return { id: retry.id, ok: false, ms: first.ms + retry.ms, waitMs, safety: "blocked", error: retry.safety === "confirm" ? "Approval failed" : retry.error ?? "Approval failed" };
  }
  return { ...retry, ms: first.ms + retry.ms, waitMs, safety: "approved" };
}

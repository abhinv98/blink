export type Step = {
  action: string; target: string; at: number; ms: number; ok: boolean; error?: string; streamed?: boolean;
  route?: string; safety?: "approved" | "blocked"; waitMs?: number;
};
export function modelRoute(model: string) {
  return /haiku/i.test(model) ? "haiku" : /sonnet/i.test(model) ? "sonnet" : model;
}

// Keep failed attempts even if a later route completes the command. A denied
// action is a user decision, not a routing error. A successful click may still
// be semantically wrong; only an independent check can establish that.
export function summarizeSteps(steps: Step[], defaultRoute: string) {
  const ordered = steps.map(s => ({ ...s, route: s.route ?? defaultRoute })).sort((a, b) => a.at - b.at);
  const index = ordered.findIndex(s => !s.ok && s.safety !== "blocked");
  const failed = ordered[index];
  const firstFailure = failed && { index, route: failed.route, action: failed.action, at: failed.at };
  return { steps: ordered, firstFailure };
}

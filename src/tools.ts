// Blink's tools, independent of any model SDK. Agent.tools() builds them with defineTool(); each engine adapts them:
// the Claude Agent SDK through toSdkTool(), MCP clients through registerMcpTools(), every other provider through
// toolSpec() + validateArgs(). All of them run the same handler, so the same gates apply whoever asked.
import { z } from "zod";
import { tool as sdkTool } from "@anthropic-ai/claude-agent-sdk";

export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type ToolResult = { content: ToolContent[]; isError?: boolean };
// Groups decide which tools a model is offered: small local models get the core set, vision needs a vision model.
export type ToolGroup = "core" | "lite" | "vision" | "creative" | "memory" | "parallel" | "ask";
export type BlinkTool = {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: never, extra?: unknown) => Promise<ToolResult>;
  annotations?: { readOnlyHint?: boolean };
  group: ToolGroup;
};

export function defineTool<S extends z.ZodRawShape>(name: string, description: string, inputSchema: S,
  handler: (args: z.infer<z.ZodObject<S>>, extra?: unknown) => Promise<ToolResult>,
  extras: { annotations?: { readOnlyHint?: boolean }; group?: ToolGroup } = {}): BlinkTool {
  return { name, description, inputSchema, handler: handler as BlinkTool["handler"], annotations: extras.annotations, group: extras.group ?? "core" };
}

export const textResult = (obj: unknown): ToolResult => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }] });

// Every model-generated call is checked here before its handler runs. Unknown keys are dropped, wrong types rejected.
export function validateArgs(t: BlinkTool, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  const parsed = z.object(t.inputSchema).safeParse(raw ?? {});
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, error: z.prettifyError(parsed.error).slice(0, 600) };
}

// JSON Schema that every provider we support accepts: no $schema, no additionalProperties, tuples as fixed-length arrays.
export function toolSchema(t: BlinkTool): Record<string, unknown> {
  const schema = z.toJSONSchema(z.object(t.inputSchema), { target: "draft-7" }) as Record<string, unknown>;
  return simplify(schema) as Record<string, unknown>;
}
function simplify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(simplify);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "$schema" || k === "additionalProperties" || k === "additionalItems") continue;
    out[k] = simplify(v);
  }
  if (Array.isArray(out.items)) { // draft-7 tuple: [{type:number},{type:number}] -> items {type:number}, fixed length
    const items = out.items as Record<string, unknown>[];
    out.items = items[0] ?? {};
  }
  return out;
}

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export const toolSpec = (t: BlinkTool): ToolSpec => ({ name: t.name, description: t.description, parameters: toolSchema(t) });

// The Claude Agent SDK path. Validation happens here too, so the same rules hold for every engine.
export function toSdkTool(t: BlinkTool) {
  return sdkTool(t.name, t.description, t.inputSchema, async (args, extra) => {
    const v = validateArgs(t, args);
    if (!v.ok) return { content: [{ type: "text" as const, text: `Invalid arguments for ${t.name}: ${v.error}` }], isError: true };
    return t.handler(v.value as never, extra) as never;
  }, t.annotations ? { annotations: t.annotations } : undefined);
}

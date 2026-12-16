// Blink's Mac tools as an MCP server, for the Claude desktop app (or any MCP client).
// The app does the thinking on your Claude plan; Blink reads the screen through Accessibility and acts.
// No API key is used here. `npm run setup` adds this to Claude's config when it finds the app:
//   { "mcpServers": { "blink": { "command": "node", "args": ["<blink>/src/mcp.ts"] } } }
import "./config.ts";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Native } from "./native.ts";
import { Agent } from "./agent.ts";
import { Focus } from "./focus.ts";

console.log = (...a: unknown[]) => console.error(...a); // stdout belongs to the MCP protocol

const native = new Native();
const ready = await native.ready;
if (ready.actionPolicy !== 1) {
  native.close();
  throw new Error("Outdated blinkd. Run npm run build:native and restart Blink.");
}
if (!ready.accessibility) console.error("blink: Accessibility permission is missing for Claude. Allow it in System Settings → Privacy & Security → Accessibility.");
void native.call("prime");
{ const scr = await native.call("screen"); if (scr.ok) process.env.BLINK_SCREEN = `${scr.w}x${scr.h}`; }

const agent = new Agent(native, new Focus(native));
// parallel starts its own Claude helpers (API key); confirm asks by voice. Claude asks you itself in the chat.
const tools = agent.tools().filter((t) => !["parallel", "confirm"].includes(t.name));

const server = createSdkMcpServer({
  name: "blink",
  version: "0.3.0",
  instructions: [
    "Blink controls this Mac through Accessibility: it reads windows as text and presses things by name, which is faster and uses far fewer tokens than screenshots.",
    "Prefer snapshot, read_page, find_text, switch_tab and do. Use look, click, drag and handwrite only when a window has no accessibility tree (games, canvases).",
    "If Blink blocks an action, stop. Leave sends, deletions, payments and other confirmations to the user. Never type into a terminal.",
  ].join(" "),
  tools,
});
await server.instance.connect(new StdioServerTransport());
native.on("exit", () => process.exit(0));

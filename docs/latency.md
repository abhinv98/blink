# Where the time went

Same task each time: "in the calculator work out 45 plus 38" — read the window, press 6 buttons. Typed, so no speech endpoint. Claude Haiku 5.5 through the Agent SDK. Times are from sending the command to the last button press.

| Step | Change | Done after |
| --- | --- | --- |
| 0 | First working version: one tool per action, defaults | 10.7 s |
| 1 | Turn off the account's claude.ai connectors in the session (`ENABLE_CLAUDEAI_MCP_SERVERS=false`, `strictMcpConfig`). They added hundreds of tool definitions; with all of them loaded the request was 1.19M tokens and failed outright | 4.4 s |
| 2 | One `do` tool that takes the whole list of steps, so a command is one model call instead of one per click; warm the session at boot; report done when the last step lands instead of after Claude's closing sentence | 1.9 s |
| 3 | Thinking off (`MAX_THINKING_TOKENS=0`; the SDK's `thinking: {type: "disabled"}` alone did not stop it on this model) | 1.4–1.6 s |
| 4 | Streaming execution: run each step as soon as its JSON is complete while Claude writes the rest | 1.3–1.6 s |

What is left, roughly: about 0.5 s to Claude's first token, about 0.5 s for Claude to write the steps, then the clicks themselves (about 30 ms each). Commands the fast path knows skip all of it and finish in tens of milliseconds.

Next levers: learned skills (replay a saved step sequence with no model call), a smaller first-token path for one-step commands, and pre-fetching the snapshot of the app the command names rather than only the frontmost one.

# Troubleshooting

Start with `blink doctor` (or `npm run blink -- doctor`). It checks macOS, Node, the native helper, the mode and which model each kind of task would use, each provider's key and connection, installed Ollama models, limits, memory and disk, and whether the ChatGPT and Claude apps are connected.

## Blink starts but says "No model set up"

Native commands work without a model. For everything else:

- Free and local: install Ollama ([ollama.com/download](https://ollama.com/download)), then `blink models ollama --pull qwen3:1.7b` and `npm run setup`.
- Your own key: `npm run setup` and choose a provider, or `blink keys set openai` then `blink mode performance` and `blink config set BLINK_CLOUD_PROVIDER openai`.
- Your ChatGPT or Claude plan: `blink connect chatgpt` or `blink connect claude`, then ask in that app.

## Ollama

| Message | Fix |
| --- | --- |
| `Can't reach 127.0.0.1:11434: connection refused` | Ollama isn't running. Open the Ollama app or run `ollama serve`. |
| `Ollama has no model "…"` | `ollama pull <model>`, or pick an installed one with `npm run setup`. |
| `… is an embedding model` | Embedding models (such as bge-m3) can't run commands. Choose a chat model with tools. |
| `… doesn't support tool calling` | Ollama reports no tool support for that model. `blink models ollama` shows which do. |
| `… answered without doing anything` | The model described an action instead of taking it. Small models do this often; try a larger one, or say the command more plainly. |
| Slow first command | The model is loading (about 3 s for qwen3:0.6b on an M-series Mac). Blink preloads it at start-up unless `BLINK_OLLAMA_PRELOAD=0`. |
| The Mac slows down | The model shares memory with your apps. Use a smaller model, or lower `BLINK_OLLAMA_KEEP_ALIVE` (for example `2m`). Blink unloads the model after each command when memory runs short. |

## Cloud providers

| Message | Fix |
| --- | --- |
| `no API key (blink keys set …)` | Add the key. Blink checks it against the provider's model list first, which costs nothing. |
| `… returned 401` | The key is wrong, expired or for another project. `blink keys set <provider>` replaces it. |
| `… returned 404` | The model name doesn't exist for your account. `blink models <provider>` lists the ones it does. |
| `unavailable after 2 failed attempts` | Two connection failures in a row pause that provider for 30 seconds, so Blink doesn't retry forever. Check your network. |
| `the price of … is unknown, and spending limits are set` | Blink won't spend an unknown amount against a limit. Add the price (`BLINK_PRICES`) or allow it (`blink config set BLINK_ALLOW_UNKNOWN_PRICE 1`). |
| `this task would pass its $… limit` / `today's $… limit is reached` | A limit stopped it before the request. Raise the limit or wait. `blink usage` shows what was spent. |
| `Stayed local: no cloud request was made` | You answered something other than "yes" to the paid fallback question. |

## The emergency stop shortcut

Ctrl+Option+Escape stops everything Blink is doing from any app: the current model request, parallel helpers, steps that were already queued, and the rest of a native command. Saying or typing "stop" does the same.

- "The emergency stop shortcut needs the new native helper": run `npm run build:native`, then restart Blink.
- "BLINK_STOP_KEY … isn't usable": a shortcut needs one key plus Control, Option or Command, for example `ctrl+opt+escape` or `cmd+shift+period`.
- The shortcut does nothing: it relies on the Accessibility permission Blink already uses. Check System Settings → Privacy & Security → Accessibility for your terminal app.

## ChatGPT and Codex

- Blink doesn't appear in `/mcp`: open ChatGPT → Settings → MCP servers and select Restart. Check that `~/.codex/config.toml` has `[mcp_servers.blink]` (`blink doctor` shows it).
- "Accessibility permission is missing": allow ChatGPT (or your terminal, for the Codex CLI) in System Settings → Privacy & Security → Accessibility.
- An action is refused with "Confirmation unavailable": over MCP, Blink can't ask you, so sends, deletions and quits are left to you.

## Claude

- "The Claude session failed … times in a minute": Blink stopped restarting the Claude process after three failures in a minute. Check the key and network, then restart Blink.
- Existing v0.2 settings (`BLINK_MODEL`, `BLINK_SMART_MODEL`) still apply until you run setup again.

## Blink says "Done, but Blink couldn't check the result"

Blink reads the Mac back after acting (front app, window title, address, tab count, volume, window frames). Without
Accessibility for the app Blink runs in, window titles and addresses can't be read, so tab and page actions are
reported as unchecked rather than done. Allow Accessibility in System Settings → Privacy & Security → Accessibility.

## "Already done earlier in this request: not repeated"

A retry or a second provider tried to repeat typing, a key, a press, a script or a new page that already ran in the
same request. Blink skips it so nothing happens twice. Ask again if you do want it done twice.

## "Blink's helper stopped"

The native helper (`bin/blinkd`) exited while an action was in progress. Blink can't tell whether that action
happened, so it doesn't repeat it: check the screen, then restart Blink. `npm run build:native` rebuilds the helper.

## Node version

Blink needs Node 24.2 or newer (`blink doctor` checks). With an older Node the MCP server for ChatGPT and Claude
exits without starting.

## Reports

`npm run report` reads `logs/audit.jsonl`. Each request shows the provider, model, tokens and where the cost came from; "?" means the cost is unknown. `blink usage` totals spending across sessions.

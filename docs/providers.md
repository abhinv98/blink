# Choosing how Blink thinks

Blink does everyday commands with no model at all. A model is used only when a command needs one, and you choose which: a free local model, a cloud provider with your own key, or an app you already pay for (ChatGPT or Claude) that drives Blink's tools.

Run `npm run setup` to choose, or change one setting at a time with the `blink` command (`npm link` once in the Blink folder installs it; `npm run blink -- <command>` works without installing).

## Ways to use Blink

| You have | Use | Cost |
| --- | --- | --- |
| Nothing | Native commands only: tabs, apps, links, find, zoom, scroll, windows | Free |
| An 8 GB or larger Apple Silicon Mac | Ollama or LM Studio with a small local model | Free; nothing leaves the Mac |
| An API key | Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Groq or any OpenAI-compatible endpoint | Pay per use, within your limits |
| The ChatGPT desktop app or Codex | `blink connect chatgpt`, then ask ChatGPT to do things on your Mac | Your ChatGPT plan |
| The Claude app | `blink connect claude`, then ask Claude | Your Claude plan |

The app routes (ChatGPT, Claude) use Blink's tools through MCP. The app's model plans; Blink reads windows as text, acts, and applies the same checks as every other route. Voice commands to Blink itself still use the mode you set.

## Modes

| Mode | What happens | Cloud requests |
| --- | --- | --- |
| `native` | Native commands only | None |
| `local` | Native first, then your local model | None, ever. A task the local model can't do fails with a reason. |
| `economy` | Native, then local, then the inexpensive cloud model | Only after a local model, and Blink asks first unless fallback is `auto` |
| `balanced` | Local for quick commands when its tool calling works, cloud for planning, writing and summaries | Yes, for reasoning tasks |
| `performance` | The cloud model for every model task, local if the cloud is unavailable | Yes |
| `custom` | The provider and model you list for each kind of task | As listed |

```sh
blink mode local
blink config set BLINK_CLOUD_FALLBACK ask      # never | ask | auto
blink doctor                                   # shows which model each kind of task would use
```

Blink picks the kind of task (quick, reasoning, vision) with keyword rules, not a model call. A paid model is never used silently after a local one: with fallback `ask`, Blink asks "Use OpenAI gpt-6-luna instead? It's a paid cloud model" and only a spoken or typed "yes" continues.

## Local models

### Ollama

1. Install Ollama from [ollama.com/download](https://ollama.com/download) (or `brew install ollama`) and start it.
2. `blink models ollama` lists installed models with what each can do, and the models that fit this Mac.
3. `blink models ollama --pull qwen3:1.7b` downloads one after asking, then tests its tool calling.
4. `npm run setup`, choose Ollama.

Blink reads each model's capabilities from Ollama (`/api/show`). Embedding models such as `bge-m3` and models without tool calling are listed but never used for commands. With no settings at all and no API key, Blink starts in Local Only mode with the installed Ollama models that support tools.

Suggested models, by memory (download sizes from ollama.com, 18 December 2026):

| Model | Size | Use | Fits 8 GB |
| --- | ---: | --- | --- |
| qwen3:0.6b | 523 MB | quick commands, single steps | yes |
| qwen3:1.7b | 1.4 GB | quick commands | yes |
| llama3.2:3b | 2.0 GB | quick commands | yes |
| qwen3:4b | 2.5 GB | reasoning | yes, alone |
| qwen3-vl:2b | 1.9 GB | screenshots | yes |
| qwen3-vl:4b | 3.3 GB | screenshots | 16 GB |
| qwen3:8b | 5.2 GB | reasoning | 16 GB |

How well a model does on Blink's tasks is measured, not assumed: see [the provider benchmark](provider-benchmark.md). On the 8 GB test Mac, `qwen3:0.6b` handled most single-step commands and few multi-step ones.

Models under 4 GB get one flat tool per action (`open_app`, `open_url`, `press_keys`, `type_text`, `click_named`) instead of the batched `do` tool; small models fill nested arguments badly. `BLINK_TOOLSET=full` or `lite` overrides this.

Settings: `BLINK_OLLAMA_URL` (default `http://127.0.0.1:11434`), `BLINK_OLLAMA_KEEP_ALIVE` (default `10m`), `BLINK_OLLAMA_NUM_CTX` (default 8192), `BLINK_OLLAMA_PRELOAD=0` to skip loading the model at start-up. When memory runs short, Blink unloads the model after each command.

### LM Studio

Start LM Studio's server (Developer tab), load a model, and choose LM Studio in setup. Blink reads tool and vision support from LM Studio's `/api/v1/models`. `BLINK_LMSTUDIO_URL` changes the address; `LM_API_TOKEN` is used if you turned on authentication.

## Cloud providers

Keys are checked against the provider's model list (no charge) and stored in the macOS Keychain, service `blink`, account `<provider>-api-key`. The provider's usual environment variable works too and takes precedence.

```sh
blink keys set openai        # typed without echo
blink keys list
blink keys delete openai
```

| Provider | Key | Endpoint | Suggested models | Notes |
| --- | --- | --- | --- | --- |
| Claude | `ANTHROPIC_API_KEY` | api.anthropic.com | claude-haiku-5-5, claude-sonnet-5-5 | Runs through the Claude Agent SDK, as in v0.2. `BLINK_CLAUDE_ENGINE=loop` uses the Messages API instead. |
| OpenAI | `OPENAI_API_KEY` | api.openai.com/v1 | gpt-6-luna, gpt-6.1-terra | Chat Completions with `max_completion_tokens`. |
| Gemini | `GEMINI_API_KEY` | generativelanguage.googleapis.com/v1beta/openai | gemini-3.5-flash-lite, gemini-3.8-flash | OpenAI-compatible endpoint. Thought signatures on tool calls are sent back, as [Google requires](https://aistudio.google.com/docs/thought-signatures). |
| DeepSeek | `DEEPSEEK_API_KEY` | api.deepseek.com | deepseek-flash, deepseek-v4-pro | Thinking is off for quick commands. With tools, reasoning is sent back on later requests, as [DeepSeek requires](https://api-docs.deepseek.com/guides/thinking_mode). Servers in China. |
| OpenRouter | `OPENROUTER_API_KEY` | openrouter.ai/api/v1 | your choice | Tool and vision support come from its model list. Each response reports its actual cost. |
| Groq | `GROQ_API_KEY` | api.groq.com/openai/v1 | your choice | No `messages[].name` (Groq rejects it). No built-in price: add one with `BLINK_PRICES`. |
| Custom | `BLINK_CUSTOM_API_KEY` (optional) | `BLINK_CUSTOM_URL` | your choice | Any server that speaks Chat Completions with tools (vLLM, llama.cpp server, LiteLLM). A loopback address counts as local. |

Suggested model IDs come from each provider's pricing pages on 18 December 2026. Setup lists the models your key can use.

### What has been checked, and how

| Provider | Status for v0.3.0 | Evidence |
| --- | --- | --- |
| Ollama | Live verified | Real inference with qwen3:0.6b: the provider benchmark (3 runs of 123 tasks), the Local Only network test, a live Calculator open. Larger models not measured yet. |
| OpenAI | Compatibility tested | Request and stream handling against a local stand-in server. With a real key, the model list (a free request) includes the suggested gpt-6-luna and gpt-6.1-terra. No paid request has been made. |
| Gemini | Compatibility tested | As OpenAI, including thought signatures. The live model list includes gemini-3.5-flash-lite and gemini-3.8-flash. No paid request. |
| Claude | Compatibility tested | Messages API streaming and tool input against a stand-in server; the Agent SDK engine through unit tests. No key on the test Mac, so nothing live. |
| DeepSeek | Compatibility tested | Reasoning sent back with tools, against a stand-in server. No key. |
| OpenRouter | Compatibility tested | Reported cost kept, against a stand-in server. No key. |
| Groq | Experimental | Only the generic OpenAI-compatible tests, plus the rule that drops `messages[].name`. No key. |
| LM Studio | Experimental | Capability fields parsed in tests; never run against LM Studio itself. |
| Custom | Compatibility tested | Stream timeouts and cancellation against a stand-in server, through the same OpenAI-compatible adapter the other tests use. When it counts as local (loopback and `BLINK_CUSTOM_LOCAL=1`) is tested in `router.test.ts`. |

"Compatibility tested" means the request format and responses were checked against the provider's documentation and
a local stand-in; it doesn't prove the provider's real API accepts every request.

Blink can't know whether a cloud model calls tools well until it tries. `blink models <provider> --probe <model> --allow-paid` sends one request of about 200 tokens and records the result.

### Custom endpoints

```sh
blink config set BLINK_CUSTOM_URL http://127.0.0.1:8000/v1
blink keys set custom            # only if the server wants a key
blink config set BLINK_INTELLIGENCE_MODE custom
blink config set BLINK_CUSTOM_FAST custom:my-model
```

`BLINK_CUSTOM_STREAM_USAGE=1` asks the server for token counts in the stream, if it supports `stream_options`.

## Custom mode

List provider and model pairs for each kind of task, best first:

```sh
blink config set BLINK_CUSTOM_FAST ollama:qwen3:1.7b,groq:openai/gpt-oss-20b
blink config set BLINK_CUSTOM_SMART deepseek:deepseek-v4-pro,ollama:qwen3:4b
blink config set BLINK_CUSTOM_VISION gemini:gemini-3.8-flash
```

## Spending and limits

| Setting | Meaning | Default |
| --- | --- | --- |
| `BLINK_BUDGET_TASK_USD` | most one command may spend | none (setup suggests 0.10) |
| `BLINK_BUDGET_DAY_USD` | per calendar day | none (setup suggests 1.00) |
| `BLINK_BUDGET_MONTH_USD` | per calendar month | none (setup suggests 10.00) |
| `BLINK_MAX_MODEL_CALLS` | model calls per command | 12 |
| `BLINK_MAX_TASK_SECONDS` | seconds per command | 180 |
| `BLINK_ALLOW_UNKNOWN_PRICE` | allow models with no known price while limits are set | off |
| `BLINK_PRICES` | your own prices, `{"groq:model":{"inPerM":0.1,"outPerM":0.3}}` | none |
| `BLINK_PAID_WARMUP` | `1` lets the Claude engine send a warm-up request at start (faster first command, costs a little), within the limits above | off |

Each paid request is checked against the limits before it is sent, with its worst-case cost reserved while it runs so requests in flight can't add up past a limit, and each finished call is written to the ledger at once. Limits count the whole command, across retries, fallbacks and helpers. The Claude Agent SDK reports cost only when its turn ends, so a Claude command can go over the per-command limit by up to one call. Costs come from, in order: the provider's own report (OpenRouter), the Claude SDK's report, list prices copied from the provider's pricing page (OpenAI, Gemini, DeepSeek, Claude, 18 December 2026), or your `BLINK_PRICES`. Otherwise the cost is shown as unknown, and with limits set such a model isn't used. Local models cost nothing in API fees; Blink still records their time and tokens.

`blink usage` shows today, this month, local against cloud, and each model's requests, tokens and cost source. The ledger (`~/.blink/usage.jsonl`) holds counts and costs only, never prompts or page text.

## The ChatGPT desktop app and Codex

The ChatGPT desktop app, the Codex CLI and the Codex IDE extension share one MCP configuration, `~/.codex/config.toml` ([OpenAI's documentation](https://learn.chatgpt.com/docs/extend/mcp)).

```sh
blink connect chatgpt            # adds [mcp_servers.blink], keeps a backup, leaves the rest of the file alone
blink connect chatgpt --remove
```

Then open ChatGPT, go to Settings → MCP servers and select Restart. Type `/mcp` in the composer to see Blink listed. The first time Blink acts, macOS asks to give ChatGPT Accessibility (System Settings → Privacy & Security → Accessibility). For the Codex CLI, it's your terminal app that needs it.

To add it by hand instead, in ChatGPT's Settings → MCP servers → Add server, choose STDIO, command `node` (the full path from `which node`), argument `<blink folder>/src/mcp.ts`. Or in `~/.codex/config.toml`:

```toml
[mcp_servers.blink]
command = "/opt/homebrew/bin/node"
args = ["/path/to/blink/src/mcp.ts"]
startup_timeout_sec = 20
tool_timeout_sec = 120
```

Blink's read-only tools are marked as such, so `default_tools_approval_mode = "writes"` in that table makes ChatGPT ask you before each action that changes something.

Over MCP, Blink has no way to ask you a question, so sends, deletions, quits and similar actions are refused and left to you. Payments always are.

## The Claude app

`blink connect claude` (or setup) adds Blink to `~/Library/Application Support/Claude/claude_desktop_config.json`. Quit and reopen Claude.

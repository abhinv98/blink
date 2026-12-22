# Blink voice, local AI, competitor research, and desktop app handoff

Last updated: 2026-12-22  
Current implementation commit: `34bf3be712e824845e5e147126b36c5116c1f4bf`  
Test DMG workflow: https://github.com/abhinv98/blink/actions/runs/50972387019

This document captures the product strategy, voice findings, competitor research, desktop implementation, verification state, and recommended next steps from the working session. It is intended to let another developer or AI agent continue without the earlier conversation.

---

## 1. Product mission and positioning

Blink is an open-source macOS computer-use application controlled by voice or text.

The desired position is:

> A fast, local-first, open computer operator for macOS. Common commands run deterministically without an API key. Small on-device models handle constrained reasoning where practical. Accessibility, app scripting, verification, and user-controlled safety come before unrestricted autonomy.

Important strategic conclusions:

- Do not try to out-train OpenAI or Anthropic foundation models with limited resources.
- Compete at the application layer: latency, reliability, privacy, personalization, repeatable workflows, cost, and open integrations.
- Do not promise that a small local model can match frontier models on arbitrary long-horizon or screenshot-only computer use.
- Win a narrower category first: instant everyday Mac commands and verified repeatable workflows.
- A small model is a tool, not the product. Users care about correct completed actions.
- Do not base marketing on the unsupported claim that API providers secretly train on API data. The stronger claim is that local inference removes the need to trust a provider's data policy.
- Avoid an unqualified “100% private” claim. Websites and online services explicitly opened by the user still communicate normally.

A good public description is:

> Blink performs common command routing and speech recognition on your Mac. No API key is required for built-in commands. Optional engines are clearly identified, and you can inspect what leaves the device.

---

## 2. What exists now

### Existing engine

Blink already had:

- A Swift native helper for speech, overlay, Accessibility, keyboard, mouse, and canvas
- A TypeScript orchestrator
- Deterministic commands through `src/fastpath.ts`
- Optional Claude Agent SDK reasoning
- Local whisper.cpp transcription or Apple Speech recognition
- Push-to-talk, wake, and always-listening modes
- Spoken stop/pause/resume controls
- Per-app parallel helpers
- MCP tools for Claude Desktop
- Confirmations for recognized sends, deletions, submissions, window closes, and quits
- Private-app restrictions and opt-in shell commands
- Timing and audit logs

### New desktop application implemented in this session

The desktop implementation includes six views:

- Home
- Activity
- Skills
- Models
- Settings
- Help & commands

It preserves the full current engine and adds:

- Native `Blink.app` lifecycle and desktop window
- Bundled Node runtime and production dependencies
- Bundled whisper.cpp server
- Private Unix-domain-socket JSON-lines transport between Node and the native app
- Desktop typed commands through a native bridge
- Live native audit events
- Settings with legacy `~/.blink/config.json` fallback and merge preservation
- API keys stored in macOS Keychain, never displayed back to the UI
- Whisper download with official Hugging Face metadata, expected size, SHA-256 verification, and atomic installation
- Offline canvas support through vendored Mermaid
- macOS CI test-DMG assembly and verification
- Explicit orchestrator-ready gating so typed commands are not lost during startup
- Non-blocking Claude warm-up and microphone authorization for deterministic commands
- Focus protection so commands do not type into Blink's own desktop window
- PTT key and speech-engine settings passed from Node into the native listener
- Responsive, accessible desktop UI with reduced-motion support
- Animated Blink eye: closed at rest, opens on hover/focus, pupil follows pointer, and closes immediately on pointer leave

### Design system

Primary website and app tokens:

- Ground: `#f7f7f7`
- Surface: `#ffffff`
- Raised: `#ebebeb`
- Ink/deep forest: `#0d2a1c`
- Muted: `#4f5c55`
- Accent yellow: `#f6e016`
- Dark guide/code surface: `#0b0d0c`
- Button hover greens: `#1c4430`, `#234f39`

The main command stage uses deep forest `#0d2a1c`, not generic black. Green is used for primary text, logo artwork, primary buttons, and dark privacy surfaces. The near-black shade is mainly for code and guide surfaces.

Typography:

- Stack Sans Headline for major headings and brand moments
- Stack Sans Text for reading and controls
- SF/system styling is retained for the existing overlay where appropriate

The existing dark Dynamic Island and semantic halo colors remain separate from the light desktop shell.

### Test DMG on GitHub

Successful workflow:

https://github.com/abhinv98/blink/actions/runs/50972387019

Artifact:

- Name: `Blink-arm64-test-dmg`
- Size: approximately 202 MB
- Includes DMG and SHA-256
- Artifact expires on 2026-12-29

This is an **ad-hoc-signed Apple Silicon test build**, not a notarized public release. Gatekeeper warnings are expected. Public distribution still requires Developer ID signing, notarization, and review of Anthropic's bundled-binary redistribution terms.

---

## 3. Voice diagnosis and recommended architecture

### Why Apple's roughly 100 ms and Whisper's roughly 500 ms were not equivalent measurements

The original voice path showed:

- `src/whisper.ts` used `ggml-small-q5_1.bin`, automatic language detection, four threads, and batch transcription.
- Whisper inference began only after push-to-talk release.
- Apple Speech streamed partial results and could act after text had been stable for 150 ms, with a 450 ms fallback wait.
- Apple therefore could act on a stable partial while Whisper always waited for the complete recording and batch inference.

The correct comparison is:

> Push-to-talk release → correct action started, including recognition and routing.

A local multilingual Whisper Small response around 500 ms is not inherently bad. General multilingual transcription around 100 ms is ambitious, but known commands can effectively complete around 100 ms through a constrained fast path.

### The recognition problem is also a command-understanding problem

The original `fastpath.ts` expects fairly exact grammar and entity names. Small errors in app names, site names, or command phrasing can cause a no-match or wrong route. Perfect general transcription is not required for reliable computer control. Correct intent and entities matter more than generic word error rate.

### Recommended voice pipeline

```text
PTT down
  ├─ Start audio immediately
  ├─ Snapshot front app/browser context
  ├─ Prefetch Accessibility state
  └─ Warm ASR and local planner concurrently
        ↓
Partial transcript for UI
        ↓
Final transcript + retained WAV fallback
        ↓
Deterministic normalization
  ├─ ASR artifact filtering
  ├─ Custom vocabulary
  ├─ Exact replacements
  ├─ Phonetic/entity correction with ambiguity rejection
  └─ Locale-aware command grammar
        ↓
Deterministic fast path first
        ↓
Small local structured planner when needed
        ↓
Validate against fresh live state
        ↓
Risk checks and confirmation where required
        ↓
Accessibility / AppleScript / keyboard / mouse
        ↓
Independent outcome verification
        ↓
Recover, choose another route, or stop and ask
```

Use partials for display initially. Only consider acting on stable partials later for a small allowlist of low-risk commands after evaluation. Do not speculatively execute sends, deletes, purchases, confirmations, or other consequential actions.

### Apple-first with Whisper fallback

For a configured Apple-supported language:

- Use stable, confident Apple output for an exact safe built-in command.
- Fall back to Whisper when Apple output is empty, uncertain, or unrecognized.
- Optionally run both at release in a performance mode so fallback does not add another full wait.
- Keep automatic multilingual mode Whisper-primary initially. Cache a confidently detected language later if useful.

Do not use a late Whisper result to reverse an already executed risky Apple action.

### Apple recognition improvements

`SFSpeechRecognitionRequest.contextualStrings` can bias recognition toward short app-specific phrases. Apple recommends brief phrases and no more than 100 entries.

Use:

- Installed/running app names
- Known site names
- Common command terms
- Short profile or tab entities
- User dictionary entries

Also evaluate:

- `result.transcriptions`, not just `bestTranscription`
- Segment confidence
- Recent partial-result stability
- Candidate ranking by confidence, valid command grammar, and real entities

### Whisper improvements to benchmark, not blindly ship

Current model is multilingual `small-q5_1`. Compare on the same command corpus:

- `base` versus `small`
- English-specific models when multilingual support is unnecessary
- Fixed or cached language versus `-l auto` on every utterance
- `--prompt` with Blink vocabulary and current app/site names
- `--no-context` for independent PTT commands
- `--no-fallback`
- `--best-of 1`
- `--flash-attn`
- Different thread counts instead of assuming four is optimal
- Metal/Core ML acceleration after inspecting server logs

The existing warm whisper server should remain. HTTP and WAV overhead should be measured before assuming they matter.

### Metrics that matter

Build a corpus of 100–300 real commands across accents, microphones, noise, speaking speeds, app/site names, and target languages/code-switching.

Measure:

- Correct-command rate
- Wrong-action rate
- No-action/fallback rate
- p50 and p95 release-to-action latency
- Cold and warm model startup
- Recognition confidence and alternatives
- Command success, not just word error rate

Separate failures into ASR, entity resolution, planning, grounding, execution, verification, and recovery.

---

## 4. VoiceInk: business model and technical lessons

### Why VoiceInk is paid despite being open source

VoiceInk is GPLv3. Open source does not require zero price. GPLv3 explicitly permits charging for copies and support.

Its documented model is:

- Public source that can be built locally
- Paid official precompiled app license
- Paid conveniences including Developer ID signing/notarization, automatic updates, support, and production iCloud dictionary sync
- Local source builds lack documented automatic updates and iCloud sync

Users are primarily paying for packaging, distribution, updates, support, and convenience, not necessarily a secret ASR engine.

Important for Blink:

- Do not copy substantial VoiceInk GPL source into MIT-licensed Blink. Reimplement ideas independently or use underlying libraries with compatible licenses.

### VoiceInk pipeline

```text
Global hotkey / PTT
  → Core Audio capture
  → 16 kHz mono Int16 WAV + optional live PCM
  → Streaming or batch transcription
  → Output filtering
  → Mode trigger handling
  → Vocabulary/phonetic correction
  → Paragraph formatting
  → Deterministic replacements
  → Optional AI enhancement
  → Paste / Respond / Custom Command
  → History and metrics
```

Technical details worth reusing conceptually:

- Prepared AUHAL capture with preallocated/ring buffers
- Embedded whisper.cpp rather than a server
- Whisper greedy decoding, Metal flash attention, optional VAD, and vocabulary in `initial_prompt`
- FluidAudio/Parakeet through Core ML
- Some streaming configurations repeatedly transcribe roughly once per second and stabilize words through agreement
- Apple path uses macOS 26 `SpeechAnalyzer`/`SpeechTranscriber`; Blink must retain `SFSpeechRecognizer` compatibility for macOS 14
- Refine cleanup runs through MLX in a separate XPC process
- Ollama is optional for local enhancement
- Vocabulary correction is deterministic, using spelling, pronunciation encodings, edit distance, thresholds, and ambiguity rejection
- App/website Modes select transcription, prompts, formatting, and output behavior
- Context capture and model preparation happen while the user is speaking
- Partial streaming text updates the UI but does not trigger paste or commands
- Output is normally clipboard/Cmd+V, direct Unicode typing, an AI response, or a user script

VoiceInk's Custom Command can pass final text through stdin and `VOICEINK_TRANSCRIPT`. It could prototype VoiceInk → Blink CLI, but it has a timeout, no structured result channel, no rich context payload, and no native confirmation/verification integration. Native Blink integration is the better product path.

### VoiceInk versus Wispr Flow

Publicly documented overlap includes:

- System-wide dictation
- Push-to-talk
- Cleanup and formatting
- Context awareness
- App-specific styles
- Dictionaries and replacements

VoiceInk can transcribe and clean up locally. Wispr Flow's official documentation says transcription requires cloud processing. Do not speculate about Wispr's proprietary implementation or claim VoiceInk copied it.

---

## 5. Competitor and counterpart map

Star counts are point-in-time observations from 2026-12-21 and will change. Features and benchmark results are project-reported unless independently checked. “Not documented” is not proof of absence.

### Direct and closely related computer-use projects

| Project | Approx. stars/status | What it does better or teaches |
|---|---:|---|
| [UI-TARS Desktop](https://github.com/bytedance/UI-TARS-desktop) | 39.6k; archived Nov 2026 | Packaged Mac/Windows app, open-weight GUI models, DOM/GUI/hybrid operators, SDK and event reports. Local zero-key setup is not conclusively documented. |
| [Cua](https://github.com/trycua/cua) | 36.7k; active | Accessibility/input drivers, isolated macOS VMs, background execution, SDKs, permissions, benchmark registry, trajectories. Infrastructure, not a turnkey voice agent. |
| [Agent-S](https://github.com/simular-ai/Agent-S) | 13.3k; very active | Signed installers, updates, local Ollama route, persistent sandboxes, human takeover, reflection/rollout selection, strong published benchmarks. Closest active product competitor. |
| [UI-TARS](https://github.com/bytedance/UI-TARS) | 11.7k; archived | Open specialized GUI weights and broad model benchmarks. Released 7B is weaker than the research-only full model. |
| [Bytebot](https://github.com/bytebot-ai/bytebot) | 11.1k; archived | Persistent isolated Ubuntu desktop, live view, human takeover, document workflows, Docker/Railway/Kubernetes deployment. |
| [Self-Operating Computer](https://github.com/OthersideAI/self-operating-computer) | 10.3k; sparse releases | Cross-platform setup, local Ollama, voice objectives, OCR and Set-of-Mark grounding. Docs warn about high local-model errors. |
| [Microsoft UFO](https://github.com/microsoft/UFO) | 10.2k; active | Windows UIA/Win32/COM plus vision, HostAgent/AppAgent separation, native-state validation, multi-app orchestration and benchmark integrations. |
| [Open Interpreter 01](https://github.com/OpenInterpreter/01) | 5.2k; dormant since 2024 | Actual voice computer control, local/fast profiles, local Whisper/LLM, teachable skills, client/server split. Avoid unrestricted `auto_run`. |
| [Computer Use OOTB](https://github.com/showlab/computer_use_ootb) | 2.0k; stale | Local UI-TARS/ShowUI planner/actor options, Windows support, multi-display and remote browser control. |
| [OpenAdapt](https://github.com/OpenAdaptAI/OpenAdapt) | 1.9k; active | Demonstration-to-deterministic replay, pre-write identity checks, post-write read-back, commit boundaries, write-ahead log, crash-safe exactly-once behavior, signed evidence. |

[Open Interpreter](https://github.com/openinterpreter/openinterpreter) has about 69k stars but is now primarily a coding agent with sandboxed shell/code execution, not the cleanest direct desktop-CUA comparison.

### Local voice and assistant projects

| Project | Approx. stars/status | What it does better or teaches |
|---|---:|---|
| [VoiceInk](https://github.com/Beingpax/VoiceInk) | 7.4k; active | Native Mac onboarding, signed app, multiple local ASR engines, live options, dictionaries, per-app modes, local cleanup, updates. Best Mac voice-product reference. |
| [Whispering](https://github.com/EpicenterHQ/epicenter/tree/main/apps/whispering) | 4.9k monorepo | Cross-platform installers, crash-safe recordings, ordered microphone state, vocabulary hints, signed updates, first-run Metal handling. |
| [Rhasspy](https://github.com/rhasspy/rhasspy) | 2.8k; archived | Offline grammar/slot intents, confidence rejection, custom pronunciations, command test UI. Copy concepts, not the archived stack. |
| [OpenVoiceOS](https://github.com/OpenVoiceOS/ovos-core) | Smaller repos; active ecosystem | Ordered intent routing, wake words, follow-up listening, replaceable stages, false-activation testing. |
| [Screenpipe](https://github.com/screenpipe/screenpipe) | 22.8k; active | Local screen/audio memory, Accessibility-first event capture, evidence-linked workflows, local search. Current license is source-available commercial, not OSI open source. |

### Adjacent browser/workflow leaders

| Project | Approx. stars/status | What it does better or teaches |
|---|---:|---|
| [Browser Use](https://github.com/browser-use/browser-use) | 124k; active | Local providers, doctor/setup, versioned benchmarks, reproducible traces, explicit agent-vs-evaluated success. Warns small models often fail tasks. |
| [Stagehand](https://github.com/browserbase/stagehand) | 26.4k; active | `observe`, `act`, `extract`, structured outputs, self-healing cached actions, repeated evals and failure taxonomies. |
| [Skyvern](https://github.com/Skyvern-AI/skyvern) | 23.7k; active | Validation blocks, durable supervision, heartbeat/stalled-run detection, reusable workflows, credential/human-interaction handling. |
| [LaVague](https://github.com/lavague-ai/LaVague) | 6.4k; stale | Planner/action-engine separation and declarative outcome evals. Avoid broad default telemetry and stale dependencies. |

### Blink's distinctive combination to preserve

- Deterministic natural-language fast path requiring no model inference
- Integrated local multilingual push-to-talk computer control
- Accessibility-first semantic control with screenshot/mouse fallback
- Action-specific confirmations and private-app fences
- Per-app concurrent helpers with a visual overlay
- Public latency/cost evidence with explicit verification limitations
- Open MIT code and model-neutral product direction

Do not turn Blink into another generic screenshot-only agent.

---

## 6. Highest-value lessons from competitors

### Agent-S

Copy the product bar: signed/notarized installers, updates, persistent state, local-model route, recovery, and independently meaningful task-success evidence.

### Cua

Copy execution contracts: isolated/background work, permission manifests, stale-capture protection, reconnect/no-replay behavior, SDKs, and benchmark infrastructure.

### OpenAdapt

Copy correctness primitives:

- Preconditions and fresh target identity before writes
- Independent read-back after writes
- Commit boundaries
- Idempotency keys
- Write-ahead log for crash recovery
- Reconciliation instead of blind retry when a write may have occurred
- Deterministic compiled replay with zero model calls

### Microsoft UFO

Copy the execution ladder: native APIs → accessibility → pixels. Formalize per-app agents, dependency graphs, app locks, and result-driven replanning.

### VoiceInk and Whispering

Copy voice-product engineering: prewarming, work during speech, dictionaries, per-app behavior, first-run model preparation, crash-safe recording, stage timings, and polished onboarding.

### Browser Use and Stagehand

Copy provider neutrality, reproducible evidence bundles, explicit result semantics, self-healing cached actions, `observe/act/extract/validate` primitives, and repeated versioned evaluations.

### OpenVoiceOS and Rhasspy

Copy ordered deterministic intent routing, declarative grammars with slots, follow-up state, confidence rejection, and wake-word recall/false-activation measurement.

---

## 7. Recommended local-model roadmap

### P0: local constrained planner

Add a model-neutral local inference interface, initially using an OpenAI-compatible local runtime or a small embedded runtime.

The planner must:

- Run after the deterministic fast path
- Produce strict JSON matching a shared `ActionPlan`
- Select only known tools/skills
- Resolve entities against real apps, tabs, sites, and controls
- Never emit unrestricted code or commands
- Never silently fall back to a cloud provider
- Refuse or ask when it cannot confidently map a request

Suggested hardware-conscious tiers to benchmark:

- No model for exact commands
- Approximately 1B–3B text model for intent/entity/tool selection
- Approximately 3B–8B text model for constrained multi-step planning if memory/latency permit
- Optional small vision-language model only after text/Accessibility execution is reliable

Use an 8 GB Apple Silicon baseline if the efficiency claim matters. Keep models warm, quantized, short-output, and grammar-constrained.

Do not train from scratch. First measure pretrained models on Blink tasks. Fine-tune with LoRA/QLoRA only after verified traces show systematic failures.

### P0: verification and recovery

Every action should support:

```text
Preconditions → fresh target validation → action → postconditions
              → bounded recovery → verified success or human escalation
```

Distinguish:

1. Agent-declared success
2. Model-judged success
3. Externally verified state

For consequential writes, add idempotency, write-ahead logging, independent read-back, and reconciliation.

### P0: credible evaluation

Create 50–100 representative macOS tasks with repeated trials and independent outcome checks. Version tasks and save traces, screenshots, checker results, model/hardware details, latency, memory, and cost.

Include voice recordings and measure the complete release-to-verified-action path.

### P0/P1: productization

- Signed/notarized `.app` and DMG
- Guided permissions
- Model download/recovery
- Launch at login
- Signed updates
- Doctor/diagnostic view
- Stable app-owned permissions across updates
- No Node, Xcode, Homebrew, or Terminal requirement for users

### P1: voice improvements

- User dictionaries and deterministic replacements
- Phonetic entity correction with ambiguity rejection
- Per-app vocabulary and command modes
- Declarative locale-aware command grammars
- Non-English send/delete/payment safety fixtures
- Streaming ASR only after it wins on the same corpus
- Follow-up listening for confirmations/corrections
- Wake word later, with recall and false activations/hour tests

### P1: verified skills

Start with explicit user-created macros, then learn from successful traces.

A skill should contain:

- Typed arguments
- Preconditions
- Steps
- Postconditions
- Risk/approval policy
- Recovery route
- Verification evidence

Repeated workflows should become deterministic and require zero model calls.

### P2: later expansion

- Optional isolated/background execution
- Windows support after macOS reliability is strong
- Local evidence-linked history
- Stable plugin/SDK ecosystem
- Local vision fallback for accessibility-poor apps

---

## 8. Current implementation map

### TypeScript

- `src/paths.ts`: packaged resources, writable state, logs, socket path
- `src/config.ts`: app config, legacy fallback, no CWD `.env` in app mode
- `src/native.ts`: development stdio and packaged Unix-socket transport
- `src/main.ts`: app lifecycle, desktop input, audit forwarding, orchestrator readiness, non-blocking warm-up, PTT/STT propagation
- `src/agent.ts`: shared canvas/memory paths and optional Claude executable override
- `src/whisper.ts`: bundled server override, dynamic port, clean shutdown
- `src/focus.ts`: excludes Blink itself from keyboard targets

### Native Swift

- `native/AppShell.swift`: bundle detection, Node lifecycle, environment, single instance, restart/shutdown
- `native/NativeTransport.swift`: serialized JSON-lines over stdio or private Unix socket
- `native/DesktopWindow.swift`: desktop WKWebView, native bridge, permissions, initial status
- `native/DesktopServices.swift`: settings merge, Keychain, Whisper metadata/download/checksum
- `native/blinkd.swift`: existing helper plus packaged transport/resources/readiness/listener settings
- `native/canvas.html`: vendored Mermaid in packaged mode

### UI

- `ui/src/desktop.tsx`: application state and native event handling
- `ui/src/desktop.css`: Blink design system and responsive layouts
- `ui/src/desktop/BlinkEye.tsx`: animated eye with immediate close
- `ui/src/desktop/bridge.ts`: native message contract
- `ui/src/desktop/views.tsx`: Activity, Skills, Models, Settings, Help
- `native/desktop.html`: self-contained production desktop build
- `native/overlay.html`: existing self-contained overlay build

### Packaging

- `scripts/build-app.sh`: Apple Silicon app and ad-hoc test DMG
- `scripts/verify-app.sh`: resources, architectures, linkage, signatures, secrets, DMG checksum
- `.github/workflows/macos-test-app.yml`: macOS CI test and artifact upload
- `native/ThirdPartyNotices.txt`: third-party notices and redistribution warning

Pinned build inputs:

- Node.js 23.11.1 darwin-arm64
- whisper.cpp 1.9.6
- Mermaid 13.0.0

Checksums for these artifacts were verified during the session.

---

## 9. Verification completed on Windows

- Root test suite: 51 tests, 50 passed, 1 macOS-only test skipped
- Desktop TypeScript check passed
- Overlay and desktop production builds passed
- Seven desktop screenshots captured with no browser console errors
- Desktop design inspection: 0 failures, 0 warnings at desktop/tablet/mobile widths
- Shell-script syntax checks passed
- `Info.plist` parsed successfully
- No API keys or private key material found in the staged source scan

Screenshots from the session are local under `design/screenshots/` in the development checkout. The `design/` directory was intentionally not committed.

The GitHub macOS workflow subsequently completed successfully and uploaded the test DMG.

---

## 10. What still needs a physical Mac

The following are not proven by Windows tests or a successful CI artifact:

- Actual app launch from a quarantined DMG on a clean Mac
- Microphone, Speech Recognition, Accessibility, Screen Recording, Automation, and Files-and-Folders prompts
- Whether global modifier-only PTT requires Input Monitoring in the packaged app
- Node and Claude hardened-runtime entitlements for a public signed build
- Node/Claude/Whisper shutdown and restart behavior
- Unix-socket reconnect behavior under crashes
- Keychain prompts and persistence across updates
- Whisper model download on a real device
- Apple Speech and Whisper end-to-end transcription
- Accessibility actions, screenshots, AppleScript, and locked-screen safeguards
- Offline canvas rendering
- Multiple monitors, Retina displays, Spaces, and full-screen apps
- Actual memory use and release-to-action latency
- Packaged MCP behavior and singleton/permission ownership
- Anthropic binary redistribution rights for public release

Use a fresh macOS user with no repository, Node, Xcode tools, Homebrew, or existing Claude CLI configuration.

---

## 11. Commands

### Preview desktop UI on Windows

```powershell
cd C:\Users\rinne\Documents\training\blink\ui
npx vite --config vite.desktop.config.ts --host 127.0.0.1 --port 4174
```

Open:

http://127.0.0.1:4174/desktop.html?demo=1

Demo entries are explicitly marked as samples. Native actions are unavailable in a Windows browser.

### Run checks

```sh
npm test
cd ui
npx tsc --noEmit
npm run build
```

### Build and verify the test DMG on an Apple Silicon Mac

```sh
npm run build:app
npm run verify:app
```

Outputs:

```text
dist/Blink-arm64-test.dmg
dist/Blink-arm64-test.dmg.sha256
```

### Get the existing CI artifact

Open:

https://github.com/abhinv98/blink/actions/runs/50972387019

Download `Blink-arm64-test-dmg` from the workflow artifacts.

---

## 12. Recommended order for the next working session

1. **Run the test DMG on a clean Apple Silicon Mac.** Record launch, permission, IPC, voice, action, and shutdown failures before adding features.
2. **Fix packaged runtime issues and add a small launch smoke test** covering socket creation, Node ready, typed fast-path command, and clean quit.
3. **Add the local constrained planner** with strict `ActionPlan` output and no silent cloud fallback.
4. **Build the voice/task evaluation corpus** and publish release-to-verified-action results.
5. **Add verification/recovery and verified skills** using OpenAdapt-style commit boundaries and read-back.
6. **Improve voice normalization** using Apple contextual strings, Whisper prompts, dictionaries, and locale-aware grammars.
7. **Add Developer ID signing, notarization, and signed updates** after redistribution and entitlement checks.
8. **Only then expand** to background sandboxes, Windows, wake words, local vision, and broader autonomous workflows.

Useful first prompt for the next agent:

> Continue Blink from `docs/handoff-voice-and-desktop.md`. First inspect commit `34bf3be` and the successful test-DMG workflow. Do not add new features. On an Apple Silicon Mac, run the DMG on a clean user account and produce a launch/permission/IPC/voice/action/shutdown report. Fix only reproducible blockers, run the existing tests, and keep the current design system and full engine intact.

---

## 13. Primary sources used during research

- Blink repository: https://github.com/abhinv98/blink
- VoiceInk repository: https://github.com/Beingpax/VoiceInk
- VoiceInk build model: https://github.com/Beingpax/VoiceInk/blob/main/BUILDING.md
- GPLv3 section 4: https://www.gnu.org/licenses/gpl-3.0.en.html#section4
- Apple `contextualStrings`: https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/contextualstrings
- Apple alternative transcriptions: https://developer.apple.com/documentation/speech/sfspeechrecognitionresult/transcriptions
- Apple segment confidence: https://developer.apple.com/documentation/speech/sftranscriptionsegment/confidence
- whisper.cpp: https://github.com/ggml-org/whisper.cpp
- whisper.cpp server options: https://github.com/ggml-org/whisper.cpp/tree/master/examples/server
- Agent-S: https://github.com/simular-ai/Agent-S
- Cua: https://github.com/trycua/cua
- OpenAdapt: https://github.com/OpenAdaptAI/OpenAdapt
- Microsoft UFO: https://github.com/microsoft/UFO
- Browser Use: https://github.com/browser-use/browser-use
- Stagehand: https://github.com/browserbase/stagehand
- Skyvern: https://github.com/Skyvern-AI/skyvern
- OpenVoiceOS: https://github.com/OpenVoiceOS/ovos-core
- Rhasspy: https://github.com/rhasspy/rhasspy
- Whispering: https://github.com/EpicenterHQ/epicenter/tree/main/apps/whispering
- Open Interpreter 01: https://github.com/OpenInterpreter/01
- UI-TARS Desktop: https://github.com/bytedance/UI-TARS-desktop
- Self-Operating Computer: https://github.com/OthersideAI/self-operating-computer
- Screenpipe: https://github.com/screenpipe/screenpipe

Benchmark scores and vendor privacy statements should be treated as project/vendor claims until independently reproduced.

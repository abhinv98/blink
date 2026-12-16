// Drives Blink's real overlay (overlay.html, the same file the Mac app shows) inside the page's iframes,
// and the small interactions around it. Every number shown comes from docs/benchmark.md.
document.documentElement.classList.remove("no-js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

// The overlay inside an iframe, once its page is ready
function overlay(frame) {
  return new Promise((resolve) => {
    const ready = () => { const b = frame.contentWindow && frame.contentWindow.blink; b ? resolve(b) : setTimeout(ready, 80); };
    if (frame.contentDocument && frame.contentDocument.readyState === "complete") ready(); else frame.addEventListener("load", ready);
  });
}

// Words arriving while you hold the key
async function speak(b, text, perWord = 170) {
  b.hud({ text: "Listening… release Right Option to send", state: "listening" });
  const words = text.split(" ");
  for (let i = 1; i <= words.length; i++) { await sleep(perWord); b.hud({ text: words.slice(0, i).join(" "), state: "listening" }); }
  await sleep(180);
}

// What Blink does with a command, and what it measured doing that kind of thing
function plan(text) {
  const t = text.toLowerCase();
  if (/(wrong|bad|come on|useless|you failed)/.test(t)) return { kind: "pout", path: "Instant, no model (the face); Claude writes the reply", time: "Face at once, reply in about 3 s", cost: "About $0.006", reply: "Fair, I'll sit in the corner until you say go." };
  if (/\btab\b/.test(t)) return { kind: "instant", path: "Instant command, no model", time: "0.07 to 0.30 s", cost: "Free", reply: "Switched to the GitHub tab." };
  if (/(command f|find .* on (this|the) page)/.test(t)) return { kind: "find", path: "Instant command, no model", time: "0.8 to 1.0 s, every match boxed", cost: "Free", reply: "Found “jungle” 4 times." };
  if (/(link|button)$/.test(t) && /^(open|click|press)/.test(t)) return { kind: "instant", path: "Instant command, no model", time: "0.24 s", cost: "Free", reply: "Opened the link." };
  if (/(zoom|scroll|mute)/.test(t)) return { kind: "instant", path: "Instant command, no model", time: "Under 0.03 s", cost: "Free", reply: "Done." };
  if (/side by side/.test(t)) return { kind: "instant", path: "Instant, asks which Chrome profile", time: "1.6 s after you answer", cost: "Free", reply: "Chrome and Opera GX are side by side." };
  if (/windows back/.test(t)) return { kind: "instant", path: "Instant command, no model", time: "0.055 s", cost: "Free", reply: "Windows are back." };
  if (/(draw|diagram|canvas|sketch)/.test(t)) return { kind: "draw", path: "Claude Sonnet, drawn as it writes", time: "About 4.5 s for the whole diagram", cost: "About $0.07", reply: "There's the request, from browser to database." };
  return { kind: "claude", path: "Claude Haiku plans the steps", time: "About 2 s (median of our runs)", cost: "About $0.003", reply: "On it, done." };
}

async function perform(b, text, p, w) {
  b.draw({ clear: true });
  if (p.kind === "pout") {
    b.draw({ ttl: 9000, items: [{ type: "sticker", name: "pout", say: "boohoo", x: Math.max(20, w / 2 - 170), y: 92, size: 96 }] });
    b.hud({ text, state: "command" }); await sleep(1600);
    b.hud({ text: p.reply, state: "done" }); return;
  }
  if (p.kind === "instant") { b.hud({ text: p.reply, state: "done" }); return; }
  if (p.kind === "find") {
    b.hud({ text: p.reply, state: "done" }); return;
  }
  b.hud({ text, state: "command" });
  await sleep(700);
  b.hud({ text: "x", state: "agent" });
  if (p.kind === "draw") {
    const y = 100;
    b.draw({ ttl: 12000, items: [
      { type: "bubble", x: 30, y: y + 6, text: "Browser" },
      { type: "arrow", from: [150, y + 26], to: [w / 2 - 70, y + 26], bend: 0.05 },
      { type: "bubble", x: w / 2 - 50, y: y + 6, text: "Server" },
      { type: "arrow", from: [w / 2 + 70, y + 26], to: [w - 150, y + 26], bend: 0.05 },
      { type: "bubble", x: w - 135, y: y + 6, text: "DB" },
    ] });
    await sleep(2600);
  } else await sleep(1300);
  b.hud({ text: p.reply, state: "done" });
}

// The hero: three real kinds of command on a Wikipedia page, with the times Blink measured for each kind
(async () => {
  const frame = document.getElementById("hero-isle"), stage = document.getElementById("stage"), cap = document.getElementById("hero-caption");
  const b = await overlay(frame);
  const at = (el) => { const s = stage.getBoundingClientRect(), r = el.getBoundingClientRect(); return { x: r.left - s.left, y: r.top - s.top, w: r.width, h: r.height }; };
  const page = stage.querySelector(".page");
  const kiplings = () => {
    const hits = [];
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      const i = n.textContent.indexOf("Kipling");
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 7); hits.push(r.getBoundingClientRect()); }
    }
    const s = stage.getBoundingClientRect();
    return hits.map((r) => ({ x: r.left - s.left, y: r.top - s.top, w: r.width, h: r.height }));
  };
  const loop = [
    async () => { await speak(b, "find kipling on this page"); for (const r of kiplings()) b.highlight({ ...r, label: "Kipling" }); b.hud({ text: "Found “Kipling” 2 times.", state: "done" }); cap.textContent = "“find kipling on this page” · 0.8 s · no model"; },
    async () => { await speak(b, "open the rudyard kipling link"); b.highlight({ ...at(document.getElementById("kipling-link")), label: "Rudyard Kipling" }); b.hud({ text: "Opened the link.", state: "done" }); cap.textContent = "“open the rudyard kipling link” · 0.24 s · no model"; },
    async () => {
      await speak(b, "what is this page about");
      b.hud({ text: "what is this page about", state: "command" }); await sleep(1100);
      const t = at(page.querySelector(".page-title"));
      b.draw({ ttl: 6000, items: [
        { type: "note", x: Math.min(t.x + 300, stage.clientWidth - 300), y: t.y + 70, w: 270, text: "Kipling's jungle boy, raised by wolves in India" },
        { type: "arrow", from: [Math.min(t.x + 300, stage.clientWidth - 300), t.y + 90], to: [t.x + t.w + 8, t.y + 18] },
      ] });
      b.hud({ text: "It's about Mowgli, Kipling's jungle boy.", state: "done" }); cap.textContent = "“what is this page about” · 1.2 s · Claude Haiku · $0.003";
    },
  ];
  for (let i = 0; ; i = (i + 1) % loop.length) { await loop[i](); await sleep(5200); b.draw({ clear: true }); }
})();

// The command you can type
(async () => {
  const input = document.getElementById("cmd"), frame = document.getElementById("try-isle");
  const out = { path: document.getElementById("r-path"), time: document.getElementById("r-time"), cost: document.getElementById("r-cost") };
  const b = await overlay(frame);
  let run = 0;
  async function go(text) {
    const me = ++run, p = plan(text);
    out.path.textContent = p.path; out.time.textContent = p.time; out.cost.textContent = p.cost;
    await speak(b, text, reduced ? 0 : 90);
    if (me === run) await perform(b, text, p, frame.clientWidth);
  }
  let typing;
  input.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => input.value.trim() && go(input.value.trim()), 650); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(typing); go(input.value.trim()); } });
  document.querySelectorAll(".examples button").forEach((btn) => btn.addEventListener("click", () => { input.value = btn.dataset.cmd; go(btn.dataset.cmd); }));
  const seen = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { seen.disconnect(); go(input.value); } }, { threshold: 0.4 });
  seen.observe(frame);
})();

// How it works: the step in the middle of the screen sets the island's state
(async () => {
  const frame = document.getElementById("how-isle"), steps = [...document.querySelectorAll(".step")];
  const b = await overlay(frame);
  const show = async (state) => {
    const w = frame.clientWidth, h = frame.clientHeight;
    b.draw({ clear: true });
    if (state === "listen") { await speak(b, "find the newest issue and tell me about it", reduced ? 0 : 110); }
    if (state === "instant") { b.hud({ text: "Switched to the GitHub tab.", state: "done" }); b.highlight({ x: w * 0.12, y: h * 0.42, w: w * 0.5, h: 34, label: "GitHub · Issues" }); }
    if (state === "think") {
      b.hud({ text: "find the newest issue and tell me about it", state: "command" });
      await sleep(900);
      b.draw({ ttl: 15000, items: [
        { type: "ring", x: w * 0.12, y: h * 0.4, w: w * 0.5, h: 36 },
        { type: "note", x: w * 0.14, y: h * 0.56, w: Math.min(320, w * 0.72), text: "Newest issue: asks for private repos in the GitHub integration." },
        { type: "arrow", from: [w * 0.5, h * 0.56], to: [w * 0.42, h * 0.48] },
      ] });
      await sleep(1200);
      b.hud({ text: "It asks for private repo support.", state: "done" });
    }
  };
  let current = "";
  const pick = () => {
    const mid = innerHeight / 2;
    let best = steps[0], d = Infinity;
    for (const s of steps) { const r = s.getBoundingClientRect(), dist = Math.abs(r.top + r.height / 2 - mid); if (dist < d) { d = dist; best = s; } }
    steps.forEach((s) => s.classList.toggle("on", s === best));
    if (best.dataset.state !== current) { current = best.dataset.state; show(current); }
  };
  addEventListener("scroll", pick, { passive: true });
  pick();
})();

// Entrances, the bars, the shutter on the recording
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.18 });
document.querySelectorAll("section h1, section h2, .lead, .hero .btn, .reel-text p, .speed-note, .step, .tile, .faq-list button, .cta-text p, .dialog, .answer, .examples").forEach((el, i) => {
  el.classList.add("rise"); el.style.transitionDelay = `${(i % 4) * 75}ms`; io.observe(el);
});
document.querySelectorAll(".bars, .shutter").forEach((el) => io.observe(el));
document.querySelectorAll(".bars .pair").forEach((p, i) => p.querySelectorAll(".bar").forEach((bar, j) => { bar.style.transitionDelay = `${i * 70 + j * 40}ms`; }));

// Questions
const qs = [...document.querySelectorAll(".faq-list button")], as = [...document.querySelectorAll(".answer-text")];
const select = (n) => { qs.forEach((q) => q.setAttribute("aria-selected", String(q.dataset.a === n))); as.forEach((a) => (a.hidden = a.dataset.a !== n)); };
qs.forEach((q) => { q.addEventListener("click", () => select(q.dataset.a)); q.addEventListener("mouseenter", () => matchMedia("(hover: hover)").matches && select(q.dataset.a)); q.addEventListener("focus", () => select(q.dataset.a)); });

// Setup: the choice changes the commands; the button copies them
const seg = [...document.querySelectorAll(".seg button")], code = document.getElementById("install");
seg.forEach((s) => s.addEventListener("click", () => {
  seg.forEach((x) => x.setAttribute("aria-checked", String(x === s)));
  code.textContent = "git clone https://github.com/abhinv98/blink\ncd blink && npm install && npm run setup" + (s.dataset.stt === "any" ? "\n# in setup, choose \"Any language\"" : "");
}));
document.getElementById("copy").addEventListener("click", async () => {
  const done = document.getElementById("copied");
  try { await navigator.clipboard.writeText(code.textContent.split("\n").filter((l) => !l.startsWith("#")).join("\n")); done.textContent = "Copied. Paste it in Terminal; setup asks for your key and the rest."; }
  catch { done.textContent = "Select the commands above and copy them."; }
});

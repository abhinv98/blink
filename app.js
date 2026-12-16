// Drives Blink's real overlay (overlay.html, the same file the Mac app shows) and the page's small interactions.
// Every number on the page comes from docs/benchmark.md in the repo.
const root = document.documentElement;
root.classList.remove("no-js");
root.classList.add("js-motion");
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
async function speak(b, text, isCurrent) {
  b.draw({ clear: true });
  b.hud({ text: "Listening…", state: "listening" });
  const words = text.split(" ");
  for (let i = 1; i <= words.length; i++) {
    if (!reduced) await sleep(150);
    if (!isCurrent()) return false;
    b.hud({ text: words.slice(0, i).join(" "), state: "listening" });
  }
  await sleep(reduced ? 0 : 200);
  return isCurrent();
}

// Try it: pick a command, the real island runs it on the page fragment
(async () => {
  const frame = document.getElementById("isle"), screen = document.getElementById("screen"), fact = document.getElementById("fact");
  const page = screen.querySelector(".screen-page"), buttons = [...document.querySelectorAll("#cmds button")];
  const b = await overlay(frame);
  const box = (r) => { const s = screen.getBoundingClientRect(), k = +screen.dataset.scale || 1; return { x: (r.left - s.left) / k, y: (r.top - s.top) / k, w: r.width / k, h: r.height / k }; };
  const kiplings = () => {
    const hits = [], walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      let i = -1;
      while ((i = n.textContent.indexOf("Kipling", i + 1)) >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 7); hits.push(box(r.getBoundingClientRect())); }
    }
    return hits;
  };
  const commands = {
    find: { say: "find kipling on this page", fact: "0.8 s · no model · every match boxed", run: () => { const k = kiplings(); k.forEach((r) => b.highlight({ ...r, label: "Kipling" })); b.hud({ text: `Found “Kipling” ${k.length} times.`, state: "done" }); } },
    link: { say: "open the kipling link", fact: "0.24 s · no model · pressed by its name", run: () => { b.highlight({ ...box(document.getElementById("kipling-link").getBoundingClientRect()), label: "Rudyard Kipling" }); b.hud({ text: "Opened the link.", state: "done" }); } },
    ask: {
      say: "what is this page about", fact: "About 1.2 s · Claude Haiku · about $0.003",
      run: async (cur) => {
        b.hud({ text: "what is this page about", state: "command" }); await sleep(1100); if (!cur()) return;
        const t = box(page.querySelector(".screen-title").getBoundingClientRect()), w = 640;
        const nx = Math.max(16, Math.min(t.x + 170, w - 290));
        b.draw({ ttl: 7000, items: [
          { type: "note", x: nx, y: t.y + 120, w: Math.min(270, w - nx - 12), text: "Kipling's jungle boy, raised by wolves in India" },
          { type: "arrow", from: [nx + 30, t.y + 120], to: [t.x + 116, t.y + 22] },
        ] });
        b.hud({ text: "It's about Mowgli, Kipling's jungle boy.", state: "done" });
      },
    },
    pout: {
      say: "come on blink, that was bad", fact: "The face at once, no model · the reply from Claude in about 3 s",
      run: async (cur) => {
        b.draw({ ttl: 8000, items: [{ type: "sticker", name: "pout", say: "boohoo", x: 170, y: 110, size: 96 }] });
        b.hud({ text: "come on blink, that was bad", state: "command" }); await sleep(1500); if (!cur()) return;
        b.hud({ text: "Fair. I'll do better on the next one.", state: "done" });
      },
    },
  };
  let run = 0, auto = true;
  async function go(k) {
    const me = ++run, cur = () => me === run, c = commands[k];
    buttons.forEach((x) => x.setAttribute("aria-checked", String(x.dataset.k === k)));
    fact.textContent = c.fact;
    if (await speak(b, c.say, cur)) await c.run(cur);
  }
  buttons.forEach((btn) => btn.addEventListener("click", () => { auto = false; go(btn.dataset.k); }));
  // Arrow keys move through the commands, as in a radio group
  document.getElementById("cmds").addEventListener("keydown", (e) => {
    const i = buttons.findIndex((x) => x.getAttribute("aria-checked") === "true");
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault(); auto = false;
    const n = buttons[(i + d + buttons.length) % buttons.length]; n.focus(); go(n.dataset.k);
  });
  // Plays through the commands once it's on screen, until you pick one yourself
  const seen = new IntersectionObserver(async (es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    for (let i = 0; auto; i = (i + 1) % buttons.length) { await go(buttons[i].dataset.k); await sleep(5200); }
  }, { threshold: 0.4 });
  seen.observe(screen);
})();

// The island narrates: each section names itself as it reaches the middle of the screen
(() => {
  const guide = document.getElementById("guide"), text = document.getElementById("guide-text");
  let current = "";
  const set = async (s) => {
    if (s === current) return;
    current = s;
    text.classList.add("swap"); await sleep(reduced ? 0 : 170);
    text.textContent = s; text.classList.remove("swap");
  };
  const sections = [...document.querySelectorAll("[data-guide]")];
  const pick = () => {
    guide.classList.toggle("on", scrollY > innerHeight * 0.5);
    const mid = innerHeight * 0.5;
    const hit = sections.filter((s) => s.getBoundingClientRect().top <= mid).pop() || sections[0];
    if (scrollY > innerHeight * 0.5) set(hit.dataset.guide);
  };
  addEventListener("scroll", pick, { passive: true });
  pick();
})();

// Entrances, the shutter on the recording, the bar, the counting figures
const io = new IntersectionObserver((es) => es.forEach((e) => {
  if (!e.isIntersecting) return;
  e.target.classList.add("in"); io.unobserve(e.target);
  e.target.querySelectorAll("[data-count]").forEach(count);
}), { threshold: 0.12 });
const groups = [
  ".hero h1, .hero-sub, .hero .pill-btn",
  ".try-list h2, .cmds, .try-stage, .try-fact",
  ".speed h2, .tile, .ledger-h, .ledger table",
  ".band h2, .band-cap",
  ".how h2, .how-note",
  ".board > *",
  ".faq h2, .faq dl > div",
  ".start-text h2, .start-text p, .dialog",
  ".foot-mark, .foot-cols",
];
groups.forEach((sel) => document.querySelectorAll(sel).forEach((el, i) => { el.classList.add("rise"); el.style.transitionDelay = `${Math.min(i, 5) * 75}ms`; io.observe(el); }));
document.querySelectorAll(".hero-mark, .stages").forEach((el) => io.observe(el));
// A clip-path hides the shutter from IntersectionObserver, so watch its section instead
const shut = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.querySelector(".shutter").classList.add("in"); shut.unobserve(e.target); } }), { threshold: 0.25 });
document.querySelectorAll(".band").forEach((el) => shut.observe(el));

// On narrow screens the demo window keeps its real size and is scaled to fit
(() => {
  const stage = document.querySelector(".try-stage"), screen = document.getElementById("screen");
  const fit = () => {
    const s = Math.min(1, (stage.clientWidth - 8) / 640);
    screen.style.transform = s < 1 ? `scale(${s})` : "";
    screen.style.margin = s < 1 ? `${(-380 * (1 - s)) / 2}px ${(-640 * (1 - s)) / 2}px` : "";
    screen.dataset.scale = s;
  };
  addEventListener("resize", fit); fit();
})();
function count(el) {
  const to = parseFloat(el.dataset.count), dec = +el.dataset.dec, t0 = performance.now(), dur = reduced ? 0 : 1100;
  const tick = (t) => {
    const p = dur ? Math.min(1, (t - t0) / dur) : 1;
    el.textContent = (to * (1 - Math.pow(1 - p, 3))).toFixed(dec);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Install: the folder and the language change the commands; the button copies them
(() => {
  const seg = [...document.querySelectorAll(".seg button")], code = document.getElementById("install"), folder = document.getElementById("folder"), done = document.getElementById("copied");
  let any = false;
  const safe = () => (folder.value.trim().replace(/[^\w.\-~/]/g, "") || "blink");
  const render = () => {
    const f = safe();
    code.textContent = `git clone https://github.com/abhinv98/blink ${f}\ncd ${f} && npm install\nnpm run setup${any ? "    # choose “Any language”" : ""}\nnpm start`;
  };
  seg.forEach((s) => s.addEventListener("click", () => { any = s.dataset.stt === "any"; seg.forEach((x) => x.setAttribute("aria-checked", String(x === s))); render(); }));
  folder.addEventListener("input", render);
  document.getElementById("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(code.textContent.replace(/ +# .*$/m, "")); done.textContent = "Copied. Paste them in Terminal, then hold Right Option and say hello."; }
    catch { done.textContent = "Select the commands above and copy them."; }
  });
  render();
})();

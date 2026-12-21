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
// Watch the section because the shutter hides the video until it opens.
// Defer the 6 MB demo until it is in view and pause it offscreen.
const demo = document.querySelector(".band video");
const visibility = new IntersectionObserver(([entry]) => {
  if (entry.intersectionRatio >= 0.1) {
    demo.closest(".shutter").classList.add("in");
    demo.play().catch(() => { demo.controls = true; });
  } else {
    demo.pause();
  }
}, { threshold: 0.1 });
visibility.observe(demo.closest(".band"));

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
    const dir = f === "blink" ? "" : `BLINK_DIR=${f} `;
    code.textContent = `curl -fsSL https://use2blink.dev/install.sh | ${dir}sh${any ? "\n# then choose “Any language” in setup" : ""}`;
  };
  seg.forEach((s) => s.addEventListener("click", () => { any = s.dataset.stt === "any"; seg.forEach((x) => x.setAttribute("aria-checked", String(x === s))); render(); }));
  folder.addEventListener("input", render);
  document.getElementById("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(code.textContent.replace(/\s*# .*$/gm, "")); done.textContent = "Copied. Paste it in Terminal, then hold Right Option and say “Open Safari”."; }
    catch { done.textContent = "Select the command above and copy it."; }
  });
  render();
})();

// The eye in the hero: opens when you point at it, follows the pointer anywhere on the page,
// and closes a moment after you move away (or after a tap on a phone).
(() => {
  const svg = document.getElementById("eye");
  if (!svg) return;
  const $ = (id) => document.getElementById(id);
  const shape = $("eye-shape"), top = $("lid-top"), bottom = $("lid-bottom"), lashes = $("lashes"), iris = $("iris"), glint = $("glint");
  const L = [300, 205], R = [700, 205], LOW = 355, HIGH = 30; // the lid curves' end points and control heights
  let open = 0, want = 0, look = [500, 205], at = [500, 205], running = false, closing;
  const q = (t, cy) => [(1 - t) ** 2 * L[0] + 2 * (1 - t) * t * 500 + t * t * R[0], (1 - t) ** 2 * L[1] + 2 * (1 - t) * t * cy + t * t * R[1]];
  function paint() {
    const cy = LOW + (HIGH - LOW) * open;
    top.setAttribute("d", `M${L} Q500 ${cy} ${R}`);
    shape.setAttribute("d", `M${L} Q500 ${cy} ${R} Q500 ${LOW} ${L}Z`);
    // Lashes hang down from the closed lid and stand up from the open one
    const dir = open < 0.5 ? 1 : -1, len = 52 * Math.abs(2 * open - 1);
    lashes.setAttribute("d", [0.25, 0.5, 0.75].map((t) => {
      const [x, y] = q(t, cy), dx = 2 * (1 - t) * (500 - L[0]) + 2 * t * (R[0] - 500), dy = 2 * (1 - t) * (cy - L[1]) + 2 * t * (R[1] - cy);
      const n = Math.hypot(dx, dy), nx = (-dy / n) * dir, ny = (dx / n) * dir;
      return `M${x.toFixed(1)} ${y.toFixed(1)} L${(x + nx * len).toFixed(1)} ${(y + ny * len).toFixed(1)}`;
    }).join(" "));
    const midTop = q(0.5, cy)[1], midLow = q(0.5, LOW)[1], cyEye = (midTop + midLow) / 2;
    at = [at[0] + (look[0] - at[0]) * 0.18, at[1] + (look[1] - at[1]) * 0.18];
    const ix = Math.max(400, Math.min(600, at[0])), iy = Math.max(cyEye - 30, Math.min(cyEye + 30, at[1]));
    iris.setAttribute("cx", ix); iris.setAttribute("cy", iy);
    glint.setAttribute("cx", ix + 24); glint.setAttribute("cy", iy - 24);
  }
  function frame() {
    open += (want - open) * (reduced ? 1 : 0.2);
    if (Math.abs(want - open) < 0.002) open = want;
    paint();
    if (open !== want || open > 0) requestAnimationFrame(frame); else running = false;
  }
  const kick = () => { if (!running) { running = true; requestAnimationFrame(frame); } };
  // Where the pointer is, in the eye's own coordinates, pulled in toward the centre
  addEventListener("pointermove", (e) => {
    if (!want && !open) return;
    const m = svg.getScreenCTM(); if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const dx = p.x - 500, dy = p.y - 205, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 400);
    look = [500 + (dx / d) * 100 * k, 205 + (dy / d) * 40 * k];
  }, { passive: true });
  const hit = svg.querySelector(".eye-hit");
  hit.addEventListener("pointerenter", () => { clearTimeout(closing); want = 1; kick(); });
  hit.addEventListener("pointerleave", () => { clearTimeout(closing); closing = setTimeout(() => { want = 0; look = [500, 205]; kick(); }, 1500); });
  hit.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") return; clearTimeout(closing); want = 1; kick(); closing = setTimeout(() => { want = 0; kick(); }, 2500); });
  paint();
})();

import { drawEye, names, ink } from "./eye-art.js?v=eyes2";
import { scenes } from "./eye-scenes.js";

const root = document.querySelector(".foot-mark");
const track = root.querySelector(".eye-track");
const canvas = track.querySelector("canvas");
const center = track.querySelector(".eye-center");
const controls = root.querySelector(".eye-controls");
const caption = controls.querySelector("span");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const narrow = matchMedia("(max-width: 660px)");
const ctx = canvas.getContext("2d");
// Reuse each drawing while the same pose is travelling through a connector.
const sprites = new Map();
function spriteFor(name, pose) {
  if (!sprites.has(name)) {
    const sheet = document.createElement("canvas");
    sheet.width = 840;
    sheet.height = 600;
    sprites.set(name, { sheet, art: sheet.getContext("2d") });
  }
  const cached = sprites.get(name);
  if (cached.pose && Object.keys(pose).every(key => cached.pose[key] === pose[key])) return cached.sheet;
  cached.art.setTransform(2, 0, 0, 2, 420, 300);
  cached.art.clearRect(-210, -150, 420, 300);
  drawEye(cached.art, name, pose);
  cached.pose = pose;
  return cached.sheet;
}

const wrap = n => (n + names.length) % names.length;
const clamp = n => Math.min(1, Math.max(0, n));
const mix = (a, b, t) => a + (b - a) * t;
const ease = n => clamp(n) ** 2 * (3 - 2 * clamp(n));
let width, scale, radius, pods, visible, frame, last, wake, wink;
let current = 0, pending = 0, direction = 0, started, burst = -Infinity;
let hover = 0, gazeX = 0, gazeY = 0, x = 0, y = 0, tracking = false, attention = 0;

const auto = controls.querySelector(".eye-auto");
const countdown = auto.querySelector("circle");
let paused = false, autoTimer, clock, celebrate = false;
const duration = 3400;

function schedule() {
  clearTimeout(autoTimer);
  clock?.cancel();
  const running = !paused && !reduced.matches;
  caption.setAttribute("aria-live", running ? "off" : "polite");
  auto.setAttribute("aria-label", paused ? "Play carousel" : "Pause carousel");
  auto.querySelector("path").setAttribute("d", paused ? "M14 12L23 18L14 24Z" : "M15 13v10m6-10v10");
  if (!running || !visible || document.hidden || direction || pending) return;
  const delay = performance.now() - burst < duration ? 5600 : 4200;
  clock = countdown.animate({ strokeDashoffset: [0, -1] }, { duration: delay });
  autoTimer = setTimeout(() => move(1), delay);
}

function activate(now) {
  burst = reduced.matches && Number.isFinite(burst) ? -Infinity : now;
  wink = now + 90;
  schedule();
  kick();
}

function layout() {
  radius = narrow.matches ? 1 : 2;
  width = narrow.matches ? 790 : 1284;
  const half = narrow.matches ? 207 : 282;
  const gap = narrow.matches ? 48 : 52;
  const side = narrow.matches ? 140 : 152;
  const pixel = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(track.clientWidth * pixel);
  scale = canvas.width / width;
  canvas.height = Math.round(356 * scale);
  pods = [];
  for (let i = -radius; i <= radius; i++) {
    const inner = Math.abs(i) === 1;
    const w = !i ? half * 2 : inner ? side : 104;
    const h = !i ? 356 : inner ? 258 : 174;
    const cx = Math.sign(i) * (half + gap + (inner ? 0 : side + gap) + w / 2);
    pods.push({ i, cx, w, h, size: i ? w / 470 : narrow.matches ? .92 : 1.04 });
  }
  for (const b of track.querySelectorAll("[data-slot]")) b.remove();
  for (const pod of pods) {
    const b = pod.i ? document.createElement("button") : center;
    if (pod.i) {
      b.type = "button";
      b.dataset.slot = pod.i;
      b.tabIndex = -1; // Previous/next provide the same actions from the keyboard.
      track.append(b);
    }
    Object.assign(b.style, {
      left: (50 + 100 * (pod.cx - pod.w / 2) / width) + "%",
      top: (50 - 50 * pod.h / 356) + "%",
      width: (100 * pod.w / width) + "%",
      height: (100 * pod.h / 356) + "%"
    });
    pod.button = b;
  }
  label();
  draw(performance.now());
}

function label() {
  controls.querySelector("small").textContent = `${current + 1} / ${names.length}`;
  center.setAttribute("aria-label", "Play " + names[current] + " effect");
  caption.textContent = names[current] === "Demon" ? "It’s demon time" : names[current];
  for (const pod of pods) {
    if (pod.i) pod.button.setAttribute("aria-label", "Show " + names[wrap(current + pod.i)]);
  }
}

// One continuous silhouette. The pipe swells under pressure as the eyes pass.
function chambers(pressure) {
  ctx.beginPath();
  for (const p of pods) {
    ctx.roundRect(p.cx - p.w / 2, -p.h / 2, p.w, p.h, Math.min(76, p.w * .39));
    if (p.i === radius) break;
    const a = p.cx + p.w / 2, b = a + (narrow.matches ? 48 : 52);
    const r = 16 + 10 * pressure;
    ctx.moveTo(a - 1, -r - 20);
    ctx.bezierCurveTo(a + 1, -r + 7, b - 1, -r + 7, b + 1, -r - 20);
    ctx.lineTo(b + 1, r + 20);
    ctx.bezierCurveTo(b - 1, r - 7, a + 1, r - 7, a - 1, r + 20);
    ctx.closePath();
  }
  ctx.fillStyle = ink;
  ctx.fill();
  ctx.clip();
}

// Render the vector eye once. Squeeze vertical strips only where the walls
// narrow, so the leading edge can pop out before the trailing edge goes in.
function transport(sprite, from, to, t, pressure) {
  const sign = Math.sign(to.cx - from.cx);
  const entry = from.cx + sign * from.w / 2;
  const exit = to.cx - sign * to.w / 2;
  const middle = (entry + exit) / 2;
  const leaving = t < .5;
  const pod = leaving ? from : to;
  const time = leaving ? t : 1 - t;
  const u = clamp((time - .09) / .41);
  const reach = u * u * (2.5 - 1.5 * u);
  const bounce = Math.sin(Math.PI * clamp(time / .24));
  const push = sign * (leaving ? -1 : 1) * bounce;
  const cx = mix(pod.cx, middle, reach) + push * pod.size * 18;
  const sx = mix(pod.size, from.i && to.i ? .34 : .48, reach) * (1 - bounce * .1);
  const sy = mix(pod.size, .6, reach) * (1 + bounce * .12);
  const left = cx - 210 * sx, right = cx + 210 * sx;
  if (Math.abs(cx - middle) > 210 * sx + 82) {
    ctx.drawImage(sprite, left, -150 * sy, 420 * sx, 300 * sy);
    return;
  }
  const start = Math.round(left * scale), end = Math.round(right * scale);
  const step = Math.max(1, Math.round(scale * 1.7));
  for (let col = start; col < end; col += step) {
    const n = Math.min(step, end - col);
    const dist = Math.abs((col + n / 2) / scale - middle);
    const h = 150 * mix(.071 + .065 * pressure, sy, ease((dist - 20) / 62));
    ctx.drawImage(sprite, (col - start) * 840 / (end - start), 0, n * 840 / (end - start), 600,
      col / scale, -h, n / scale, 2 * h);
  }
}

function draw(now) {
  const still = reduced.matches;
  if (!direction && pending) {
    direction = Math.sign(pending);
    pending -= direction;
    started = now;
  }
  let t = direction ? clamp((now - started) / 1000) : 0;
  if (direction && (still || t === 1)) {
    current = wrap(current + direction + (still ? pending : 0));
    if (still) pending = 0;
    direction = t = 0;
    label();
    if (!pending && celebrate) {
      celebrate = false;
      activate(now);
    } else schedule();
  }
  const dt = Math.max(0, Math.min(50, now - (last || now)));
  last = now;
  const follow = (a, b) => Math.abs(a - b) < .002 ? b : mix(a, b, 1 - Math.exp(-dt / 70));
  x = still ? 0 : follow(x, gazeX);
  y = still ? 0 : follow(y, gazeY);
  attention = still ? 0 : follow(attention, tracking ? 1 : 0);
  const age = Math.max(0, now - wake);
  const phase = (age + 3600) % 5000;
  const blink = Math.min(Math.abs(now - wink), 5000 - phase, phase);
  const open = still || direction ? 1 : ease(age / 340) * ease(blink / 135);
  const elapsed = still && Number.isFinite(burst) ? 850 : Math.max(0, now - burst);
  const fx = ease(elapsed / 330) * ease((duration - elapsed) / 450);
  const time = fx ? elapsed / 1000 : 0;
  const pressure = Math.sin(Math.PI * ease((t - .24) / .52));
  const glance = !still && age < 1400 && !tracking ? -.7 * Math.sin(2 * Math.PI * age / 1400) : 0;
  ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
  ctx.clearRect(-width / 2, -179, width, 358);
  ctx.save();
  chambers(pressure);
  if (fx) {
    ctx.save();
    ctx.globalAlpha = fx;
    scenes[names[current]](ctx, time);
    // Keep each preview legible against the edges of the scene.
    for (const p of pods) {
      if (!p.i) continue;
      const inset = p.w * .065;
      ctx.beginPath();
      ctx.roundRect(p.cx - p.w / 2 + inset, -p.h / 2 + inset,
        p.w - 2 * inset, p.h - 2 * inset, p.w * .39 - inset);
      ctx.fillStyle = ink;
      ctx.fill();
    }
    ctx.restore();
  }
  for (const pod of pods) {
    const dest = pods[pod.i + radius - direction];
    const name = names[wrap(current + pod.i)];
    // Aim from the centre of each chamber. Nearby eyes move more than distant ones.
    const dx = x - pod.cx;
    const distance = Math.hypot(dx, y, pod.w * .36);
    const sprite = spriteFor(name, {
      open: pod.i ? 1 : open, fx: pod.i ? 0 : fx, time: pod.i ? 0 : time,
      x: mix(pod.i ? -.5 * Math.sign(pod.i) : glance, dx / distance, attention),
      y: attention * y / distance
    });
    ctx.imageSmoothingQuality = direction || !pod.i ? "low" : "medium";
    if (direction && dest) {
      transport(sprite, pod, dest, t, pressure);
    } else {
      const size = pod.size * (direction ? 1 - ease(t / .38) : 1 + (hover === pod.i && pod.i && !reduced.matches ? .095 : 0));
      ctx.drawImage(sprite, pod.cx - 210 * size, -150 * size, 420 * size, 300 * size);
      if (direction) {
        const next = pods[radius * (1 + direction)];
        const s = next.size * ease((t - .62) / .38);
        const incoming = narrow.matches
          ? spriteFor(names[wrap(current + direction * 2)], { open: 1, x: 0, y: 0, fx: 0, time: 0 })
          : sprite;
        ctx.drawImage(incoming, next.cx - 210 * s, -150 * s, 420 * s, 300 * s);
      }
    }
  }
  ctx.restore();
}

function tick(now) {
  frame = 0;
  draw(now);
  if (!visible || document.hidden || reduced.matches) return;
  const elapsed = now - wake;
  const next = (elapsed + 3600) % 5000;
  if (pending || direction || x !== gazeX || y !== gazeY || attention !== Number(tracking) || elapsed < 1600 ||
      now - burst < duration || next < 150 || next > 4850) kick();
  else idle = setTimeout(kick, 4855 - next);
}
let idle;
function kick() {
  clearTimeout(idle);
  if (!frame) frame = requestAnimationFrame(tick);
}
function show() {
  clearTimeout(idle);
  schedule();
  if (visible && !document.hidden) {
    wake = performance.now();
    kick();
  } else {
    hover = attention = 0;
    tracking = false;
  }
}

function move(n, play = false) {
  burst = -Infinity;
  celebrate = play;
  pending = play ? n - direction : Math.max(-2, Math.min(2, pending + n));
  if (!direction && !pending && play) {
    celebrate = false;
    return activate(performance.now());
  }
  schedule();
  kick();
}
root.addEventListener("focusin", e => {
  if (e.target !== auto && e.target.matches(":focus-visible")) {
    paused = true;
    schedule();
  }
});
root.addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  move(event.key === "ArrowRight" ? 1 : -1);
});
controls.addEventListener("click", event => {
  const b = event.target.closest("button");
  if (b === auto) {
    paused = !paused;
    schedule();
  } else if (b) move(Number(b.dataset.step));
});
let down, swiped;
track.addEventListener("pointerdown", e => { down = e.clientX; swiped = false; });
track.addEventListener("pointercancel", () => { down = null; });
track.addEventListener("pointerup", e => {
  if (down != null && Math.abs(e.clientX - down) > 32) {
    swiped = true;
    move(e.clientX < down ? 1 : -1);
  }
  down = null;
});
track.addEventListener("click", e => {
  if (swiped && e.detail) return;
  const b = e.target.closest("button");
  if (!b) return;
  if (b !== center) return move(Number(b.dataset.slot), true);
  if (direction || pending) celebrate = true;
  else activate(performance.now());
});
window.addEventListener("pointermove", e => {
  if (!visible || reduced.matches || e.pointerType === "touch") return;
  const box = center.getBoundingClientRect();
  tracking = true;
  gazeX = (e.clientX - box.left - box.width / 2) * 356 / box.height;
  gazeY = (e.clientY - box.top - box.height / 2) * 356 / box.height;
  hover = Number(e.target.dataset?.slot) || 0;
  kick();
});
document.documentElement.addEventListener("pointerleave", () => {
  tracking = false;
  hover = 0;
  kick();
});

wake = performance.now();
wink = -Infinity;
layout();
center.hidden = controls.hidden = false;
new ResizeObserver(layout).observe(track);
new IntersectionObserver(([entry]) => {
  visible = entry.intersectionRatio >= .25;
  show();
}, { threshold: .25 }).observe(root);
document.addEventListener("visibilitychange", show);
reduced.addEventListener("change", () => { schedule(); kick(); });

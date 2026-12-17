// Effects fill the same continuous silhouette as the eyes and pipes.
// Time is in seconds. Positions are deterministic so particles never flicker.
import { ink, gold } from "./eye-art.js?v=eyes2";

const turn = Math.PI * 2;
const heart = new Path2D("M0 22 C-55 -12 -13 -36 0 -14 C13 -36 55 -12 0 22");
const spark = new Path2D("M0 -1 Q.12 -.12 1 0 Q.12 .12 0 1 Q-.12 .12 -1 0 Q-.12 -.12 0 -1");
const seed = i => (Math.sin(i * 37 + 12) * 4638 % 1 + 1) % 1;

function stamp(c, shape, x, y, s, color, angle = 0) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(s, s);
  c.fillStyle = color;
  c.fill(shape);
  c.restore();
}

function rays(c, count, rotation, angle, color) {
  c.fillStyle = color;
  c.beginPath();
  for (let i = 0; i < count; i++) {
    const a = rotation + i * turn / count;
    c.moveTo(0, 0);
    c.lineTo(720 * Math.cos(a), 720 * Math.sin(a));
    c.lineTo(720 * Math.cos(a + angle), 720 * Math.sin(a + angle));
  }
  c.fill();
}

function sunrise(c, top, bottom) {
  const gradient = c.createLinearGradient(0, -178, 0, 178);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  c.fillStyle = gradient;
  c.fillRect(-650, -180, 1300, 360);
}

function blink(c, t) {
  sunrise(c, gold, gold);
  c.lineWidth = 4;
  c.strokeStyle = "#fff48e";
  for (let i = 0; i < 6; i++) {
    c.beginPath();
    c.ellipse(0, 0, (i + (t * 1.5) % 1) * 140, (i + (t * 1.5) % 1) * 83, 0, 0, turn);
    c.stroke();
  }
  for (let i = 0; i < 26; i++) {
    const a = i * 2.4, p = (seed(i) + t * .72) % 1;
    const r = 120 + p * 510;
    stamp(c, spark, r * Math.cos(a), r * .62 * Math.sin(a), Math.sin(Math.PI * p) * 25, i % 3 ? ink : "white", p * 1.4);
  }
}

function kawaii(c, t) {
  sunrise(c, "#ff75ab", "#ffd0c9");
  rays(c, 21, .28 * t, .14, "#fff2e455");
  for (let i = 0; i < 45; i++) {
    const p = (seed(i) + t * (.32 + seed(i + 21) * .32)) % 1;
    const x = (seed(i * 4 + 2) - .5) * 1260 + Math.sin(p * 7 + i) * 26;
    const y = 216 - p * 432;
    if (Math.abs(x) < 140 && Math.abs(y) < 105) continue;
    const size = .38 + seed(i + 3) * .82;
    const tilt = .38 * Math.sin(i + t * 3);
    stamp(c, heart, x, y + 3, size, "#c83170", tilt);
    stamp(c, heart, x, y, size, ["#ff3778", "#ffefea", "#fff185"][i % 3], tilt);
  }
}

function demon(c, t) {
  sunrise(c, "#210d25", "#c01b25");
  for (let layer = 0; layer < 3; layer++) {
    c.fillStyle = ["#cb1630", "#ff5120", "#ffaf24"][layer];
    c.beginPath();
    c.moveTo(-670, 182);
    for (let i = 0; i < 24; i++) {
      const x = i * 58 - 670;
      const base = 68 + layer * 51 + 9 * Math.cos(t * 6 + i);
      const tip = base - (60 + 66 * seed(i + 4 * layer) + 26 * Math.sin(t * 8 + i * 31)) * (Math.abs(x) < 160 ? .36 : 1);
      const lean = 27 * Math.sin(i + t * 5);
      c.quadraticCurveTo(x + 8, base - 43, x + 18, base - 40);
      c.bezierCurveTo(x + 13, base - 6, x + 46, tip + 54, x + 30 + lean, tip);
      c.bezierCurveTo(x + 73 + lean, tip + 42, x + 35, base - 14, x + 58, base);
    }
    c.lineTo(670, 182);
    c.fill();
  }
  for (let i = 0; i < 90; i++) {
    const p = (seed(i + 10) + t * (.45 + seed(i) * .5)) % 1;
    c.fillStyle = i % 2 ? "#ff9a36" : "#fff399";
    c.beginPath();
    c.ellipse((seed(i + 1) - .5) * 1280 + 12 * Math.sin(p * 9), 175 - p * 360, 2, 3 + seed(i) * 6, .36, 0, turn);
    c.fill();
  }
}

function angel(c, t) {
  sunrise(c, "#64baff", "#fff4cb");
  rays(c, 28, -.14 * t, .09, "#fffff480");
  for (let j = 0; j < 2; j++) {
    c.fillStyle = j ? "#fffef5" : "#d5ecff";
    for (let i = 0; i < 24; i++) {
      const x = (i * 60 + (j ? 45 : 23) * t) % 1440 - 720;
      const y = 121 + j * 48 + 50 * Math.cos(x / 100) + seed(i) * 25;
      c.beginPath();
      c.arc(x, y, 58 + 20 * seed(i + 1), 0, turn);
      c.fill();
    }
  }
  for (let i = 0; i < 18; i++) {
    c.save();
    c.translate(1180 * (seed(i) - .5) + 30 * Math.sin(t + i), ((seed(2 * i) + t * .29) % 1) * 430 - 215);
    c.rotate(.7 * Math.sin(t * 3 + i));
    c.fillStyle = "#ffffffeb";
    c.beginPath();
    c.ellipse(0, 0, 5, 14, .5, 0, turn);
    c.fill();
    c.restore();
  }
}

function orbit(c, t) {
  const sky = c.createRadialGradient(0, 0, 30, 0, 0, 465);
  sky.addColorStop(0, "#713bec");
  sky.addColorStop(.55, "#352175");
  sky.addColorStop(1, "#100e39");
  c.fillStyle = sky;
  c.fillRect(-650, -180, 1300, 360);
  for (let i = 0; i < 165; i++) {
    const a = i * 2.4 + t * .23;
    const r = 105 + 610 * ((t * .57 + seed(i)) % 1) ** 2;
    const dx = Math.cos(a), dy = .57 * Math.sin(a);
    c.strokeStyle = ["#b9a4ff", "#ff9dc8", "#7af6ff", "white"][i % 4];
    c.lineWidth = 1 + seed(i + 77) * 2;
    c.beginPath();
    c.moveTo(dx * r, dy * r);
    c.lineTo(dx * r * 1.12, dy * r * 1.12);
    c.stroke();
  }
  for (let i = 0; i < 4; i++) {
    const a = i * turn / 4 + t * 1.45;
    const x = Math.cos(a) * 236, y = Math.sin(a) * 148;
    c.fillStyle = ["#76edfe", "#eb8aff", "#ffaf92", "#af91ff"][i];
    c.beginPath();
    c.arc(x, y, 10 + 4 * i, 0, turn);
    c.fill();
  }
}

export const scenes = { Blink: blink, Kawaii: kawaii, Demon: demon, Angel: angel, Orbit: orbit };

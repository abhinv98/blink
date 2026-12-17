// Hand-drawn in local coordinates, centred on a 420 × 300 frame.
export const names = ["Blink", "Kawaii", "Demon", "Angel", "Orbit"];
export const ink = "#0d2a1c", gold = "#f6e016";
const pink = "#ff95b1", white = "#fffdf3", red = "#ff6749";

export function drawEye(c, name, { open, x, y, fx, time }) {
  const star = name === "Blink" && fx > .45;
  const pulse = fx * Math.sin(time * 8);
  const paper = star ? gold : ink, line = star ? ink : gold;
  c.lineJoin = c.lineCap = "round";
  function path(d, fill, stroke, width) {
    const shape = new Path2D(d);
    if (fill) { c.fillStyle = fill; c.fill(shape); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(shape); }
    return shape;
  }
  function oval(cx, cy, rx, ry, fill, stroke, width, angle = 0) {
    c.beginPath();
    c.ellipse(cx, cy, rx, ry, angle, 0, Math.PI * 2);
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
  }
  function sparkle(cx, cy, radius, color) {
    c.save();
    c.translate(cx, cy);
    c.scale(radius, radius);
    path("M0 -1 Q.1 -.1 1 0 Q.1 .1 0 1 Q-.1 .1 -1 0 Q-.1 -.1 0 -1", color);
    c.restore();
  }
  function mirror(draw) {
    draw();
    c.save(); c.scale(-1, 1); draw(); c.restore();
  }
  const blink = name === "Blink", cute = name === "Kawaii", devil = name === "Demon";
  const angel = name === "Angel", orbit = name === "Orbit";
  if (fx) {
    const scale = 1 + fx * (cute ? .068 * Math.sin(time * 11) : devil ? .08 : .035);
    c.translate(0, angel ? -8 * pulse : 0);
    c.rotate(orbit ? fx * Math.sin(time * 4) * .34 : cute ? pulse * .1 : 0);
    c.scale(scale, scale);
  }
  if (devil) {
    mirror(() => path("M-91 -32 Q-151 -38 -161 -129 Q-209 -55 -154 2Z", red));
  }
  if (angel) {
    mirror(() => {
      c.save();
      c.translate(-95, 0);
      c.rotate(.46 * pulse);
      c.translate(95, 0);
      path("M-94 -22 Q-148 -15 -199 -66 Q-200 -17 -157 1 L-186 -5 Q-171 31 -136 33 L-155 37 Q-126 65 -89 39Z", white);
      c.restore();
    });
    oval(0, -106 - pulse * 9, 73, 18, null, line, 13, -.12);
  }
  if (cute) {
    mirror(() => {
      oval(-133, 71, 36, 17, pink);
      path("M-147 76l5 -11 M-134 76l5 -11 M-121 76l5 -11", null, ink, 4);
      sparkle(-164, -76, 23 + 8 * pulse, white);
    });
  }
  if (orbit) {
    oval(0, 0, 181, 48, null, line, 12, -.38);
    sparkle(-141, -60, 26, white);
    sparkle(149, 60, 17, line);
    const theta = -.58 + (fx ? Math.min(1, time / 3.4) * Math.PI * 6 : 0);
    oval(168 * Math.cos(theta) + 18 * Math.sin(theta), -67 * Math.cos(theta) + 45 * Math.sin(theta), 19, 19, pink);
  }

  // Move the lids over the pupil. At rest Blink closes into its three-lash logo.
  const r = blink ? 163 : devil ? 172 : cute ? 108 : angel ? 103 : 94;
  const edge = devil ? -47 : 0;
  const low = blink ? 148 : devil ? 208 : cute ? 196 : 143;
  const high = low - open * (low + (blink ? 166 : devil ? -40 : cute ? 212 : 142));
  const almond = `M${-r} ${edge} Q0 ${high} ${r} ${edge} Q0 ${low} ${-r} ${edge}Z`;
  const round = `M${-r} 0 A${r} ${Math.max(.1, r * open)} 0 1 1 ${r} 0 A${r} ${Math.max(.1, r * open)} 0 1 1 ${-r} 0Z`;
  const contour = cute || orbit ? round : almond;
  const rim = devil ? red : angel ? white : line;
  const fill = cute || angel ? white : devil ? gold : paper;
  const ball = cute || angel || devil ? ink : line;
  const shape = path(contour, fill);
  c.save();
  c.clip(shape);
  c.translate(x * (blink ? 61 : 28), y * 19 + (devil ? 14 : 0));
  if (devil) {
    path("M0 -61 Q-61 0 0 68 Q61 0 0 -61", ink);
    c.scale(1 + fx * .8 + pulse * .25, 1 + .13 * pulse);
    path("M0 -34 Q-11 0 0 33 Q11 0 0 -34", fx ? "#ff5d25" : gold);
    if (fx) path("M0 -28 Q-5 0 0 29 Q5 0 0 -28", gold);
  } else {
    const radius = cute ? 84 : blink ? 74 : angel ? 52 : 65;
    oval(0, 0, radius, radius, ball);
    if (cute) {
      c.save();
      const beat = 1 + fx * (.24 + .22 * Math.sin(time * 11));
      c.scale(beat, beat);
      path("M0 -13 C-28 -55 -79 -5 0 41 C79 -5 28 -55 0 -13", fx ? "#ff447c" : pink);
      c.restore();
      oval(-41, -41, 16, 16, white);
      oval(42, 38, 9, 9, white);
    } else if (!star) {
      oval(18, -19, 15, 15, angel ? gold : paper);
    }
  }
  if (star) sparkle(0, 0, 44 + 9 * pulse, gold);
  c.restore();
  path(contour, null, rim, blink ? 23 : 14);
  if (blink) {
    const length = 49 - 86 * open;
    path(`M-81 ${high * .375} l-17 ${length} M0 ${high / 2} v${length} M81 ${high * .375} l17 ${length}`, null, line, 21);
  }
  if (cute) mirror(() => path(`M-77 ${-72 * open} l-23 -22 M-99 ${-39 * open} l-29 -10`, null, line, 13));
  if (devil) mirror(() => path("M-124 -90 Q-82 -74 -36 -43 L-31 -27 L-105 -55Z", red));
  if (angel) path("M-68 86 Q0 109 68 86", null, line, 10);
  if (orbit) {
    c.beginPath();
    c.ellipse(0, 0, 181, 48, -.38, 0, Math.PI);
    c.strokeStyle = line;
    c.lineWidth = 12;
    c.stroke();
  }
  if (star) {
    sparkle(-160, 104, 15 + 11 * pulse, ink);
    sparkle(122, -105, 17 + 9 * pulse, ink);
    sparkle(168, 78, 12 + 8 * pulse, ink);
  }
}

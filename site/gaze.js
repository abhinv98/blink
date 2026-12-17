// Sample the pointer once per frame. The pupil reacts quickly, while the
// front plate eases into a smaller tilt and the fan follows at depth.
(() => {
  const cover = document.querySelector(".release-cover");
  const svg = cover.querySelector(".echo");
  const eye = svg.querySelector(".cover-eye");
  const iris = eye.querySelector(".gaze");
  const layers = [...svg.querySelectorAll(".echoes > g")];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const pupil = { x: 0, y: 0 }, face = { x: 0, y: 0 }, fan = { x: 0, y: 0 };
  let pointer, reset, frame, last;

  function render(now) {
    frame = 0;
    const dt = Math.max(1, Math.min(34, now - last));
    last = now;
    let x = 0, y = 0;
    const matrix = pointer && svg.getScreenCTM();
    if (matrix) {
      const pos = pointer.matrixTransform(matrix.inverse());
      const dx = pos.x - 320, dy = pos.y - 283;
      const d = Math.hypot(167, dx, dy);
      x = dx / d;
      y = dy / d;
    }
    let moving = false;
    function follow(state, lag) {
      const amount = 1 - Math.exp(-dt / lag);
      if (reduced.matches || Math.hypot(x - state.x, y - state.y) < .0006) {
        state.x = x;
        state.y = y;
      } else {
        state.x += (x - state.x) * amount;
        state.y += (y - state.y) * amount;
        moving = true;
      }
    }
    follow(pupil, 79);
    follow(face, 195);
    follow(fan, 315);
    // Move in the eye's local coordinates, compensating for its resting tilt.
    iris.setAttribute("transform", `translate(${(pupil.x * .966 - pupil.y * .259) * 43} ${(pupil.x * .259 + pupil.y * .966) * 22})`);
    eye.setAttribute("transform", `translate(${face.x * 7} ${face.y * 6}) rotate(${face.x + 1.7 * face.y} 320 283)`);
    layers.forEach((layer, index) => {
      const depth = index / (layers.length - 1);
      const dx = depth * face.x * 7 - (1 - depth) * fan.x * 17;
      const dy = depth * face.y * 6 - (1 - depth) * fan.y * 10;
      layer.style.translate = `${dx}px ${dy}px`;
      layer.style.rotate = `${depth * (face.x + 1.7 * face.y) - (1 - depth) * (fan.x * 2 + fan.y * 3)}deg`;
    });
    if (moving) frame = requestAnimationFrame(render);
  }
  function aim(position) {
    pointer = position;
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(render);
    }
  }
  function point(event) {
    if (reduced.matches) return;
    clearTimeout(reset);
    aim(new DOMPoint(event.clientX, event.clientY));
  }
  function relax() {
    clearTimeout(reset);
    reset = setTimeout(() => aim(null), 160);
  }
  cover.addEventListener("pointermove", point);
  cover.addEventListener("pointerdown", point);
  cover.addEventListener("pointerleave", relax);
  cover.addEventListener("pointercancel", relax);
  cover.addEventListener("pointerup", e => { if (e.pointerType !== "mouse") relax(); });
  reduced.addEventListener("change", () => aim(null));
})();

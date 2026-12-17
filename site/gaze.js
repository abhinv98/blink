// Work in the unrotated SVG coordinate system. The idle ripple owns transform,
// while individual translate/rotate properties carry the pointer's wake.
(() => {
  const cover = document.querySelector(".release-cover");
  const svg = cover.querySelector(".echo");
  const eye = svg.querySelector(".cover-eye");
  const iris = eye.querySelector(".gaze");
  const layers = [...svg.querySelectorAll(".echoes > g")];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let reset;
  function look(x, y) {
    // Correct for the face's 15-degree tilt before moving the pupil.
    iris.style.translate = `${(x * .966 - y * .259) * 49}px ${(x * .259 + y * .966) * 25}px`;
    eye.style.translate = `${x * 17}px ${y * 13}px`;
    eye.style.rotate = `${x * 3 + y * 4}deg`;
    layers.forEach((layer, index) => {
      const depth = (index - 5) / 6;
      layer.style.translate = `${x * depth * 20}px ${y * depth * 13}px`;
      layer.style.rotate = `${depth * (x * 3 + y * 4)}deg`;
    });
  }
  function point(event) {
    if (reduced.matches) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const x = p.x - 320, y = p.y - 283;
    const distance = Math.max(196, Math.hypot(x, y));
    clearTimeout(reset);
    look(x / distance, y / distance);
  }
  function relax() {
    clearTimeout(reset);
    reset = setTimeout(() => look(0, 0), 380);
  }
  cover.addEventListener("pointermove", point);
  cover.addEventListener("pointerdown", point);
  cover.addEventListener("pointerleave", relax);
  cover.addEventListener("pointercancel", relax);
  cover.addEventListener("pointerup", e => { if (e.pointerType !== "mouse") relax(); });
  reduced.addEventListener("change", () => look(0, 0));
})();

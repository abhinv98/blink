// The footer wakes up when it comes into view. Rest between glances and blinks.
(() => {
  const button = document.querySelector(".foot-mark");
  if (!button) return;
  const lids = button.querySelector("#foot-lids");
  const lashes = button.querySelector(".foot-lashes");
  const iris = button.querySelector(".foot-iris");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let visible = false, frame, timer, last;
  let open = 0, x = 0, y = 0, target = 0, lookX = 0, lookY = 0;

  // The two lids meet on the original smile. Keep the iris clipped as they close.
  function paint() {
    const corner = 120 + 24 * open;
    const upper = 236 - 264 * open;
    const lower = 236 + 72 * open;
    lids.setAttribute("d", `M330 ${corner} Q500 ${upper} 670 ${corner} Q500 ${lower} 330 ${corner}Z`);
    const mid = (corner + upper) / 2;
    const side = corner + (upper - corner) * .375;
    const length = 48 - 81 * open;
    const dx = 19 - 6 * open;
    lashes.setAttribute("d", `M415 ${side} l${-dx} ${length} M500 ${mid} v${length} M585 ${side} l${dx} ${length}`);
    iris.setAttribute("transform", `translate(${500 + x} ${178 - 36 * open + y})`);
  }

  function tick(now) {
    const dt = Math.min(50, now - last);
    last = now;
    const approach = (a, b, speed) => Math.abs(a - b) < .001 ? b : b + (a - b) * Math.exp(-dt / speed);
    open = approach(open, target, target ? 58 : 24);
    x = approach(x, lookX, 68);
    y = approach(y, lookY, 68);
    paint();
    frame = open === target && x === lookX && y === lookY ? 0 : requestAnimationFrame(tick);
  }

  function pose(amount, dx = 0, dy = 0) {
    target = amount;
    lookX = dx;
    lookY = dy;
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function blink() {
    pose(0, lookX, lookY);
    timer = setTimeout(() => {
      pose(1, lookX, lookY);
      timer = setTimeout(blink, 4800);
    }, 115);
  }

  function wake() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = 0;
    x = y = 0;
    open = reduce.matches && button.getAttribute("aria-pressed") === "true" ? 1 : 0;
    paint();
    if (!visible || document.hidden || reduce.matches) return;
    timer = setTimeout(() => {
      pose(1, -59, 0);
      timer = setTimeout(() => {
        pose(1, 59, -6);
        timer = setTimeout(() => { lookX = lookY = 0; blink(); }, 520);
      }, 550);
    }, 220);
  }

  function follow(dx, dy) {
    if (!visible || document.hidden || reduce.matches) return;
    clearTimeout(timer);
    pose(1, dx, dy);
    timer = setTimeout(blink, 3900);
  }

  const footer = button.closest("footer");
  footer.addEventListener("pointermove", event => {
    if (!visible || event.pointerType === "touch" || reduce.matches) return;
    const box = button.getBoundingClientRect();
    const ratio = (pos, size) => Math.max(-1, Math.min(1, 2 * pos / size - 1));
    follow(78 * ratio(event.clientX - box.left, box.width), 22 * ratio(event.clientY - box.top, box.height));
  });
  footer.addEventListener("pointerleave", () => follow(0, 0));
  button.addEventListener("click", () => {
    button.setAttribute("aria-pressed", button.getAttribute("aria-pressed") !== "true");
    if (reduce.matches) return wake();
    follow(0, 0);
    clearTimeout(timer);
    blink();
  });
  button.disabled = false;
  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio >= .25;
    wake();
  }, { threshold: .25 }).observe(button);
  reduce.addEventListener("change", wake);
  document.addEventListener("visibilitychange", wake);
})();

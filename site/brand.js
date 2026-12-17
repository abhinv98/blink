// The logo takes a lap around its letters. Keep the link's hit area fixed.
(() => {
  const brand = document.querySelector(".brand");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  if (!brand || !brand.animate) return;

  const icon = brand.querySelector("img");
  const name = brand.querySelector("span");
  const letters = Array.from(name.textContent, char => {
    const letter = document.createElement("span");
    letter.textContent = char;
    return letter;
  });
  name.replaceChildren(...letters);
  const track = document.createElement("span");
  track.className = "flight";
  track.setAttribute("aria-hidden", "true");
  icon.replaceWith(track);
  const pupil = document.createElement("span");
  pupil.className = "pupil";
  const tail = Array.from({ length: 3 }, () => document.createElement("i"));
  track.append(...tail, icon, pupil);

  // Offset, horizontal and vertical position, angle and squash/stretch.
  const path = [
    [0, 0, 0, 0, 1, 1],
    [.10, -3, 2, -8, 1.1, .72],
    [.19, 6, -5, -26, .82, 1.08],
    [.29, 32, -20, -10, .72, .93],
    [.39, 70, -21, 8, .86, .83],
    [.48, 102, -14, 52, .64, .98],
    [.54, 108, 2, 95, .54, 1.02],
    [.61, 96, 19, 156, .62, .88],
    [.69, 57, 23, 185, .98, .75],
    [.77, 18, 17, 208, .8, .83],
    [.85, -3, 0, 340, .62, 1.17],
    [.91, 0, 2, 365, 1.12, .76],
    [1, 0, 0, 360, 1, 1]
  ].map(([offset, x, y, turn, w, h]) => ({
    offset, transform: `translate(${x}px,${y}px) rotate(${turn}deg) scale(${w},${h})`
  }));
  const duration = 1580;
  let flight;
  function play() {
    if (reduce.matches || flight?.playState === "running") return;
    flight = icon.animate(path, duration);
    // A yellow eye opens in flight, then gives way to the original lashes.
    pupil.animate(path.map(frame => ({
      ...frame, opacity: frame.offset > .1 && frame.offset < .85 ? 1 : 0
    })), duration);
    tail.forEach((echo, i) => echo.animate(path.map(frame => ({
      ...frame, opacity: frame.offset > .19 && frame.offset < .85 ? .9 - i * .23 : 0
    })), { duration, delay: (i + 1) * 42 }));
    letters.forEach((letter, i) => letter.animate([
      { transform: "none" },
      { transform: "translateY(5px) rotate(12deg) scaleY(.8)", offset: .19 },
      { transform: "translateY(-7px) rotate(-9deg) scaleY(1.15)", offset: .48 },
      { transform: "translateY(2px) scaleY(.92)", offset: .76 },
      { transform: "none" }
    ], { duration: 670, delay: 405 + i * 57, easing: "ease-in-out" }));
  }
  brand.addEventListener("pointerenter", play);
  brand.addEventListener("focus", play);
  reduce.addEventListener("change", () => {
    if (reduce.matches) brand.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
  });
  if (!location.hash || location.hash === "#top") play();
})();

// Keep the real labels and link targets intact for assistive technology.
(() => {
  const motion = matchMedia("(prefers-reduced-motion: no-preference)");
  const acts = { "#why": "why", "#try": "type", "#speed": "run", "#proof": "stamp",
    "/contact/": "type", "/progress/": "load", "github.com": "code" };
  for (const link of document.querySelectorAll(".top-links a")) {
    const act = acts[link.hash || (link.hostname === "github.com" ? link.hostname : link.pathname)];
    if (!act) continue;
    const word = document.createElement("span");
    word.textContent = link.textContent;
    word.setAttribute("aria-hidden", "true");
    link.setAttribute("aria-label", link.textContent);
    link.dataset.act = act;
    link.replaceChildren(word);
    if (!["type", "load", "code"].includes(act)) continue;
    const letters = Array.from(word.textContent, char => {
      const letter = document.createElement("i");
      letter.textContent = char;
      return letter;
    });
    word.replaceChildren(...letters);
    function play() {
      if (!motion.matches) return;
      letters.forEach((letter, i) => {
        const offset = act === "code" ? (i < 3 ? -4 : 4) : -6;
        if (act === "type") {
          letter.animate({ opacity: [0, 1] }, { delay: 55 + 72 * i, duration: 45, fill: "backwards" });
        } else {
          letter.animate({ transform: ["none", `translateY(${offset}px)`, "none"] },
            { duration: 390, delay: act === "code" ? 0 : i * 66, easing: "ease-in-out" });
        }
      });
      if (act === "type") {
        word.animate({ clipPath: ["inset(0 100% 0 0)", "inset(0 -4px 0 0)"] },
          { duration: 460, easing: "steps(6)" });
      }
    }
    link.addEventListener("pointerenter", play);
    link.addEventListener("focus", play);
  }
})();

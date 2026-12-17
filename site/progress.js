// All chapters are plain anchors. Scrolling moves the marker without polluting history.
document.documentElement.classList.remove("no-js");
const nav = document.querySelector(".versions");
const links = [...nav.querySelectorAll("a")];
const chapters = links.map(link => document.getElementById(link.hash.slice(1)));
nav.style.setProperty("--count", links.length);
let previous;
function highlight() {
  const readingLine = Math.max(90, Math.min(window.innerHeight * .35, 280));
  const index = Math.max(0, chapters.findLastIndex(chapter => chapter.getBoundingClientRect().top <= readingLine));
  if (previous === index) return;
  links.forEach((link, i) => {
    if (i === index) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
  nav.style.setProperty("--index", index);
  previous = index;
}
window.addEventListener("scroll", highlight, { passive: true });
window.addEventListener("resize", highlight);
window.addEventListener("pageshow", highlight);
highlight();

// These examples illustrate the Swift policy. They never invoke native actions.
const choices = document.querySelector(".examples");
const buttons = [...choices.querySelectorAll("button")];
const field = document.querySelector(".mock");
const result = document.querySelector(".stage-demo [role=status]");
const examples = [
  ["Blink for Mac", "Search", "Blink runs the search immediately."],
  ["See you at six.", "Ask first", "Blink waits for permission to send."],
  ["Place order", "Stop", "Blink leaves the payment to you."],
];
const enter = field.querySelector("button");
function simulate(i) {
  const [value, label, explanation] = examples[i];
  buttons.forEach((option, j) => option.setAttribute("aria-pressed", String(i === j)));
  field.querySelectorAll("g").forEach((icon, j) => icon.toggleAttribute("hidden", i !== j));
  field.querySelector("span").textContent = value;
  const decision = document.createElement("strong");
  decision.textContent = label;
  result.replaceChildren(decision, " " + explanation);
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    result.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], 320);
    enter.animate([{ transform: "translateY(4px) scale(.88)" }, { transform: "none" }], 240);
  }
}
buttons.forEach((button, i) => button.addEventListener("click", () => simulate(i)));
enter.addEventListener("click", () => simulate(buttons.findIndex(button => button.getAttribute("aria-pressed") === "true")));
choices.hidden = enter.hidden = false;

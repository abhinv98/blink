// The command table is the source of the preview, and stays usable without JS.
document.documentElement.classList.remove("no-js");
const next = document.querySelector("[data-next]");
if (next) {
  const commands = [...document.querySelectorAll("[data-native]")];
  const preview = next.closest(".sample");
  const text = preview.querySelector(".feature");
  const detail = preview.querySelector(".detail");
  text.setAttribute("aria-live", "polite");
  detail.setAttribute("aria-live", "polite");
  next.parentElement.hidden = false;
  let index = 0;
  next.addEventListener("click", () => {
    index = (index + 1) % commands.length;
    const current = commands[index];
    text.textContent = "“" + current.textContent + "”";
    const note = current.closest("tr").querySelector("td");
    detail.replaceChildren(...[...note.childNodes].map(node => node.cloneNode(true)));
    preview.querySelector(".counter").textContent = (index + 1) + " / " + commands.length;
  });
}

// Each chapter's cursor travels as its answer passes the reading line.
const chapters = [...document.querySelectorAll(".chapter")];
let frame = 0;
function update() {
  frame = 0;
  const line = innerHeight * 0.4;
  for (const chapter of chapters) {
    const answer = chapter.querySelector(".copy").getBoundingClientRect();
    const read = Math.min(1, Math.max(0, (line - answer.top) / Math.max(1, answer.height)));
    chapter.style.setProperty("--read", read.toFixed(4));
  }
}
const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
addEventListener("scroll", schedule, { passive: true });
addEventListener("resize", schedule);
addEventListener("pageshow", schedule);
update();

// Every command block gets a copy button.
for (const pre of document.querySelectorAll(".copy pre")) {
  const wrap = document.createElement("div");
  wrap.className = "code";
  pre.before(wrap);
  wrap.append(pre);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy-btn";
  button.textContent = "Copy";
  button.setAttribute("aria-label", "Copy " + (pre.textContent.trim().split("\n")[0].slice(0, 40)));
  wrap.append(button);
  let timer;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent.trim());
      button.textContent = "Copied";
      button.dataset.done = "";
    } catch {
      getSelection().selectAllChildren(pre);
      button.textContent = "Selected";
    }
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = "Copy"; delete button.dataset.done; }, 1600);
  });
}

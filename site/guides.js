// The command table is the source of the preview, and stays usable without JS.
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

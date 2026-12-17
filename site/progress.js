// Anchor links stay usable without JS. The URL can be shared for any build.
(() => {
  document.documentElement.classList.remove("no-js");
  const section = document.getElementById("progress");
  const builds = [...section.querySelectorAll(".build")];
  const current = section.querySelector("[data-current]");
  const links = [...section.querySelectorAll(".versions a")];

  function select(build) {
    for (const item of builds) item.hidden = item !== build;
    for (const link of links) {
      if (link.hash === "#" + build.id) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  }
  function sync() {
    const match = builds.find(item => "#" + item.id === location.hash);
    if (match || location.hash === "#progress" || !location.hash) select(match || current);
    if (match) window.scrollTo({ top: 0, behavior: "instant" });
  }

  for (const link of links) {
    link.addEventListener("click", event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      select(document.getElementById(link.hash.slice(1)));
      if (location.hash !== link.hash) history.pushState(null, "", link.hash);
    });
  }
  select(current);
  sync();
  window.addEventListener("hashchange", sync);
})();

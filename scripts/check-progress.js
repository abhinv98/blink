// Validate the static tracker without a browser, network or build step.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const home = readFileSync("site/index.html", "utf8");
const html = readFileSync("site/progress/index.html", "utf8");
assert.doesNotMatch(home, /id="progress"|src="[^"]*progress\.js"/);
assert.match(home, /href="\/progress\/">Progress/);
assert.match(home, /href="\/progress\/#next"/);
assert.match(html, /<main class="progress" id="progress"/);
assert.match(html, /href="\/progress\/" aria-current="page"/);
assert.match(html, /src="\/progress\.js"/);
for (const [hash, expected] of [["#progress", ""], ["#v0-1-0", "#v0-1-0"], ["#next", "#next"], ["#why", null]]) {
  let target = null;
  const location = { hash, search: "?ref=test", replace(url) { target = url; } };
  runInNewContext(home.match(/<script>([\s\S]*?)<\/script>/)[1], { location });
  assert.equal(target, expected === null ? null : "/progress/?ref=test" + expected);
}
const current = "v" + version.replaceAll(".", "-");
const nav = html.match(/<nav class="versions"[^>]*>([\s\S]*?)<\/nav>/)[1];
const articles = [...html.matchAll(/<article id="([^"]+)" class="build"([^>]*)>/g)];
const builds = articles.map(([, id]) => ({ id }));
assert.deepEqual(articles.filter(m => m[2].includes("data-current")).map(m => m[1]), [current]);
const links = [...nav.matchAll(/href="#([^"]+)"([^>]*)>/g)].map(([, id, attrs]) => ({
  hash: "#" + id, active: attrs.includes("aria-current"),
  addEventListener(name, handler) { assert.equal(name, "click"); this.click = handler; },
  setAttribute(name, value) { this.active = name === "aria-current" && value === "true"; },
  removeAttribute(name) { if (name === "aria-current") this.active = false; },
}));
assert.deepEqual(links.map(l => l.hash), builds.map(b => "#" + b.id));
assert.equal(new Set(links.map(l => l.hash)).size, builds.length);
assert.match(nav, new RegExp("v" + version.replaceAll(".", "\\.") + " <span>Now</span>"));
const location = { hash: "#progress" };
const section = {
  querySelectorAll: selector => selector === ".build" ? builds : links,
  querySelector: () => builds.find(b => b.id === current),
};
const events = {};
runInNewContext(readFileSync("site/progress.js", "utf8"), {
  location, history: { pushState(_, __, hash) { location.hash = hash; } },
  document: { documentElement: { classList: { remove() {} } }, getElementById: id => id === "progress" ? section : builds.find(b => b.id === id) },
  window: { scrollTo() {}, addEventListener(name, handler) { events[name] = handler; } },
});
function check(id) {
  assert.deepEqual(builds.filter(b => !b.hidden).map(b => b.id), [id]);
  assert.deepEqual(links.filter(l => l.active).map(l => l.hash), ["#" + id]);
}
check(current);
for (const link of links) {
  link.click({ button: 0, preventDefault() {} });
  assert.equal(location.hash, link.hash);
  check(link.hash.slice(1));
}
for (const hash of ["#progress", ...links.map(l => l.hash)]) {
  location.hash = hash;
  events.hashchange();
  check(hash === "#progress" ? current : hash.slice(1));
}
console.log("Tracker navigation and links passed for v" + version);

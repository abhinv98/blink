// Validate the static tracker without a browser, network or build step.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const home = readFileSync("site/index.html", "utf8");
const html = readFileSync("site/progress/index.html", "utf8");
assert.doesNotMatch(home, /id="progress"|src="[^"]*progress\.js(\?[^"]*)?"/);
assert.match(home, /href="\/progress\/">Progress/);
assert.match(home, /href="\/progress\/#next"/);
assert.match(html, /<main class="progress" id="progress"/);
assert.match(html, /href="\/progress\/" aria-current="page"/);
assert.match(html, /src="\/progress\.js(\?[^"]*)?"/);
for (const [hash, expected] of [["#progress", ""], ["#v0-1-0", "#v0-1-0"], ["#next", "#next"], ["#why", null]]) {
  let target = null;
  const location = { hash, search: "?ref=test", replace(url) { target = url; } };
  runInNewContext(home.match(/<script id="legacy-progress-links">([\s\S]*?)<\/script>/)[1], { location });
  assert.equal(target, expected === null ? null : "/progress/?ref=test" + expected);
}
const current = "v" + version.replaceAll(".", "-");
const nav = html.match(/<nav class="versions"[^>]*>([\s\S]*?)<\/nav>/)[1];
const articles = [...html.matchAll(/<article id="([^"]+)" class="build"([^>]*)>/g)];
const ids = articles.map(match => match[1]);
const links = [...nav.matchAll(/<a href="#([^"]+)"([^>]*)>(.*?)<\/a>/g)];
assert.deepEqual(links.map(link => link[1]), ids);
assert.equal(new Set(ids).size, ids.length);
assert.equal(ids[0], current);
assert.equal(ids.at(-1), "next");
assert.deepEqual(articles.filter(m => m[2].includes("data-current")).map(m => m[1]), [current]);
assert.deepEqual(links.filter(m => m[2].includes("aria-current")).map(m => m[1]), [current]);
assert.equal(links[0][3], "v" + version + " <span>Latest</span>");
assert.ok(html.includes('href="#' + current + '" class="read-on"'));
for (const id of ids) assert.ok(html.includes('href="#' + id + '" aria-label="Link to '));

// Test scroll tracking and the example controls without a browser.
let scroll = 0;
const events = {};
const items = ids.map(id => ({
  hash: "#" + id, active: false,
  setAttribute(name, value) { this.active = name === "aria-current" && value === "location"; },
  removeAttribute() { this.active = false; },
}));
const style = { setProperty(key, value) { this[key] = value; } };
const controls = Array.from({ length: 3 }, () => ({
  addEventListener(_, handler) { this.click = handler; },
  setAttribute(_, value) { this.pressed = value; },
  getAttribute() { return this.pressed; },
  toggleAttribute(_, value) { this.hidden = value; },
}));
const enter = { addEventListener(_, handler) { this.click = handler; } };
const outcome = { replaceChildren(label) { this.text = label.textContent; } };
const elements = {
  ".versions": { querySelectorAll: () => items, style },
  ".examples": { querySelectorAll: () => controls },
  ".mock": { querySelector: selector => selector === "button" ? enter : {}, querySelectorAll: () => controls },
  ".stage-demo [role=status]": outcome,
};
runInNewContext(readFileSync("site/progress.js", "utf8"), {
  document: {
    documentElement: { classList: { remove() {} } },
    querySelector: selector => elements[selector],
    getElementById: id => ({ getBoundingClientRect: () => ({ top: 640 + ids.indexOf(id) * 900 - scroll }) }),
    createElement: () => ({}),
  },
  window: {
    innerHeight: 800, matchMedia: () => ({ matches: true }),
    addEventListener(name, handler) { events[name] = handler; },
  },
});
assert.equal(style["--index"], 0);
for (const i of [...ids.keys(), 0]) {
  scroll = 640 + 900 * i;
  events.scroll();
  assert.equal(style["--index"], i);
  assert.deepEqual(items.filter(item => item.active), [items[i]]);
}
for (const [i, label] of ["Search", "Ask first", "Stop"].entries()) {
  controls[i].click();
  assert.equal(outcome.text, label);
  assert.equal(controls.filter(control => control.pressed === "true").length, 1);
  enter.click();
  assert.equal(outcome.text, label);
}
console.log("Release timeline and Enter examples passed for v" + version);

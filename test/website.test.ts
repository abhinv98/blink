import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const site = (file: string) => readFileSync(new URL("../site/" + file, import.meta.url), "utf8");
const origin = "https://use2blink.dev";
const pages = ["/", "/progress/", "/contact/"];

test("Blink publishes only the primary site URLs for discovery", () => {
  const locations = [...site("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.deepEqual(locations.sort(), pages.map(path => origin + path).sort());
  assert.ok(site("robots.txt").includes("Sitemap: " + origin + "/sitemap.xml"));
});

for (const path of pages) {
  test(path + " uses the same canonical, social and structured URLs even on aliases", () => {
    const html = site(path.slice(1) + "index.html");
    const url = origin + path;
    const canonical = [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)];
    assert.deepEqual(canonical.map(link => link[1]), [url]);
    assert.ok(html.includes('property="og:url" content="' + url + '"'));
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(json);
    const graph = JSON.parse(json[1])["@graph"];
    const page = graph.find((node: Record<string, string>) => node["@type"] === "WebPage");
    assert.equal(page.url, url);
    assert.equal(page.name, html.match(/<title>([^<]+)<\/title>/)?.[1]);
    assert.equal(page.description, html.match(/<meta name="description" content="([^"]+)"/)?.[1]);
  });
}

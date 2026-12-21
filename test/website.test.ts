import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const site = (file: string) => readFileSync(new URL("../site/" + file, import.meta.url), "utf8");
const origin = "https://use2blink.dev";
const guides = ["/low-cost-computer-use/", "/macos-voice-commands/", "/skydive-alternative/", "/mcp-server/", "/benchmarks/"];
const pages = ["/", "/progress/", "/contact/", ...guides];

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

test("every guide is linked in HTML, has a unique title and resolves internal links", () => {
  const pagesByPath = new Map(pages.map(path => [path, site(path.slice(1) + "index.html")]));
  const titles = new Set<string>();
  for (const [path, html] of pagesByPath) {
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    assert.ok(title && !titles.has(title), path);
    titles.add(title);
    if (guides.includes(path)) {
      assert.ok(pagesByPath.get("/")!.includes('href="' + path + '"'));
      const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]);
      const crumbs = data["@graph"].find((x: Record<string, string>) => x["@type"] === "BreadcrumbList");
      assert.equal(crumbs.itemListElement.at(-1).item, origin + path);
    }
    for (const match of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
      const link = new URL(match[1], origin + path);
      if (link.origin !== origin) continue;
      if (/\.[a-z]+$/.test(link.pathname)) {
        assert.ok(site(link.pathname.slice(1)), path + " links to missing file " + link.href);
        continue;
      }
      const target = pagesByPath.get(link.pathname);
      assert.ok(target, path + " links to missing page " + link.href);
      if (link.hash) assert.ok(target.includes('id="' + link.hash.slice(1) + '"'), link.href);
    }
  }
});

test("guide distinguishes native routes and partial checks in the published December replay", () => {
  const html = site("benchmarks/index.html");
  const records = JSON.parse(site("../bench/parity-results.json")).filter((r: { blink?: string }) => r.blink);
  const rows = [...html.matchAll(/<tr><th scope="row">([^<]+)<\/th><td>(Native|Claude)<\/td><td>(\d+) ms<\/td><td>(URL|App|None)<\/td><\/tr>/g)];
  assert.equal(rows.length, 12);
  assert.equal(rows.length, records.length);
  assert.equal(rows.filter(row => row[2] === "Native").length, 9);
  assert.equal(rows.filter(row => row[4] !== "None").length, 7);
  for (const [i,row] of rows.entries()) {
    const rec = records[i];
    assert.deepEqual(row.slice(1), [rec.blink, rec.path === "fast" ? "Native" : "Claude",
      String(rec.doneMs), rec.verdict === "pass" ? (rec.id === "t3-back" ? "App" : "URL") : "None"]);
  }
});

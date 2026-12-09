import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";
test("built React entry and hashed assets load; source paths stay private", async (t) => {
  const server = createApp();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(origin);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /media-src 'self' https: data:;/);
  assert.match(res.headers.get("content-security-policy"), /script-src 'self';/);
  const html = await res.text();
  assert.ok(html.includes('id="root"'));
  const assets = [
    ...html.matchAll(new RegExp('(?:src|href)="(/assets/[^"]+)"', "g")),
  ].map((m) => m[1]);
  assert.ok(assets.length >= 2);
  for (const path of assets) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.match(
      response.headers.get("content-type"),
      path.endsWith(".js") ? /javascript/ : /css/,
    );
  }
  for (const path of [
    "/src/main.jsx",
    "/app.js",
    "/package.json",
    "/assets/missing.js",
    "/assets/%2e%2e%2fserver.mjs",
  ])
    assert.equal((await fetch(origin + path)).status, 404, path);
  const head = await fetch(origin, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

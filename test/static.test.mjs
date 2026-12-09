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
  assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'));
  assert.ok(html.includes('name="apple-mobile-web-app-title" content="词根单词"'));
  assert.ok(html.includes('rel="apple-touch-icon" href="/apple-touch-icon.png"'));
  const manifestResponse = await fetch(origin + '/manifest.webmanifest');
  assert.equal(manifestResponse.status, 200);
  assert.match(manifestResponse.headers.get('content-type'), /application\/manifest[+]json/);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.name, '词根单词');
  assert.equal(manifest.short_name, '词根单词');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  const icons = [...manifest.icons, { src: '/apple-touch-icon.png', sizes: '180x180' }];
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  for (const icon of icons) {
    const response = await fetch(origin + icon.src);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/png/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
  }
  const assets = [
    ...html.matchAll(new RegExp('(?:src|href)="(/assets/[^"]+)"', "g")),
  ].map((m) => m[1]);
  assert.ok(assets.length >= 2);
  for (const path of assets) {
    const response = await fetch(origin + path, { headers: { "accept-encoding": "gzip, br" } });
    assert.equal(response.status, 200);
    assert.match(
      response.headers.get("content-type"),
      path.endsWith(".js") ? /javascript/ : /css/,
    );
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("content-encoding"), "br");
    const raw = await fetch(origin + path, { headers: { "accept-encoding": "identity" } });
    assert.equal(raw.headers.get("content-encoding"), null);
    assert.equal(await raw.text(), await response.text());
    const gzipped = await fetch(origin + path, { headers: { "accept-encoding": "gzip, br;q=0" } });
    assert.equal(gzipped.headers.get("content-encoding"), "gzip");
  }
  assert.equal(res.headers.get("cache-control"), "no-store");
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

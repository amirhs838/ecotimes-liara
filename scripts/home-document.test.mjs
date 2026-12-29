import assert from "node:assert/strict";
import test from "node:test";
import { createHomeDocument } from "./home-document.mjs";
import { homeImageSources } from "./home-images.mjs";

const template = "<!-- home-image-preload --><!-- home-data -->";
const hero = "/api/media/01234567-0123-0123-0123-0123456789ab.jpg";
const poster = "/api/media/12345678-1234-1234-1234-123456789abc.webp";

test("concurrent requests share the document while visible images prepare in the background", async (t) => {
  const requests = [];
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(url.pathname + url.search);
    if (url.pathname === "/api/public/home") {
      return Response.json({
        ok: true, data: { latest: [], sections: { hero: [{ imageUrl: hero }], videos: [{ imageUrl: poster }] } },
      });
    }
    await pending;
    return new Response(null, { headers: { "Content-Type": "image/webp" } });
  });
  const read = createHomeDocument("http://localhost:3001", template);
  const [first, second] = await Promise.all([read(), read()]);
  assert.equal(first, second);
  assert.ok(first.includes(`imagesrcset="${homeImageSources(hero)}"`));
  assert.equal(first.match(/rel="preload"/g)?.length, 1);
  assert.deepEqual(requests, ["/api/public/home", hero + "?w=800", poster + "?w=800"]);
  release();
});

test("only local media keys can trigger a background fetch or enter the image preload", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    ok: true, data: { latest: [], sections: {
      hero: [{ imageUrl: "https://example.org" + hero }],
      videos: [{ imageUrl: " " }],
    } },
  }));
  const html = await createHomeDocument("http://localhost:3001", template)();
  assert.doesNotMatch(html, /rel="preload"/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("an unavailable API retains the frontend fallback", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, {status: 503}));
  assert.equal(await createHomeDocument("http://localhost:3001", template)(), template);
});

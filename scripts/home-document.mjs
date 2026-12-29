import { HERO_IMAGE_SIZES, homeImageSources } from "./home-images.mjs";

export function createHomeDocument(backend, template) {
  let page;
  let refreshedAt = 0;
  let pending;
  const prepared = new Map();
  const preparing = new Set();

  // Prepare the two visible mobile images as soon as their stories change.
  // The browser shares the backend's conversion, and HTML never waits for S3.
  async function prepareImage(slot, path) {
    if (preparing.has(slot) || prepared.get(slot) === path) return;
    preparing.add(slot);
    try {
      const image = await fetch(new URL(`${path}?w=800`, backend), {
        headers: { Accept: "image/webp", Priority: slot === "hero" ? "u=0" : "u=4" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (image.ok && image.headers.get("content-type") === "image/webp"
          && image.headers.get("x-image-cache") !== "FALLBACK") prepared.set(slot, path);
      await image.body?.cancel();
    } catch {
      // A failed warm-up must never affect the document or its normal image request.
    } finally {
      preparing.delete(slot);
    }
  }

  async function refresh() {
    try {
      const response = await fetch(new URL("/api/public/home", backend), { signal: AbortSignal.timeout(1800) });
      if (!response.ok) return;
      const payload = await response.json();
      if (!payload.ok || !payload.data?.sections || !Array.isArray(payload.data.latest)) return;
      const hero = payload.data.sections.hero?.[0]?.imageUrl;
      const srcSet = homeImageSources(hero);
      if (srcSet) void prepareImage("hero", hero);
      const poster = payload.data.sections.videos?.[0]?.imageUrl;
      if (homeImageSources(poster)) void prepareImage("poster", poster);
      const preload = srcSet
        ? `<link rel="preload" as="image" type="image/webp" fetchpriority="high" imagesrcset="${srcSet}" imagesizes="${HERO_IMAGE_SIZES}">`
        : "";
      const json = JSON.stringify(payload.data).replace(/</g, "\\u003c");
      const script = `<script id="home-data" type="application/json">${json}</script>`;
      page = template.replace("<!-- home-image-preload -->", () => preload).replace("<!-- home-data -->", () => script);
      refreshedAt = Date.now();
    } catch {
      // The client can still use its usual API and local-cache fallback.
    }
  }

  return async function readHomeDocument() {
    const age = Date.now() - refreshedAt;
    if (age >= 15_000 && !pending) pending = refresh().finally(() => { pending = undefined; });
    if (page && age < 60_000) return page;
    await pending;
    return Date.now() - refreshedAt < 60_000 ? page : template;
  };
}

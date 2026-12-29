import { HERO_IMAGE_SIZES, homeImageSources } from "./home-images.mjs";

export function createHomeDocument(backend, template) {
  let page;
  let refreshedAt = 0;
  let pending;

  async function refresh() {
    try {
      const response = await fetch(new URL("/api/public/home", backend), { signal: AbortSignal.timeout(1800) });
      if (!response.ok) return;
      const payload = await response.json();
      if (!payload.ok || !payload.data?.sections || !Array.isArray(payload.data.latest)) return;
      const srcSet = homeImageSources(payload.data.sections.hero?.[0]?.imageUrl);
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

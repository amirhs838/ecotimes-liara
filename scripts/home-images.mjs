const MEDIA_IMAGE = /^\/api\/media\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpg|png|webp)$/i;

export const HERO_IMAGE_SIZES = "(min-width: 1280px) 808px, (min-width: 1024px) 63vw, 92vw";

export function homeImageSources(url) {
  if (typeof url !== "string" || !MEDIA_IMAGE.test(url)) return undefined;
  return [240, 320, 420, 560, 640, 800, 1200, 1600].map((width) => `${url}?w=${width} ${width}w`).join(", ");
}

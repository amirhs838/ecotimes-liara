import type { ComponentProps } from "react";
import { HERO_IMAGE_SIZES, homeImageSources } from "../../scripts/home-images.mjs";
import { absoluteAsset, type HomePost } from "./lib/api";

type Props = Omit<ComponentProps<"img">, "srcSet"> & { priority?: boolean; post?: HomePost | null };

export default function HomeImage({ priority = false, post, src: fallback, ...props }: Props) {
  const src = absoluteAsset(post?.imageUrl) ?? fallback?.trim();
  if (!src) return <span className={props.className} aria-hidden="true" />;
  const srcSet = homeImageSources(src);
  const loading = priority ? "eager" : props.loading ?? "lazy";
  // Let native lazy images use their actual slot. Older browsers use the layout hint.
  const hint = props.sizes ?? "(min-width: 1280px) 390px, (min-width: 1024px) calc(33.33vw - 37px), 39vw";
  const sizes = priority ? HERO_IMAGE_SIZES : loading === "lazy" ? `auto, ${hint}` : hint;
  const measured = post?.imageWidth && post.imageHeight;
  const image = (
    <img {...props} src={src} width={measured ? post.imageWidth : props.width ?? 16}
      height={measured ? post.imageHeight : props.height ?? 9}
      sizes={srcSet ? sizes : undefined} loading={loading}
      decoding={priority ? "auto" : "async"} fetchPriority={priority ? "high" : props.fetchPriority} />
  );
  return srcSet ? (
    <picture className="contents">
      <source type="image/webp" sizes={sizes} srcSet={srcSet} />
      {image}
    </picture>
  ) : image;
}

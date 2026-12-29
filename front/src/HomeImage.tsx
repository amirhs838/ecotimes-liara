import type { ComponentProps } from "react";
import { HERO_IMAGE_SIZES, homeImageSources } from "../../scripts/home-images.mjs";

type Props = Omit<ComponentProps<"img">, "srcSet"> & { priority?: boolean };

export default function HomeImage({ priority = false, ...props }: Props) {
  const srcSet = homeImageSources(props.src);
  const sizes = props.sizes ?? (priority ? HERO_IMAGE_SIZES : "(min-width: 1024px) 32vw, 92vw");
  const image = (
    <img {...props} sizes={srcSet ? sizes : undefined} loading={priority ? "eager" : props.loading ?? "lazy"}
      decoding={priority ? "auto" : "async"} fetchPriority={priority ? "high" : props.fetchPriority} />
  );
  return srcSet ? (
    <picture className="contents">
      <source type="image/webp" sizes={sizes} srcSet={srcSet} />
      {image}
    </picture>
  ) : image;
}

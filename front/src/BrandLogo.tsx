import original from "./imports/DivScrollSpyContainer/logo.png";
import small from "./imports/DivScrollSpyContainer/logo.home.webp";

// The square artwork is shared by the home loading screen and both mastheads.
// The original PNG remains usable even if a deployment misses its WebP asset.
export default function BrandLogo({ className, alt = "ECO TIMES" }: { className: string; alt?: string }) {
  return (
    <img
      alt={alt}
      className={className}
      width={1091}
      height={1091}
      src={original}
      srcSet={small}
      onError={(event) => event.currentTarget.removeAttribute("srcset")}
    />
  );
}

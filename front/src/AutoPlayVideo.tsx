import React from "react";
import { absoluteAsset, type HomePost } from "./lib/api";
import HomeImage from "./HomeImage";

// Silent looping autoplay for UPLOADED video posts on the homepage video box.
// Only uploaded files (videoType UPLOAD) autoplay; Aparat/YouTube links keep
// their poster card. pointer-events-none so clicks fall through to the card link.
//
// Loop the first 15 seconds without changing the full video on the article.
const LOOP_SECONDS = 15;

export default function AutoPlayVideo({
  post,
  className = "absolute inset-0",
  fallbackPoster,
  sizes,
}: {
  post: HomePost;
  className?: string;
  fallbackPoster?: string;
  sizes?: string;
}) {
  const src = absoluteAsset(post.videoUrl);
  const [active, setActive] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  const ref = React.useRef<HTMLSpanElement>(null);
  const player = React.useRef<HTMLVideoElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || !post.isUploadedVideo || !src || !window.IntersectionObserver) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mobilePortrait = window.matchMedia("(max-width: 1023px) and (orientation: portrait)");
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    let visible = false;
    function update() {
      const shouldPlay = visible && document.readyState === "complete" && !document.hidden
        && !motion.matches && !connection?.saveData;
      setActive(shouldPlay);
      if (!shouldPlay) setPlaying(false);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio >= (mobilePortrait.matches ? 0.9 : 0.75);
      update();
    }, { threshold: [0, 0.75, 0.9] });
    observer.observe(el);
    window.addEventListener("load", update);
    document.addEventListener("visibilitychange", update);
    motion.addEventListener("change", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("load", update);
      document.removeEventListener("visibilitychange", update);
      motion.removeEventListener("change", update);
    };
  }, [post.isUploadedVideo, src]);

  React.useEffect(() => {
    const video = player.current;
    if (!active || !video) return;
    video.muted = true;
    video.defaultMuted = true;
    void video.play().catch(() => {
      // Some browser settings block autoplay; the article remains clickable.
    });
  }, [active, src]);

  if (!post.isUploadedVideo || !src) return null;
  return (
    <span ref={ref} className={`pointer-events-none block overflow-hidden ${className}`} aria-hidden>
      {(post.imageUrl || fallbackPoster) && <HomeImage alt="" className="absolute inset-0 size-full object-cover" post={post} src={fallbackPoster} sizes={sizes}
        loading={fallbackPoster ? "eager" : undefined} fetchPriority="low" />}
      {active && <video
        ref={player}
        className={`absolute inset-0 size-full object-cover ${playing ? "opacity-100" : "opacity-0"}`}
        src={src}
        muted
        loop
        playsInline
        preload="none"
        onPlaying={() => setPlaying(true)}
        onError={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          if (e.currentTarget.currentTime >= LOOP_SECONDS) e.currentTarget.currentTime = 0;
        }}
        tabIndex={-1}
      />}
    </span>
  );
}

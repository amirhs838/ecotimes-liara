// Data layer for the public homepage.
// Sections with manual layout come from SectionPlacement (ordered by position);
// automatic sections (latest / most-viewed) are plain queries.
// Only PUBLISHED posts whose publishedAt is in the past are ever returned.

import { db } from "./db";
import { faDate, faDateLong, faTime, faViews, faDuration, faRelativeTime } from "./post-format";

export interface HomePost {
  id: string;
  title: string;
  lead: string;
  kicker: string | null;
  category: string;
  categoryKey: string;
  date: string;
  dateLong: string; // e.g. "۱۱ مرداد ۱۴۰۵"
  time: string;
  publishedAgo: string; // relative time, e.g. "۲ ساعت پیش"
  /** true when published less than 3 hours ago — time shown in red. */
  isRecent: boolean;
  href: string | null; // null when the post has no dedicated page
  imageUrl?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageAlt: string;
  views: string;
  videoUrl: string | null;
  isUploadedVideo: boolean;
  videoDuration: string | null;
  /** Homepage-card video (golden rule 9) — plays in place of the image. */
  homepageVideo: { type: "UPLOAD" | "APARAT" | "YOUTUBE"; url: string } | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toHomePost(p: any): HomePost {
  const publishedAt = new Date(p.publishedAt);
  return {
    id: p.id,
    title: p.title,
    lead: p.lead,
    kicker: p.kicker,
    category: p.category?.name ?? "",
    categoryKey: p.category?.slug ?? "ai",
    date: faDate(publishedAt),
    dateLong: faDateLong(publishedAt),
    time: faTime(publishedAt),
    publishedAgo: faRelativeTime(publishedAt),
    isRecent: Date.now() - publishedAt.getTime() < 3 * 60 * 60 * 1000,
    href: p.hasOwnPage ? `/news/${p.slug}` : null,
    imageUrl: p.homeImage?.url?.trim() || undefined,
    imageWidth: p.homeImage?.width || undefined,
    imageHeight: p.homeImage?.height || undefined,
    imageAlt: p.homeImageAlt || p.title,
    views: faViews(p.views),
    videoUrl: p.videoUrl ?? null,
    isUploadedVideo: p.videoType === "UPLOAD" && Boolean(p.videoUrl),
    videoDuration: faDuration(p.videoDuration),
    homepageVideo:
      p.homepageVideoType && p.homepageVideoType !== "NONE" && p.homepageVideoUrl
        ? { type: p.homepageVideoType, url: p.homepageVideoUrl }
        : null,
  };
}

const postSelect = {
  id: true,
  title: true,
  lead: true,
  kicker: true,
  publishedAt: true,
  slug: true,
  hasOwnPage: true,
  homeImageAlt: true,
  views: true,
  videoUrl: true,
  videoType: true,
  videoDuration: true,
  homepageVideoType: true,
  homepageVideoUrl: true,
  category: { select: { name: true, slug: true } },
  homeImage: { select: { url: true, width: true, height: true } },
} as const;

const publishedWhere = () => ({
  status: "PUBLISHED" as const,
  publishedAt: { lte: new Date() },
});

/**
 * Video slots ("videos" on the homepage, "category-video" on category pages)
 * prefer MANUAL placements: whatever the editors put in these sections shows
 * first. Only when a section has no placements does it fall back to the
 * newest PUBLISHED posts that carry a video, so the box is never empty.
 */
const AUTO_VIDEO_SECTIONS = new Set(["videos", "category-video"]);

/** Latest posts that have a video attached, newest first. */
export async function getLatestVideoPosts(limit = 5): Promise<HomePost[]> {
  const posts = await db.post.findMany({
    where: { ...publishedWhere(), videoUrl: { not: null } },
    orderBy: { publishedAt: "desc" },
    take: limit,
    select: postSelect,
  });
  return posts.map(toHomePost);
}

/** Posts placed in a homepage section, ordered by their position. */
export async function getHomeSectionPosts(key: string): Promise<HomePost[]> {
  if (AUTO_VIDEO_SECTIONS.has(key)) {
    const section = await db.homeSection.findUnique({
      where: { key },
      select: { id: true, capacity: true },
    });
    if (section) {
      const manual = await db.sectionPlacement.findMany({
        where: { sectionId: section.id, post: publishedWhere() },
        orderBy: { position: "asc" },
        select: { post: { select: postSelect } },
      });
      if (manual.length > 0) return manual.map((pl) => toHomePost(pl.post));
    }
    // fallback: automatic, newest posts carrying a video
    return getLatestVideoPosts(section?.capacity ?? 5);
  }
  const placements = await db.sectionPlacement.findMany({
    where: {
      section: { key },
      post: publishedWhere(),
    },
    orderBy: { position: "asc" },
    select: { post: { select: postSelect } },
  });
  return placements.map((pl) => toHomePost(pl.post));
}

/** "آخرین مقالات" — automatic, newest first. */
export async function getLatestPosts(limit = 4): Promise<HomePost[]> {
  const posts = await db.post.findMany({
    where: publishedWhere(),
    orderBy: { publishedAt: "desc" },
    take: limit,
    select: postSelect,
  });
  return posts.map(toHomePost);
}

/** "پربازدیدترین" — automatic, by view counter. */
export async function getMostViewedPosts(limit = 5): Promise<HomePost[]> {
  const posts = await db.post.findMany({
    where: publishedWhere(),
    orderBy: [{ views: "desc" }, { publishedAt: "desc" }],
    take: limit,
    select: postSelect,
  });
  return posts.map(toHomePost);
}

export interface NavItem {
  label: string;
  href: string;
  hot?: boolean;
}

/** Navigation items: home + all categories (admin-managed order). */
export async function getNavCategories(): Promise<NavItem[]> {
  const cats = await db.category.findMany({
    orderBy: [{ order: "asc" }, { name: "asc" }],
  });
  return [
    { label: "صفحه اصلی", href: "/", hot: true },
    ...cats.map((c) => ({ label: c.name, href: `/category/${c.slug}` })),
  ];
}

/** Live stream settings (singleton). Null when never configured. */
export async function getLiveStream() {
  return db.liveStream.findFirst();
}

/** Section display metadata (name + capacity) keyed by section key. */
export async function getHomeSectionMeta(): Promise<
  Record<string, { name: string; capacity: number }>
> {
  const sections = await db.homeSection.findMany({
    orderBy: [{ order: "asc" }, { id: "asc" }],
  });
  return Object.fromEntries(
    sections.map((s) => [s.key, { name: s.name, capacity: s.capacity }])
  );
}

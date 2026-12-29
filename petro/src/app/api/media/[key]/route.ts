import { NextRequest } from "next/server";
import fs from "fs/promises";
import { createReadStream } from "fs";
import { Readable } from "stream";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { db } from "@/lib/db";
import { createImageJobs } from "@/lib/image-jobs";
import { MEDIA_KEY_REGEX } from "@/lib/file-validation";
import {
  localFilePath,
  getS3Client,
  s3Config,
  s3PublicBase,
} from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Browser Accept check: serve WebP when supported (images only)
const WEBP_ACCEPT = /image\/webp/;
const IMAGE_WIDTHS = new Set([240, 320, 420, 560, 640, 800, 1200, 1600]);
const IMAGE_INPUT_LIMIT = 8 * 1024 * 1024;
const IMAGE_CACHE_LIMIT = 16 * 1024 * 1024;
const IMAGE_CACHE_TTL = 60 * 60 * 1000;
// Recheck that the media record still exists on a regular basis.
const MEDIA_RECHECK_MS = 30_000;
const scheduleImage = createImageJobs(2, 24, 8000);
const imageCache = new Map<string, { bytes: Buffer; expires: number; checkedAt: number }>();
let cachedBytes = 0;

// Public media serving.
// - s3:    redirect to the CDN URL when the bucket is public, otherwise proxy
//          the object through S3 credentials (range requests supported).
// - blob:  redirect to Vercel's CDN.
// - local: stream from disk.
// Only files with a registered Media record are reachable.

// Bucket visibility is probed once and cached briefly (per function instance).
const S3_PROBE_TTL_MS = 5 * 60 * 1000;
const s3Visibility = new Map<string, { public: boolean; at: number }>();

async function s3IsPublic(url: string): Promise<boolean> {
  const base = url.split("/").slice(0, 3).join("/");
  const cached = s3Visibility.get(base);
  if (cached && Date.now() - cached.at < S3_PROBE_TTL_MS) return cached.public;
  let isPublic = false;
  try {
    const res = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(5000),
    });
    isPublic = res.status < 400;
  } catch {
    isPublic = false;
  }
  s3Visibility.set(base, { public: isPublic, at: Date.now() });
  return isPublic;
}

async function proxyS3Media(
  req: NextRequest,
  key: string,
  mimeType: string
): Promise<Response> {
  const range = req.headers.get("range");
  try {
    const out = await getS3Client().send(
      new GetObjectCommand({
        Bucket: s3Config().bucket,
        Key: key,
        ...(range ? { Range: range } : {}),
      }),
      { abortSignal: req.signal }
    );
    const headers: Record<string, string> = {
      "Content-Type": out.ContentType ?? mimeType,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
    };
    if (out.ContentRange) headers["Content-Range"] = out.ContentRange;
    if (typeof out.ContentLength === "number")
      headers["Content-Length"] = String(out.ContentLength);
    if (mimeType.startsWith("image/")) headers.Vary = "Accept";
    return new Response(out.Body as unknown as ReadableStream, {
      status: out.ContentRange ? 206 : 200,
      headers,
    });
  } catch (e) {
    const code = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata
      ?.httpStatusCode;
    if (code === 416) {
      return new Response(null, { status: 416 });
    }
    return new Response("Storage unavailable", { status: 502 });
  }
}

async function encodeWebP(key: string, width: number): Promise<Buffer | null> {
  const abortSignal = AbortSignal.timeout(8000);
  try {
    const out = await getS3Client().send(
      new GetObjectCommand({ Bucket: s3Config().bucket, Key: key }),
      { abortSignal }
    );
    const body = out.Body as Readable | undefined;
    if (!body) return null;
    if ((out.ContentLength ?? 0) > IMAGE_INPUT_LIMIT) {
      body.destroy();
      return null;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of body) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > IMAGE_INPUT_LIMIT) {
        body.destroy();
        return null;
      }
      chunks.push(buffer);
    }
    const original = Buffer.concat(chunks);
    const sharp = (await import("sharp")).default;
    const image = sharp(original, { failOn: "none", limitInputPixels: 24_000_000, sequentialRead: true }).rotate();
    if (width) image.resize({ width, withoutEnlargement: true });
    return await image.webp({ quality: width ? 78 : 80 }).timeout({ seconds: 5 }).toBuffer();
  } catch {
    return null;
  }
}

function webpFor(key: string, width: number, urgent: boolean): Promise<Buffer | null> {
  const id = `${key}:${width}`;
  const cached = imageCache.get(id);
  if (cached) {
    imageCache.delete(id);
    if (cached.expires > Date.now()) {
      cached.checkedAt = Date.now();
      // Keys are immutable. Keep actively requested images after DB revalidation.
      cached.expires = cached.checkedAt + IMAGE_CACHE_TTL;
      imageCache.set(id, cached);
      return Promise.resolve(cached.bytes);
    }
    cachedBytes -= cached.bytes.length;
  }
  return scheduleImage(id, async () => {
    const bytes = await encodeWebP(key, width);
    if (bytes && bytes.length <= IMAGE_CACHE_LIMIT) {
      for (const [oldKey, entry] of imageCache) {
        if (cachedBytes + bytes.length <= IMAGE_CACHE_LIMIT) break;
        imageCache.delete(oldKey);
        cachedBytes -= entry.bytes.length;
      }
      const checkedAt = Date.now();
      imageCache.set(id, { bytes, checkedAt, expires: checkedAt + IMAGE_CACHE_TTL });
      cachedBytes += bytes.length;
    }
    return bytes;
  }, urgent);
}

function webpResponse(webp: Buffer, status: "HIT" | "MISS" | "REVALIDATED") {
  return new Response(new Uint8Array(webp), { headers: {
    "Content-Type": "image/webp",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Length": String(webp.length),
    "X-Image-Cache": status,
    Vary: "Accept",
  } });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ key: string }> }
) {
  const { key } = await params;
  if (!MEDIA_KEY_REGEX.test(key)) {
    return new Response("Not found", { status: 404 });
  }

  const requestedWidth = Number(req.nextUrl.searchParams.get("w") ?? 0);
  const width = IMAGE_WIDTHS.has(requestedWidth) ? requestedWidth : 0;
  const wantsWebp = !req.headers.has("range") && (width !== 0 || WEBP_ACCEPT.test(req.headers.get("accept") ?? ""));
  const cached = wantsWebp ? imageCache.get(`${key}:${width}`) : undefined;
  if (cached && Date.now() < cached.expires && Date.now() - cached.checkedAt < MEDIA_RECHECK_MS) {
    return webpResponse(cached.bytes, "HIT");
  }

  const media = await db.media.findUnique({
    where: { key }, select: { provider: true, mimeType: true, url: true },
  });
  if (!media) {
    return new Response("Not found", { status: 404 });
  }

  if (media.provider === "s3") {
    // Video: always proxy (range + CORS), never redirect to direct S3 URL
    if (media.mimeType.startsWith("video/")) {
      return proxyS3Media(req, key, media.mimeType);
    }
    // Image + browser supports WebP: proxy + convert on the fly
    if (wantsWebp && media.mimeType.startsWith("image/")) {
      const urgent = /\bu=[01]\b/.test(req.headers.get("priority") ?? "");
      const webp = await webpFor(key, width, urgent);
      if (webp) return webpResponse(webp, webp === cached?.bytes ? "REVALIDATED" : "MISS");
      const original = await proxyS3Media(req, key, media.mimeType);
      original.headers.set("Cache-Control", "no-store");
      original.headers.set("X-Image-Cache", "FALLBACK");
      return original;
    }
    const base = s3PublicBase();
    if (base) {
      const url = `${base}/${key}`;
      if (await s3IsPublic(url)) {
        return Response.redirect(url, 302);
      }
      return proxyS3Media(req, key, media.mimeType);
    }
    return proxyS3Media(req, key, media.mimeType);
  }

  // Blob-stored media is served directly from Vercel's CDN
  if (media.provider === "blob") {
    return Response.redirect(media.url, 302);
  }

  let stat;
  try {
    stat = await fs.stat(localFilePath(key));
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": media.mimeType,
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Disposition": "inline",
    // keys are content-unique uuids, safe to cache forever
    "Cache-Control": "public, max-age=31536000, immutable",
  };

  // Basic single-range support (needed for video seeking / Safari playback)
  const range = req.headers.get("range");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] || m[2])) {
      let start = m[1] ? parseInt(m[1], 10) : NaN;
      let end = m[2] ? parseInt(m[2], 10) : NaN;
      if (isNaN(start) && !isNaN(end)) {
        // suffix range: last N bytes
        start = Math.max(0, stat.size - end);
        end = stat.size - 1;
      }
      if (isNaN(end) || end >= stat.size) end = stat.size - 1;

      if (!isNaN(start) && start >= 0 && start <= end && start < stat.size) {
        const stream = createReadStream(localFilePath(key), { start, end });
        return new Response(
          Readable.toWeb(stream) as unknown as ReadableStream,
          {
            status: 206,
            headers: {
              ...baseHeaders,
              "Content-Range": `bytes ${start}-${end}/${stat.size}`,
              "Content-Length": String(end - start + 1),
            },
          }
        );
      }
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${stat.size}` },
      });
    }
  }

  const stream = createReadStream(localFilePath(key));
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    headers: { ...baseHeaders, "Content-Length": String(stat.size) },
  });
}

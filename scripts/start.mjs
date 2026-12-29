import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createGzip } from "node:zlib";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream";
import { proxyRequest } from "./proxy.mjs";
import { createHomeDocument } from "./home-document.mjs";

// Production launcher:
//   - backend (Next.js API/admin/articles) on :3001
//   - reference frontend (front/dist) on :3000, proxying backend routes
// The frontend is built with same-origin API URLs, so /api, /news, /category,
// /admin and media paths are forwarded to the backend transparently.

const base = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(base, "front", "dist");
const backend = new URL(process.env.BACKEND_URL || "http://localhost:3001");
const port = Number(process.env.PORT || 3000);

const PROXY_PREFIXES = [
  "/api/",
  "/news/",
  "/category/",
  "/admin/",
  "/images/",
  "/videos/",
  "/icons/",
  "/fonts/",
  "/placeholders/",
  "/market/",
  "/_next/",
];

const PROXY_EXACT = new Set([
  "/api",
  "/news",
  "/category",
  "/admin",
  "/sitemap.xml",
  "/robots.txt",
  "/feed.xml",
  "/about",
  "/eco-times",
  "/manifest.json",
  "/og-default.png",
  "/icon.png",
  "/apple-icon.png",
  "/ecotimes-logo-red.png",
  "/ecotimes-logo-red2.png",
  "/ecotimes-logo-white.png",
  "/ecotimes-logo.png",
  "/ecotimes-logo-mobile-footer.png",
]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

function shouldProxy(pathname) {
  if (PROXY_EXACT.has(pathname)) return true;
  return PROXY_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function serveStatic(req, res) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  let filePath = normalize(join(distDir, requested));
  if (!filePath.startsWith(distDir)) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    if (url.pathname.startsWith("/.well-known/")) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    filePath = join(distDir, "index.html");
  }
  const type = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const cache =
    filePath.includes(`${normalize("/assets/")}`) || filePath.includes("\\assets\\")
      ? "public, max-age=31536000, immutable"
      : "no-cache";

  // gzip text responses (HTML/CSS/JS/JSON/XML/SVG) to cut transfer size
  const compressible = /text\/|application\/json|application\/xml|application\/javascript|image\/svg/.test(type);
  const acceptGzip = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
  if (req.method === "HEAD") {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": cache }).end();
    return;
  }
  if (compressible && acceptGzip) {
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": cache,
      "Content-Encoding": "gzip",
      "Vary": "Accept-Encoding",
    });
    pipeline(createReadStream(filePath), createGzip(), res, () => {});
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Cache-Control": cache });
  pipeline(createReadStream(filePath), res, () => {});
}

if (!existsSync(join(distDir, "index.html"))) {
  console.error("[start] front/dist not found — run `npm run build` first.");
  process.exit(1);
}

const template = readFileSync(join(distDir, "index.html"), "utf8");
const readHomeDocument = createHomeDocument(backend, template);

createServer(async (req, res) => {
  const pathname = (req.url ?? "/").split("?")[0];
  if (shouldProxy(pathname)) return proxyRequest(req, res, backend);
  if (pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
    const html = await readHomeDocument();
    if (res.destroyed) return;
    const headers = { "Content-Type": MIME[".html"], "Cache-Control": "no-cache", Vary: "Accept-Encoding" };
    if (req.method === "HEAD") {
      res.writeHead(200, headers).end();
    } else if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
      const gzip = createGzip();
      res.writeHead(200, { ...headers, "Content-Encoding": "gzip" });
      res.once("close", () => gzip.destroy());
      gzip.pipe(res);
      gzip.end(html);
    } else {
      res.writeHead(200, headers).end(html);
    }
    return;
  }
  return serveStatic(req, res);
}).listen(port, "0.0.0.0", () => {
  console.log(`[front] serving front/dist on http://localhost:${port} (proxy -> ${backend.origin})`);
});

// Standalone Next.js server (created by `next build` with output:'standalone')
// In the Docker image this lives at /app/petro-standalone/server.js.
const standaloneServer = existsSync(join(base, "petro-standalone", "server.js"))
  ? join(base, "petro-standalone", "server.js")
  : join(base, "petro", ".next", "standalone", "server.js");

if (!existsSync(standaloneServer)) {
  console.error("[start] standalone server not found — expected petro-standalone/server.js or petro/.next/standalone/server.js");
  process.exit(1);
}

const child = spawn(process.execPath, [standaloneServer], {
  cwd: dirname(standaloneServer),
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    PORT: "3001",
    HOSTNAME: "0.0.0.0",
    NODE_ENV: "production",
  },
});
const pipe = (data) => {
  for (const line of data.toString().split(/\r?\n/)) {
    if (line.trim()) console.log(`[backend] ${line}`);
  }
};
child.stdout.on("data", pipe);
child.stderr.on("data", pipe);
// Next starts in a child process. Retry briefly while it binds its port.
async function primeHome(attempt = 0) {
  if (child.exitCode !== null) return;
  if (await readHomeDocument() === template && attempt < 3) {
    setTimeout(() => void primeHome(attempt + 1), 500 * (attempt + 1)).unref();
  }
}
setTimeout(() => void primeHome(), 350).unref();
child.on("exit", (code) => {
  console.log(`[backend] exited with code ${code} — static frontend keeps serving with fallbacks`);
});

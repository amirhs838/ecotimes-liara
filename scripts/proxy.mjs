import { request as httpRequest } from "node:http";
import { pipeline } from "node:stream";

export function proxyRequest(req, res, backend, { idleTimeoutMs = 300_000 } = {}) {
  // Preserve the original Host for CSRF checks and the client's forwarded headers.
  const headers = {
    ...req.headers,
    host: req.headers.host ?? backend.host,
    "x-forwarded-host": req.headers.host ?? backend.host,
    "x-forwarded-proto": req.headers["x-forwarded-proto"] ?? (req.socket.encrypted ? "https" : "http"),
    "x-forwarded-for": req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "",
    "x-real-ip": req.socket.remoteAddress ?? "",
  };
  delete headers["accept-encoding"];
  let upstreamResponse;
  const upstream = httpRequest(
    {
      hostname: backend.hostname,
      port: backend.port || 80,
      path: req.url,
      method: req.method,
      headers,
    },
    (up) => {
      upstreamResponse = up;
      if (res.destroyed) {
        closeUpstream();
        return;
      }
      res.writeHead(up.statusCode ?? 502, up.headers);
      // pipeline propagates stream failures and premature downstream closure.
      pipeline(up, res, (error) => {
        if (error) closeUpstream();
      });
    }
  );

  function closeUpstream() {
    req.unpipe(upstream);
    upstreamResponse?.destroy();
    upstream.destroy();
  }

  function fail(status, message) {
    closeUpstream();
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) {
      // Never append an error message to a partially delivered image or video.
      res.destroy();
      return;
    }
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(message);
  }

  const onTimeout = () => fail(504, "backend timeout");
  upstream.on("error", () => fail(502, "backend unavailable"));
  // req.close also fires after a normal request body: only abort on cancellation.
  req.once("aborted", closeUpstream);
  req.once("error", closeUpstream);
  res.once("error", closeUpstream);
  res.once("close", () => {
    res.removeListener("timeout", onTimeout);
    if (!res.writableFinished) closeUpstream();
  });
  res.once("finish", () => {
    res.removeListener("timeout", onTimeout);
    // A backend may reject an upload before the client finishes sending it.
    if (!upstream.writableFinished) closeUpstream();
  });

  // Socket inactivity, not total duration: active uploads/downloads may run longer.
  // Watch the client socket so upstream backpressure cannot time out a slow reader.
  res.setTimeout(idleTimeoutMs, onTimeout);
  req.pipe(upstream);
}

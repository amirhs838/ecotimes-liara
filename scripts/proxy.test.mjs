import assert from "node:assert/strict";
import { once } from "node:events";
import { Agent, createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { proxyRequest } from "./proxy.mjs";

async function fixture(t, handler, options) {
  const backend = createServer(handler);
  const backendSockets = new Set();
  backend.on("connection", (socket) => {
    backendSockets.add(socket);
    socket.once("close", () => backendSockets.delete(socket));
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  const target = new URL(`http://127.0.0.1:${backend.address().port}`);
  const proxy = createServer((req, res) => proxyRequest(req, res, target, options));
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(async () => {
    await Promise.all([proxy, backend].map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    })));
  });
  return { url: `http://127.0.0.1:${proxy.address().port}`, backendSockets, backend };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 1200;
  while (!predicate() && Date.now() < deadline) await delay(10);
  assert.ok(predicate(), message);
}

function send(url, { body, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { agent: false, ...options }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("forwards POST bodies, query strings, cookies and origin headers after request completion", { timeout: 5000 }, async (t) => {
  const { url } = await fixture(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    // Completing a request body must not cancel the backend's pending response.
    await delay(40);
    res.writeHead(201, { "content-type": "application/json", "set-cookie": "session=test; HttpOnly" });
    res.end(JSON.stringify({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString(), headers: req.headers }));
  });
  const body = JSON.stringify({ title: "خبر آزمایشی" });
  const result = await send(`${url}/api/admin/posts?q=test`, {
    method: "POST", body,
    headers: { host: "eco-times.ir", cookie: "session=test", "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": "192.0.2.1", "accept-encoding": "gzip" },
  });
  const received = JSON.parse(result.body);
  assert.equal(result.status, 201);
  assert.deepEqual(result.headers["set-cookie"], ["session=test; HttpOnly"]);
  assert.equal(received.method, "POST");
  assert.equal(received.url, "/api/admin/posts?q=test");
  assert.equal(received.body, body);
  assert.equal(received.headers.host, "eco-times.ir");
  assert.equal(received.headers["x-forwarded-host"], "eco-times.ir");
  assert.equal(received.headers["x-forwarded-proto"], "https");
  assert.equal(received.headers["x-forwarded-for"], "192.0.2.1");
  assert.equal(received.headers.cookie, "session=test");
  assert.equal(received.headers["accept-encoding"], undefined);
});

test("preserves video range responses and complete binary data", { timeout: 5000 }, async (t) => {
  const content = Buffer.alloc(256 * 1024, 0xab);
  const { url } = await fixture(t, (req, res) => {
    assert.equal(req.headers.range, "bytes=100-262243");
    res.writeHead(206, { "content-type": "video/mp4", "content-length": content.length, "content-range": "bytes 100-262243/500000", "accept-ranges": "bytes", "cache-control": "public, max-age=31536000, immutable" });
    res.end(content);
  });
  const result = await send(`${url}/api/media/test.mp4`, { headers: { range: "bytes=100-262243" } });
  assert.equal(result.status, 206);
  assert.equal(result.headers["content-range"], "bytes 100-262243/500000");
  assert.equal(result.headers["accept-ranges"], "bytes");
  assert.equal(result.headers["content-type"], "video/mp4");
  assert.equal(result.headers["cache-control"], "public, max-age=31536000, immutable");
  assert.deepEqual(result.body, content);
});

test("client disconnect before headers closes the backend connection", { timeout: 5000 }, async (t) => {
  let started = false;
  const { url, backendSockets } = await fixture(t, () => { started = true; });
  const client = request(url, { agent: false });
  client.on("error", () => {});
  client.end();
  await waitFor(() => started, "backend received request");
  client.destroy();
  await waitFor(() => backendSockets.size === 0, "abandoned backend connection must close");
});

test("repeated cancelled video streams leave no backend sockets or active streams", { timeout: 10000 }, async (t) => {
  let activeStreams = 0;
  const { url, backendSockets } = await fixture(t, (req, res) => {
    activeStreams++;
    res.writeHead(200, { "content-type": "video/mp4" });
    const chunk = Buffer.alloc(64 * 1024, 1);
    const pump = () => { while (!res.destroyed && res.write(chunk)) {} };
    res.on("drain", pump);
    res.once("close", () => { activeStreams--; });
    pump();
  });
  for (let batch = 0; batch < 5; batch++) {
    await Promise.all(Array.from({ length: 4 }, async () => {
      const client = request(`${url}/api/media/test.mp4`, { agent: false });
      client.on("error", () => {});
      client.end();
      const [response] = await once(client, "response");
      await once(response, "data");
      response.destroy();
      client.destroy();
    }));
    await waitFor(() => activeStreams === 0 && backendSockets.size === 0, "cancelled streams must release every upstream socket");
  }
});

test("aborted uploads release the backend connection", { timeout: 5000 }, async (t) => {
  let received = false;
  const { url, backendSockets } = await fixture(t, (req) => {
    req.on("data", () => { received = true; });
    req.on("error", () => {});
  });
  const client = request(url, { agent: false, method: "POST", headers: { "content-length": 1024 * 1024 } });
  client.on("error", () => {});
  client.write(Buffer.alloc(1024));
  await waitFor(() => received, "backend received partial upload");
  client.destroy();
  await waitFor(() => backendSockets.size === 0, "partial upload must not retain its connection");
});

test("backend failure before headers returns 502", { timeout: 5000 }, async (t) => {
  const { url } = await fixture(t, (req) => req.socket.destroy());
  const result = await send(url);
  assert.equal(result.status, 502);
  assert.equal(result.body.toString(), "backend unavailable");
});

test("backend failure during a response closes the incomplete stream", { timeout: 5000 }, async (t) => {
  const { url } = await fixture(t, (req, res) => {
    res.writeHead(200, { "content-length": 100000, "content-type": "video/mp4" });
    res.write(Buffer.alloc(1024));
    const timer = setTimeout(() => res.destroy(), 30);
    res.once("close", () => clearTimeout(timer));
  });
  await assert.rejects(send(url), /aborted|reset|closed/i);
});

test("idle backend times out with 504 and releases its socket", { timeout: 5000 }, async (t) => {
  const { url, backendSockets } = await fixture(t, () => {}, { idleTimeoutMs: 100 });
  const result = await send(url);
  assert.equal(result.status, 504);
  await waitFor(() => backendSockets.size === 0, "timed-out upstream must close");
});

test("active downloads continue beyond the idle timeout", { timeout: 5000 }, async (t) => {
  const { url } = await fixture(t, (req, res) => {
    let remaining = 20;
    const timer = setInterval(() => {
      res.write("chunk");
      if (--remaining === 0) { clearInterval(timer); res.end(); }
    }, 20);
    res.once("close", () => clearInterval(timer));
  }, { idleTimeoutMs: 150 });
  const result = await send(url);
  assert.equal(result.status, 200);
  assert.equal(result.body.toString(), "chunk".repeat(20));
});

test("a stalled partial response is closed without appending an error body", { timeout: 5000 }, async (t) => {
  const { url, backendSockets } = await fixture(t, (req, res) => {
    res.writeHead(200, { "content-type": "video/mp4", "content-length": 100000 });
    res.write(Buffer.alloc(1024));
  }, { idleTimeoutMs: 100 });
  await assert.rejects(send(url), /aborted|reset|closed/i);
  await waitFor(() => backendSockets.size === 0, "stalled response must release its upstream socket");
});

test("active uploads continue beyond the idle timeout", { timeout: 5000 }, async (t) => {
  const { url } = await fixture(t, async (req, res) => {
    let bytes = 0;
    for await (const chunk of req) bytes += chunk.length;
    res.end(String(bytes));
  }, { idleTimeoutMs: 150 });
  const client = request(url, { agent: false, method: "POST" });
  const responsePromise = once(client, "response");
  for (let i = 0; i < 15; i++) {
    client.write(Buffer.alloc(1024));
    await delay(20);
  }
  client.end();
  const [response] = await responsePromise;
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.equal(response.statusCode, 200);
  assert.equal(Buffer.concat(chunks).toString(), String(15 * 1024));
});

test("an early backend rejection keeps its status and body", { timeout: 5000 }, async (t) => {
  const { url, backendSockets } = await fixture(t, (req, res) => {
    res.writeHead(413, { "content-type": "text/plain" });
    res.end("upload rejected");
  });
  const client = request(url, { agent: false, method: "POST", headers: { "content-length": 1024 * 1024 } });
  client.on("error", () => {});
  const responsePromise = once(client, "response");
  client.write(Buffer.alloc(1024));
  const [response] = await responsePromise;
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.equal(response.statusCode, 413);
  assert.equal(Buffer.concat(chunks).toString(), "upload rejected");
  client.destroy();
  await waitFor(() => backendSockets.size === 0, "rejected upload must release its upstream socket");
});

test("keep-alive requests keep independent timeout handling", { timeout: 5000 }, async (t) => {
  const { url } = await fixture(t, (req, res) => {
    if (req.url === "/ok") res.end("ok");
  }, { idleTimeoutMs: 100 });
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  assert.equal((await send(`${url}/ok`, { agent })).body.toString(), "ok");
  assert.equal((await send(`${url}/stalled`, { agent })).status, 504);
});

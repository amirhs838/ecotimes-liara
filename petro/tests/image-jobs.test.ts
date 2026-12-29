import assert from "node:assert/strict";
import test from "node:test";
import { createImageJobs } from "../src/lib/image-jobs";

test("bursts share keys and wait for a worker without fetching the originals", async () => {
  const schedule = createImageJobs(2, 24, 1000);
  let active = 0;
  let peak = 0;
  let runs = 0;
  const encode = async () => {
    runs++;
    active++;
    peak = Math.max(peak, active);
    await new Promise((done) => setImmediate(done));
    active--;
    return Buffer.from("webp");
  };
  const results = await Promise.all(Array.from({ length: 32 }, (_, i) => schedule(String(i % 16), encode)));
  assert.equal(runs, 16);
  assert.equal(peak, 2);
  assert.ok(results.every((bytes) => bytes?.toString() === "webp"));
});

test("prioritizes the lead, limits the queue and recovers after a failed conversion", async () => {
  const schedule = createImageJobs(1, 2, 1000);
  const order: string[] = [];
  const run = (key: string) => schedule(key, async () => {
    order.push(key);
    if (key === "bad") throw new Error("bad input");
    return Buffer.from(key);
  }, key === "lead");
  const results = await Promise.all([run("bad"), run("card"), run("lead"), run("full")]);
  assert.deepEqual(order, ["bad", "lead", "card"]);
  assert.equal(results[0], null);
  assert.equal(results[3], null);
  assert.equal((await run("full"))?.toString(), "full");
});

test("a timed out request does not start a second download later", async () => {
  const schedule = createImageJobs(1, 2, 10);
  let release!: (value: Buffer) => void;
  const pending = schedule("active", () => new Promise<Buffer>((resolve) => { release = resolve; }));
  let starts = 0;
  const encode = async () => { starts++; return Buffer.from("new"); };
  assert.equal(await schedule("waiting", encode), null);
  release(Buffer.from("done"));
  await pending;
  assert.equal(starts, 0);
  assert.equal((await schedule("waiting", encode))?.toString(), "new");
});

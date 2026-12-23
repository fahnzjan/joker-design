import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createImageQueue } from "../app/image-jobs.ts";
import { applyVideoUpdate, createVideoPoller, pendingVideos } from "../app/video/video-jobs.ts";

function gate() {
  const requests = [];
  const read = (id, signal) =>
    new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      requests.push({ id, signal, resolve, reject });
    });
  return { requests, read };
}

test("image generation runs eight requests, queues a second node and never replays a paid request", async () => {
  const queue = createImageQueue();
  const { read, requests } = gate();
  const saved = [];
  const progress = new Map();
  const start = (board, node, count) =>
    queue.start(
      board,
      node,
      count,
      (s) => read(board + node, s),
      (result) => saved.push([board, node, result]),
      (job) => progress.set(board + node, job),
    );
  const first = start("a", 1, 8);
  assert.equal(start("a", 1, 1), undefined);
  const second = start("b", 1, 1);
  const third = start("a", 2, 1);
  await tick();
  assert.equal(requests.length, 8);
  assert.equal(progress.get("b1").started, 0);
  queue.cancel("a", 2);
  assert.equal((await third).cancelled, true);
  requests[3].resolve("first");
  await tick();
  assert.equal(requests.length, 9);
  assert.equal(requests[8].id, "b1");
  queue.cancel("a", 1);
  requests[8].resolve("second");
  assert.equal((await first).cancelled, true);
  assert.equal((await second).completed, 1);
  assert.deepEqual(saved, [
    ["a", 1, "first"],
    ["b", 1, "second"],
  ]);
  assert.equal(queue.size, 0);
});

test("eight image nodes can finish out of order and a failure keeps other results", async () => {
  const queue = createImageQueue();
  const { read, requests } = gate();
  const saved = new Map();
  const start = (node) =>
    queue.start(
      "a",
      node,
      1,
      (s) => read(node, s),
      (result) => saved.set(node, result),
      () => {},
    );
  const jobs = Array.from({ length: 8 }, async (_, i) => {
    const batch = start(i + 1);
    assert.ok(batch);
    return batch;
  });
  assert.equal(start(9), undefined);
  await tick();
  assert.equal(requests.length, 8);
  for (const r of requests.toReversed()) {
    if (r.id === 5) r.reject(new Error("failed"));
    else r.resolve(r.id);
  }
  const results = await Promise.all(jobs);
  assert.equal(results[4].failure.message, "failed");
  assert.equal(saved.size, 7);
  for (const [node, value] of saved) assert.equal(node, value);
  let n = 0;
  const result = await queue.start(
    "b",
    1,
    3,
    async () => {
      if (++n === 2) throw new Error("one failed");
      return n;
    },
    () => {},
    () => {},
  );
  assert.equal(result.completed, 2);
  assert.equal(result.failure.message, "one failed");
});

test("video polling is bounded and distinct per clip, including retries and cleanup", async () => {
  const { read, requests } = gate();
  const ids = new Set(Array.from({ length: 9 }, (_, i) => String(i).repeat(48)));
  const results = [],
    failures = [];
  const poller = createVideoPoller(
    read,
    (id, clip) => results.push(clip),
    (id) => failures.push(id),
  );
  poller.tick(ids);
  poller.tick(ids);
  assert.equal(requests.length, 8);
  requests[0].resolve({ id: requests[0].id, status: "completed" });
  requests[1].reject(new Error("network"));
  requests[2].reject({ status: 429 });
  await tick();
  assert.equal(results.length, 1);
  assert.deepEqual(failures, [requests[1].id]);
  ids.delete(requests[0].id);
  poller.tick(ids);
  assert.deepEqual(
    new Set(requests.slice(8).map((r) => r.id)),
    new Set(["8".repeat(48), requests[2].id]),
  );
  poller.retry(requests[1].id);
  poller.tick(ids);
  assert.equal(requests.at(-1).id, requests[1].id);
  poller.stop();
  await tick();
  assert.equal(failures.length, 1);
  assert.ok(requests.slice(3).every((r) => r.signal.aborted));
});

test("out-of-order video receipts and polling update only matching nodes across boards", () => {
  const a = "a".repeat(48),
    b = "b".repeat(48),
    c = "c".repeat(48);
  const node = (id, status = "queued") => ({
    id: 1,
    draft: { prompt: "edited", video: { id, status } },
  });
  const board = (id, ...nodes) => ({ id, board: { nodes } });
  const workspace = {
    currentId: "second",
    items: [
      board("first", node(a, "submitting"), node(b)),
      board("second", node(b), node(c, "completed")),
    ],
  };
  const actual = "e".repeat(48);
  const updated = applyVideoUpdate(workspace, a, { id: actual, status: "in_progress" });
  assert.deepEqual(pendingVideos(updated.items), new Set([actual, b]));
  const next = applyVideoUpdate(updated, b, {
    id: b,
    status: "completed",
    width: 400,
    height: 300,
  });
  assert.equal(next.currentId, "second");
  assert.equal(next.items[0].board.nodes[1].draft.ratio, "400:300");
  assert.equal(next.items[1].board.nodes[0].draft.prompt, "edited");
  assert.deepEqual(pendingVideos(next.items), new Set([actual]));
  assert.equal(applyVideoUpdate(next, b, { id: b, status: "queued" }), next);
  assert.equal(applyVideoUpdate(next, a, { id: b, status: "failed" }), next);
});

test("image charge combines upstream percentages and finished images without early completion", async () => {
  const queue = createImageQueue();
  const updates = [];
  const calls = [];
  const batch = queue.start(
    "board",
    1,
    2,
    (_, report) => new Promise((resolve) => calls.push({ report, resolve })),
    () => {},
    (job) => updates.push(job?.progress),
  );
  await tick();
  assert.equal(updates.at(-1), undefined);
  calls[0].report(50);
  calls[1].report(30);
  calls[1].report(20);
  assert.equal(updates.at(-1), 40);
  calls[1].resolve("second");
  await tick();
  assert.equal(updates.at(-1), 75);
  calls[0].report(100);
  assert.ok(updates.at(-1) < 100);
  calls[0].resolve("first");
  await batch;
  assert.deepEqual(updates.slice(-2), [100, undefined]);
});

test("video charge advances while the status remains in progress", () => {
  const clip = { id: "v", status: "in_progress", progress: 15 };
  const workspace = { items: [{ board: { nodes: [{ draft: { video: clip } }] } }] };
  const updated = applyVideoUpdate(workspace, "v", { ...clip, progress: 64 });
  assert.equal(updated.items[0].board.nodes[0].draft.video.progress, 64);
  assert.equal(applyVideoUpdate(updated, "v", { ...clip, progress: 64 }), updated);
});

test("estimates never count as confirmed progress and give way to provider updates", async () => {
  const queue = createImageQueue();
  const calls = [];
  let job;
  const batch = queue.start(
    "board",
    1,
    2,
    (_, report) => new Promise((resolve) => calls.push({ report, resolve })),
    () => {},
    (update) => {
      job = update;
    },
  );
  await tick();
  calls[0].report(60, true);
  assert.equal(job.progress, undefined);
  assert.equal(job.estimatedProgress, 30);
  calls[1].resolve("done");
  await tick();
  assert.equal(job.progress, 50);
  assert.equal(job.estimatedProgress, 80);
  calls[0].report(40);
  calls[0].report(75, true);
  assert.equal(job.progress, 70);
  assert.equal(job.estimatedProgress, undefined);
  calls[0].resolve("last");
  await batch;
  assert.equal(job, null);
});

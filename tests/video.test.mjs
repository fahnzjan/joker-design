import assert from "node:assert/strict";
import test from "node:test";
import {
  exportTimeline,
  videoNodePosters,
  isPending,
  replacementBody,
  videoIntent,
  videoRequest,
} from "../app/video/video-api.ts";

test("video form keeps the chosen route and exact resolution without guessing merchant fields", () => {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    prompt: "  远山  ",
    seconds: "5",
    ratio: "9:16",
    resolution: "480P",
    model: "ignore",
  }))
    form.set(name, value);
  const expected = {
    variant: "demo",
    prompt: "远山",
    seconds: 5,
    ratio: "9:16",
    resolution: "480P",
  };
  const route = { variant: "demo", audio: true };
  assert.deepEqual(videoIntent(route, form), { ...expected, audio: false });
  form.set("audio", "on");
  assert.deepEqual(videoIntent(route, form), { ...expected, audio: true });
  assert.deepEqual(videoIntent({ ...route, audio: false }, form), expected);
});

test("only pending video tasks are polled, submission failures aren't replayed", async (t) => {
  for (const status of ["unknown", "submitting", "completed", "failed"])
    assert.equal(isPending({ status }), false);
  for (const status of ["queued", "in_progress"]) assert.equal(isPending({ status }), true);
  const send = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/mira/videos");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["X-Mira-Request"], "video");
    throw new TypeError("offline");
  });
  await assert.rejects(videoRequest("videos", undefined, "{}"));
  assert.equal(send.mock.callCount(), 1);
});

test("timeline export submits once, polls through a network interruption and surfaces render errors", async (t) => {
  const id = "a".repeat(48);
  const timeline = { tracks: [{ type: "video", clips: [{ sourceId: id }] }] };
  const controller = new AbortController();
  const updates = [];
  const steps = [
    null,
    { status: "running", progress: 45 },
    { status: "completed" },
    { status: "failed", error: "片段超出范围" },
  ];
  const timeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn) => timeout(fn, 0));
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.signal, controller.signal);
    if (options.method === "POST") {
      requests++;
      assert.equal(path, "/api/mira/video-exports");
      assert.equal(options.headers["X-Mira-Request"], "video");
      assert.deepEqual(JSON.parse(options.body), { timeline, resolution: "1080p", fps: 30 });
      return Response.json({ id }, { status: 202 });
    }
    assert.equal(path, "/api/mira/video-exports/" + id);
    const state = steps.shift();
    if (!state) throw new TypeError("offline");
    return Response.json(state);
  });
  const start = () =>
    exportTimeline(timeline, "1080p", 30, controller.signal, (n) => updates.push(n));
  assert.equal(await start(), "/api/mira/video-exports/" + id + "/download");
  assert.deepEqual(updates, [45]);
  assert.equal(requests, 1);
  await assert.rejects(start(), /片段超出范围/);
  assert.equal(requests, 2);
});

test("replacement uploads only the edited zero-based frame numbers", async () => {
  const edits = new Map([
    [0, new Blob(["first"])],
    [8, new Blob(["last"])],
  ]);
  edits.set(0, new Blob(["changed"]));
  const body = replacementBody(edits);
  assert.deepEqual([...body.keys()], ["0", "8"]);
  assert.equal(await body.get("0").text(), "changed");
  assert.equal(await body.get("8").text(), "last");
});

import {
  frameAt,
  rangeBody,
  sheetSize,
  spanBetween,
  thumbWidth,
  zipBatches,
} from "../app/video/video-api.ts";
import {
  connect,
  current,
  initial,
  insertNode,
  newBoard,
  nodeName,
  outputSource,
  removeNode,
  videoDraft,
} from "../app/workflow.ts";
import { mergeWorkspace, emptyWorkspace } from "../app/workspace.ts";

test("shared canvas retains videos and images through save, merge and node deletion", () => {
  const clip = {
    id: "a".repeat(48),
    status: "completed",
    width: 960,
    height: 540,
    name: "demo",
    frames: 48,
  };
  const video = videoDraft(clip);
  const first = newBoard(video);
  assert.equal(nodeName(current(first)), "视频 01");
  assert.equal(current(first).draft.ratio, "960:540");
  assert.equal(outputSource(current(first), new Map()), "");
  const mixed = insertNode(first, { ...initial, reference: "/art/test.webp" });
  assert.equal(nodeName(current(mixed)), "图片 02");
  assert.equal(connect(mixed, 2, 1), mixed);
  assert.equal(connect(mixed, 1, 2), mixed);
  const cropped = insertNode(mixed, videoDraft({ ...clip, id: "b".repeat(48), frames: 24 }));
  const workspace = {
    ...emptyWorkspace,
    items: [{ id: "board", title: "demo", updatedAt: 1, board: cropped }],
    currentId: "board",
  };
  const restored = mergeWorkspace(
    emptyWorkspace,
    JSON.parse(JSON.stringify(workspace)),
    emptyWorkspace,
  ).items[0].board;
  assert.equal(current(restored).draft.video.frames, 24);
  assert.deepEqual(removeNode(restored, 3).nodes, JSON.parse(JSON.stringify(mixed.nodes)));
  assert.deepEqual(first.nodes[0].draft.video, clip);
});

test("timeline addresses every frame, including the last partial sheet and reverse drag", () => {
  assert.equal(sheetSize, 48);
  for (const count of [1, 47, 48, 49, 101, 3599, 3600]) {
    for (let n = 0; n < count; n++) {
      const offset = Math.max(0, n - 4) * thumbWidth;
      assert.equal(frameAt(n * thumbWidth - offset, offset, count), n);
      assert.equal(frameAt((n + 1) * thumbWidth - 0.01 - offset, offset, count), n);
    }
    assert.equal(frameAt(-20, 0, count), 0);
    assert.equal(frameAt(9999999, 0, count), count - 1);
  }
  assert.deepEqual(spanBetween(34, 11), { first: 11, last: 34 });
  assert.deepEqual(spanBetween(0, 0), { first: 0, last: 0 });
});

test("ZIP parts are exhaustive, ordered and disjoint across the full 3600-frame limit", () => {
  for (const [width, height] of [
    [160, 90],
    [960, 540],
    [1920, 1080],
    [4096, 2160],
  ]) {
    const parts = zipBatches({ first: 0, last: 3599 }, { width, height });
    let cursor = 0;
    for (const { first, last } of parts) {
      assert.equal(first, cursor);
      assert.ok(last >= first && last - first + 1 <= 120);
      assert.ok((last - first + 1) * 4 * width * height <= 128 * 1024 * 1024);
      cursor = last + 1;
    }
    assert.equal(cursor, 3600);
  }
  const changes = new Map([0, 11, 34, 35].map((n) => [n, new Blob([String(n)])]));
  const body = rangeBody(changes, spanBetween(34, 11));
  assert.equal(body.get("first"), "11");
  assert.equal(body.get("last"), "34");
  assert.deepEqual([...body.keys()], ["11", "34", "first", "last"]);
});

import {
  createTimeline,
  changeFrame,
  timelineHistory,
  dispatchTimeline,
} from "../app/video/timeline-model.ts";
import { updateTimeline } from "../app/workflow.ts";
import { loadFrameEdits } from "../app/video/video-api.ts";

test("frame replacements survive workspace serialization and are scoped to one video node", async (t) => {
  const clip = {
    id: "c".repeat(48),
    name: "sample",
    status: "completed",
    frames: 4,
    width: 960,
    height: 540,
  };
  const board = insertNode(newBoard(videoDraft(clip)), videoDraft(clip));
  const asset = "/api/mira/workspace/assets/" + "d".repeat(64);
  const data = createTimeline(clip, [0, 0.1, 0.3, 0.4, 0.6]);
  const history = dispatchTimeline(timelineHistory(data), changeFrame(data, 3, asset));
  const next = updateTimeline(board, 2, undefined, history.current);
  assert.equal(next.nodes[0].draft.timeline, undefined);
  assert.equal(updateTimeline(next, 2, undefined, data), next);
  assert.equal(
    updateTimeline(next, 2, history.current, createTimeline({ ...clip, id: "stale" })),
    next,
  );
  assert.equal(changeFrame(data, 4, asset), null);
  assert.equal(changeFrame(data, -1, asset), null);
  const restored = JSON.parse(JSON.stringify(next));
  const send = t.mock.method(globalThis, "fetch", async (src, init) => {
    assert.equal(src, asset);
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    return new Response(new Blob(["frame24"], { type: "image/jpeg" }));
  });
  const saved = current(restored).draft.timeline;
  const files = await loadFrameEdits(saved.tracks[0].source.edits, 4, new AbortController().signal);
  const payload = replacementBody(files);
  assert.deepEqual([...payload.keys()], ["3"]);
  assert.equal(await payload.get("3").text(), "frame24");
  const cleared = dispatchTimeline(timelineHistory(saved), changeFrame(saved, 3));
  const updated = updateTimeline(restored, 2, saved, cleared.current);
  assert.equal(current(updated).draft.timeline.tracks[0].source.edits, undefined);
  assert.equal(dispatchTimeline(cleared, "undo").current, saved);
  await assert.rejects(
    loadFrameEdits({ 3: "https://example.invalid/foreign" }, 4, new AbortController().signal),
  );
  assert.equal(send.mock.callCount(), 1);
});

test("missing saved edits fail closed instead of exporting an unchanged frame", async (t) => {
  const asset = "/api/mira/workspace/assets/" + "1".repeat(64);
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  await assert.rejects(loadFrameEdits({ 3: asset }, 4, new AbortController().signal), /第 4 帧/);
});

import {
  frameAtTime,
  frameWindow,
  timecode,
  validTimes,
  zoomScroll,
} from "../app/video/video-api.ts";

test("CFR and VFR rulers use presentation times, including both ends and the exclusive endpoint", () => {
  for (const times of [
    [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
    [0, 0.1, 0.4, 0.5, 0.8, 0.9, 1.2, 1.3, 1.4],
  ]) {
    assert.ok(validTimes(times, 8));
    for (let i = 0; i < 8; i++) {
      assert.equal(frameAtTime(times, times[i]), i);
      assert.equal(frameAtTime(times, times[i + 1] - 0.00001), i);
    }
    assert.equal(frameAtTime(times, times[8]), 7);
    assert.equal(frameAtTime(times, -1), 0);
    for (const [a, b] of [
      [0, 7],
      [7, 0],
      [4, 1],
      [1, 4],
      [0, 0],
      [7, 7],
    ]) {
      const span = spanBetween(a, b);
      const body = rangeBody(new Map(), span);
      assert.equal(+body.get("first"), Math.min(a, b));
      assert.equal(+body.get("last"), Math.max(a, b));
      assert.equal(
        timecode(times[span.last + 1] - times[span.first]),
        timecode(times[Math.max(a, b) + 1] - times[Math.min(a, b)]),
      );
    }
  }
  assert.equal(timecode(59.9999), "01:00.000");
  for (const bad of [null, [0, 0.2, 0.2], [0.3, 0.5, 0.8], [0, 1, Infinity], [0, 1]])
    assert.equal(validTimes(bad, 2), false);
});

test("narrow and wide viewports keep all frames reachable while zooming and scrolling", () => {
  for (const viewport of [204, 305, 920, 1290])
    for (const width of [64, 112, 152]) {
      for (const count of [1, 4, 48, 137, 3600]) {
        const end = Math.max(0, count * width - viewport);
        const reached = new Set();
        for (let x = 0; ; x = Math.min(end, x + viewport)) {
          const { first, length } = frameWindow(x, viewport, width, count);
          assert.ok(length <= Math.ceil(viewport / width) + 10);
          for (let n = first; n < first + length; n++) reached.add(n);
          assert.ok(first <= frameAt(0, x, count, width));
          assert.ok(first + length > frameAt(viewport - 0.01, x, count, width));
          if (x === end) break;
        }
        assert.equal(reached.size, count);
        assert.equal(frameAt(viewport - 0.01, end, count, width), count - 1);
      }
      const x = 120.5 * width - viewport / 2;
      const next = zoomScroll(x, viewport, 120, width, 152, 3600);
      assert.equal(frameAt(viewport / 2, next, 3600, 152), 120);
    }
});

import { frameArchive } from "../app/video/video-api.ts";

test("batch ZIP readiness rejects a partial response, a wrong frame count or an error page", async () => {
  // The browser checks the server's comment-free ZIP directory footer, not disk state.
  const bytes = new Uint8Array(1500);
  const end = new DataView(bytes.buffer, bytes.length - 22);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 17, true);
  end.setUint16(10, 17, true);
  end.setUint32(12, 1000, true);
  end.setUint32(16, bytes.length - 22 - 1000, true);
  const part = { first: 120, last: 136 };
  const zip = (body) => new Response(body, { headers: { "Content-Type": "application/zip" } });
  const ready = await frameArchive(zip(bytes), part);
  assert.equal(ready.name, "frames-121-137.zip");
  assert.equal(ready.count, 17);
  assert.deepEqual(new Uint8Array(await ready.file.arrayBuffer()), bytes);
  await assert.rejects(frameArchive(zip(bytes.subarray(0, -1)), part), /压缩包不完整/);
  await assert.rejects(frameArchive(zip(bytes), { ...part, last: 135 }), /压缩包不完整/);
  await assert.rejects(frameArchive(new Response("unexpected"), part), /压缩包不完整/);
  end.setUint32(16, 9000, true);
  await assert.rejects(frameArchive(zip(bytes), part), /压缩包不完整/);
});

import { videoConfirmation, videoStatusText } from "../app/video/video-api.ts";

test("uncertain receipts warn on the same provider/model and keep historical uncertainty visible", () => {
  const route = { provider: "PixStudio", model: "minimax-h3" };
  const old = { name: "PixStudio · minimax-h3", status: "unknown" };
  assert.match(videoStatusText(old), /历史记录.*勿重复提交/);
  const rejected = { ...old, receipt: { message: "HTTP 403 · 请核对商家授权与模型访问权限" } };
  assert.match(videoStatusText(rejected), /HTTP 403.*核对商家任务与账单/);
  assert.match(
    videoConfirmation(route, 5, [old, rejected, { ...old, status: "completed" }]),
    /2 笔提交待核对/,
  );
  assert.doesNotMatch(videoConfirmation({ ...route, provider: "other" }, 5, [old]), /待核对/);
  assert.doesNotMatch(
    videoStatusText({ status: "failed", receipt: { message: "本地未发出" } }),
    /账单/,
  );
});

test("the board reads cover images together without fetching editing frames", async (t) => {
  const a = "a".repeat(48),
    b = "b".repeat(48);
  const poster = "data:image/jpeg;base64,AAAA";
  const calls = [];
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (path, options) => {
    calls.push([path, options.method, options.signal]);
    return Response.json([
      { id: b, poster },
      { id: a, poster },
      { id: "unrelated", poster },
    ]);
  });
  const covers = await videoNodePosters([a, b], controller.signal);
  assert.deepEqual(calls, [[`/api/mira/videos?ids=${a},${b}`, "GET", controller.signal]]);
  assert.deepEqual(
    covers,
    new Map([
      [a, poster],
      [b, poster],
    ]),
  );
});

test("a busy frame read retries, a busy reshoot is never replayed", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    calls.push(options.method);
    return new Response("{}", { status: calls.length === 2 ? 200 : 429 });
  });
  await videoRequest("videos/sample/frames/0");
  await assert.rejects(videoRequest("videos/sample/reshoot", undefined, new FormData()));
  assert.deepEqual(calls, ["GET", "GET", "POST"]);
});

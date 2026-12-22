import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import * as model from "../app/video/timeline-model.ts";
import {
  createTimeline,
  changeSubtitles,
  changeFrame,
  dispatchTimeline,
  timelineHistory,
  sequenceOf,
  editClip,
  playbackRuns,
  trimPoint,
  canSplit,
} from "../app/video/timeline-model.ts";
import * as api from "../app/video/video-api.ts";

// Run the component's real pointer handlers without a DOM, network or a browser profile.
function timeline(props, hooks = {}) {
  const source = readFileSync(new URL("../app/video/timeline.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const deps = {
    react: {
      useState: (value) => [value, () => {}],
      useRef: (current) => ({ current }),
      useMemo: (fn) => fn(),
      useEffect() {},
      useLayoutEffect() {},
      ...hooks,
    },
    "react/jsx-runtime": jsx,
    "lucide-react": { ZoomIn: "svg", ZoomOut: "svg" },
    "./video-api": api,
    "./timeline-model": model,
  };
  const mod = {};
  new Function("exports", "require", code)(mod, (name) => deps[name]);
  const { clip, times, subtitles, ...other } = props;
  const data = createTimeline(clip, times ?? undefined, undefined, subtitles);
  return mod.Timeline({
    timeline: data,
    sequence: sequenceOf(data.tracks[0]),
    timingFailed: times === null,
    focused: true,
    cache: { current: { sheets: new Map(), peaks: new Map() } },
    ...other,
  });
}

function findRail(element) {
  if (Array.isArray(element)) return element.map(findRail).find(Boolean);
  if (!element?.props) return;
  if (element.props.className === "film-rail") return element.props;
  return findRail(element.props.children);
}

test("refocusing a video resumes interrupted thumbnail loading and reuses finished sheets", async (t) => {
  const cache = { current: { sheets: new Map(), peaks: new Map() } };
  const calls = [];
  const originalFetch = globalThis.fetch;
  const originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = originalObserver;
    cache.current.sheets.forEach((url) => URL.revokeObjectURL(url));
  });
  globalThis.fetch = async (path, { signal }) => {
    calls.push(path.split("/").at(-1));
    if (calls.length === 2) {
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    }
    return { ok: true, blob: async () => new Blob(["sheet"]) };
  };
  function focus() {
    const effects = [];
    const ui = timeline(
      {
        cache,
        clip: { id: "demo", frames: 124 },
        index: 0,
        range: { first: 0, last: 0 },
        times: null,
      },
      { useEffect: (fn) => effects.push(fn) },
    );
    findRail(ui).ref.current = { addEventListener() {}, removeEventListener() {} };
    const cleanup = effects.map((fn) => fn());
    return () => cleanup.forEach((fn) => fn?.());
  }
  const leave = focus();
  await new Promise((resolve) => setImmediate(resolve));
  leave();
  assert.deepEqual(calls, ["0", "1"]);
  const first = cache.current.sheets.get("videos/demo/sheets/0");
  assert.ok(first);
  const leaveAgain = focus();
  await new Promise((resolve) => setImmediate(resolve));
  leaveAgain();
  assert.equal(cache.current.sheets.get("videos/demo/sheets/0"), first);
  assert.equal(cache.current.sheets.size, 3);
  const close = focus();
  close();
  assert.deepEqual(calls, ["0", "1", "1", "2"]);
});

test("thumbnail drags, reversed endpoints, ruler scrubbing and range handles on a scrolled narrow track", (t) => {
  const saved = globalThis.cancelAnimationFrame;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    if (saved === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = saved;
  });
  const width = api.thumbWidth;
  for (const times of [
    [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
    [0, 0.1, 0.4, 0.5, 0.8, 0.9, 1.2, 1.3, 1.4],
  ]) {
    let selected;
    const handlers = findRail(
      timeline({
        clip: { frames: 8 },
        times,
        range: { first: 1, last: 4 },
        index: 0,
        select: (index, span) => {
          selected = { index, ...span };
        },
      }),
    );
    const rail = {
      scrollLeft: 0,
      getBoundingClientRect: () => ({ left: 40, right: 40 + 2 * width }),
      setPointerCapture() {},
    };
    handlers.ref.current = rail;
    function pointer(type, frame, edge, scrub = false) {
      rail.scrollLeft = Math.min(frame, 6) * width;
      return {
        type,
        clientX: 40 + frame * width - rail.scrollLeft + 3,
        button: 0,
        isPrimary: true,
        pointerId: 9,
        currentTarget: rail,
        target: {
          closest: (selector) =>
            selector === "button" ? !scrub : scrub && selector.includes(".film-ruler"),
          dataset: { edge },
        },
      };
    }
    for (const [a, b] of [
      [0, 7],
      [7, 0],
      [1, 4],
      [4, 1],
      [7, 7],
      [0, 0],
    ]) {
      handlers.onPointerDown(pointer("pointerdown", a));
      handlers.onPointerUp(pointer("pointerup", b));
      assert.deepEqual(selected, {
        index: Math.min(a, b),
        first: Math.min(a, b),
        last: Math.max(a, b),
      });
    }
    handlers.onPointerDown(pointer("pointerdown", 1, "first"));
    handlers.onPointerUp(pointer("pointerup", 0));
    assert.deepEqual(selected, { index: 0, first: 0, last: 4 });
    handlers.onPointerDown(pointer("pointerdown", 4, "last"));
    handlers.onPointerUp(pointer("pointerup", 7));
    assert.deepEqual(selected, { index: 1, first: 1, last: 7 });
    handlers.onPointerDown(pointer("pointerdown", 0, undefined, true));
    handlers.onPointerUp(pointer("pointerup", 7));
    assert.deepEqual(selected, { index: 7, first: 1, last: 4 });
  }
});

test("mouse and touch ruler and audio scrubs leave empty and single-frame selections untouched", (t) => {
  const saved = globalThis.cancelAnimationFrame;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    if (saved === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = saved;
  });
  for (const track of [".film-ruler", ".film-audio"])
    for (const range of [null, { first: 0, last: 0 }])
      for (const pointerType of ["mouse", "touch"]) {
        const positions = [];
        const handlers = findRail(
          timeline({
            clip: { frames: 8 },
            index: 0,
            range,
            select: (index, span) => {
              assert.deepEqual(span, range);
              positions.push(index);
            },
          }),
        );
        const rail = {
          scrollLeft: 0,
          setPointerCapture() {},
          getBoundingClientRect: () => ({ left: 0, right: 480, width: 480 }),
        };
        handlers.ref.current = rail;
        const event = {
          currentTarget: rail,
          pointerType,
          pointerId: 1,
          isPrimary: true,
          button: 0,
          clientY: 12,
          target: { closest: (selector) => selector.includes(track), dataset: {} },
        };
        handlers.onPointerDown({ ...event, type: "pointerdown", clientX: 55 });
        handlers.onPointerMove({ ...event, type: "pointermove", clientX: 250 });
        handlers.onPointerUp({ ...event, type: "pointerup", clientX: 380 });
        assert.deepEqual(positions, [0, 2, 3]);
      }
});

test("compact rail scales to its measured width and clamps elastic scroll at the first and last frame", () => {
  for (const [screen, gutter] of [
    [320, 62],
    [375, 70],
    [390, 70],
    [430, 70],
    [510, 70],
    [600, 70],
    [768, 106],
  ]) {
    const viewport = screen - gutter;
    const width = api.defaultCellWidth(viewport);
    assert.ok(width >= 64 && width <= 112 && width % 8 === 0);
    assert.ok(3 * width <= viewport);
    for (const count of [4, 8, 48, 137, 3600]) {
      const left = api.railScroll(-400, viewport, width * count);
      const right = api.railScroll(Infinity, viewport, width * count);
      assert.equal(left, 0);
      assert.equal(api.frameAt(viewport - 1, right, count, width), count - 1);
      assert.equal(api.frameAt(0, left, count, width), 0);
    }
  }
});

test("touch tap, vertical scroll, pointer cancellation and edge drags in both directions", (t) => {
  let tick = null;
  const globals = {
    requestAnimationFrame(fn) {
      tick = fn;
      return 1;
    },
    cancelAnimationFrame() {
      tick = null;
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => {
      if (previous === undefined) delete globalThis[key];
      else globalThis[key] = previous;
    });
  }
  const frames = 137;
  for (const viewport of [258, 305, 320, 360, 530]) {
    const cell = api.defaultCellWidth(viewport);
    let chosen = null;
    const el = {
      scrollLeft: 0,
      getBoundingClientRect: () => ({ left: 15, right: 15 + viewport, width: viewport }),
      setPointerCapture() {},
    };
    const handlers = findRail(
      timeline(
        {
          clip: { frames },
          range: { first: 1, last: 4 },
          index: 4,
          select: (index, range) => {
            chosen = { index, ...range };
          },
        },
        { useState: (value) => [value ?? cell, () => {}] },
      ),
    );
    handlers.ref.current = el;
    function touch(type, x, y = 20, edge) {
      handlers["onPointer" + type]({
        type: "pointer" + type.toLowerCase(),
        pointerId: 3,
        pointerType: "touch",
        isPrimary: true,
        button: 0,
        clientX: 15 + x,
        clientY: y,
        currentTarget: el,
        target: { closest: (tag) => tag === "button", dataset: { edge } },
      });
    }
    touch("Down", 30);
    assert.equal(chosen, null);
    touch("Move", 33, 60);
    touch("Cancel", 33, 60);
    assert.equal(chosen, null);
    touch("Down", 20);
    touch("Up", 23);
    assert.deepEqual(chosen, { index: 0, first: 0, last: 0 });
    touch("Down", 42);
    touch("Move", 200);
    touch("Cancel", 200);
    assert.deepEqual(chosen, { index: 4, first: 1, last: 4 });
    touch("Down", 42);
    touch("Move", viewport + 10);
    for (let i = 0; i < 1200 && el.scrollLeft < frames * cell - viewport; i++) tick();
    touch("Up", viewport + 10);
    assert.equal(tick, null);
    assert.deepEqual(chosen, { index: 0, first: 0, last: 136 });
    assert.deepEqual(api.zipBatches(chosen, { width: 480, height: 270 }), [
      { first: 0, last: 119 },
      { first: 120, last: 136 },
    ]);
    touch("Down", viewport - 24);
    touch("Move", -12);
    for (let i = 0; i < 1200 && el.scrollLeft > 0; i++) tick();
    touch("Up", -12);
    assert.equal(tick, null);
    assert.deepEqual(chosen, { index: 0, first: 0, last: 136 });
    for (const [start, end] of [
      [1, 4],
      [4, 1],
    ]) {
      el.scrollLeft = cell * start;
      touch("Down", cell / 2);
      el.scrollLeft = cell * end;
      touch("Move", cell / 2 + 10);
      touch("Up", cell / 2 + 10);
      const body = api.rangeBody(new Map(), chosen);
      assert.deepEqual([body.get("first"), body.get("last")], ["1", "4"]);
      assert.equal(chosen.index, Math.min(start, end));
    }
  }
});

test("wheel on a short panel lets vertically hidden tools scroll into view before moving the filmstrip", (t) => {
  const old = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  t.after(() => {
    if (old === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = old;
  });
  const panel = { scrollHeight: 386, clientHeight: 230, scrollTop: 0 };
  const effects = [];
  let wheel;
  const el = {
    closest: () => panel,
    scrollLeft: 0,
    clientWidth: 258,
    scrollWidth: 5000,
    addEventListener: (name, cb) => {
      if (name === "wheel") wheel = cb;
    },
    removeEventListener: () => {},
  };
  const handlers = findRail(
    timeline(
      {
        clip: { frames: 48 },
        index: 0,
        range: { first: 0, last: 0 },
      },
      { useEffect: (f) => effects.push(f) },
    ),
  );
  handlers.ref.current = el;
  const cleanup = effects.map((f) => f());
  const scroll = (opts) =>
    wheel({ deltaMode: 0, deltaX: 0, deltaY: 75, preventDefault() {}, ...opts });
  scroll({});
  assert.equal(el.scrollLeft, 0);
  scroll({ shiftKey: true });
  assert.equal(el.scrollLeft, 75);
  panel.scrollTop = 156;
  scroll({});
  assert.equal(el.scrollLeft, 150);
  scroll({ ctrlKey: true });
  scroll({ deltaX: 100 });
  assert.equal(el.scrollLeft, 150);
  cleanup.forEach((f) => f?.());
});

function findControl(element, label) {
  if (Array.isArray(element))
    return element.map((child) => findControl(child, label)).find(Boolean);
  if (!element?.props) return;
  if (element.props["aria-label"] === label) return element.props;
  return findControl(element.props.children, label);
}

test("the playhead alone never marks a frame selected, even on frame one", () => {
  let selection = null;
  const render = (index) =>
    timeline({
      clip: { frames: 48 },
      index,
      range: selection,
      select: (_, span) => {
        selection = span;
      },
    });
  for (const index of [0, 3]) {
    const ui = render(index);
    const current = findControl(ui, `第 ${index + 1} 帧`);
    assert.equal(current["aria-current"], "true");
    assert.equal(current["aria-pressed"], false);
    assert.equal(current["data-range-start"], undefined);
    assert.equal(current["data-range-end"], undefined);
  }
  findControl(render(0), "第 1 帧").onClick({ detail: 0 });
  const first = findControl(render(0), "第 1 帧");
  assert.equal(first["aria-pressed"], true);
  assert.equal(first["data-range-start"], true);
  assert.equal(first["data-range-end"], true);
});

test("native horizontal scrolling covers a long timeline independently of the selected frames and playhead", (t) => {
  const observer = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(cb) {
      this.update = cb;
    }
    observe() {
      this.update();
    }
    disconnect() {}
  };
  t.after(() => {
    if (observer === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = observer;
  });
  for (const frames of [137, 3600])
    for (const clientWidth of [258, 305, 320, 360, 530, 662]) {
      let cursor = 0;
      const states = [],
        effects = [];
      const rail = {
        clientWidth,
        scrollLeft: 0,
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect: () => ({ left: 10, right: 10 + clientWidth, width: clientWidth }),
      };
      const hooks = {
        useState(value) {
          const i = cursor++;
          if (!(i in states)) states[i] = value;
          return [
            states[i],
            (next) => {
              states[i] = next;
            },
          ];
        },
        useEffect: (fn) => effects.push(fn),
      };
      const props = {
        clip: { frames },
        index: 4,
        range: { first: 1, last: 4 },
        select: () => assert.fail("browsing alone must not call select"),
      };
      function render() {
        cursor = 0;
        const ui = timeline(props, hooks);
        findRail(ui).ref.current = rail;
        return ui;
      }
      let ui = render();
      const cleanup = effects.map((fn) => fn());
      const cell = api.defaultCellWidth(clientWidth);
      assert.ok(findControl(ui, "字幕轨道"));
      assert.equal(findControl(ui, "横向浏览全片缩略图，保留选区"), undefined);
      for (const ratio of [0, 0.4, 1, 0.55, 0, 1, 0]) {
        rail.scrollLeft = Math.round((frames * cell - clientWidth) * ratio);
        findRail(ui).onScroll({ currentTarget: rail });
        ui = render();
        const n = api.frameAt(ratio === 1 ? clientWidth - 1 : 0, rail.scrollLeft, frames, cell);
        const tile = findControl(ui, "第 " + (n + 1) + " 帧");
        assert.ok(tile);
        if (ratio === 1) assert.equal(n, frames - 1);
        if (ratio === 0) assert.equal(n, 0);
      }
      const body = api.rangeBody(new Map(), props.range);
      assert.equal(body.get("first"), "1");
      assert.equal(body.get("last"), "4");
      assert.equal(findControl(ui, "定位播放头"), undefined);
      assert.equal(findControl(ui, "浏览到片头"), undefined);
      assert.equal(findControl(ui, "第 5 帧")["aria-current"], "true");
      for (let n = 1; n <= 6; n++)
        assert.equal(findControl(ui, "第 " + n + " 帧")["aria-pressed"], n >= 2 && n <= 5);
      cleanup.forEach((f) => f?.());
    }
});

test("audio bars respect variable frame durations, zoom and a scrolled window", () => {
  const times = [0, 0.1, 0.4, 0.5];
  const peaks = new Uint8Array(500);
  peaks[250] = 255;
  assert.equal(api.waveformPath(peaks, times, 0, 3, 90), "M136 2v36");
  assert.equal(api.waveformPath(peaks, times, 1, 2, 120), "M61 2v36");
  assert.equal(api.waveformPath(peaks, times, 2, 1, 120), "");
  assert.equal(api.waveformPath(peaks.slice(0, 100), times, 0, 3, 90), "");
});

test("subtitle gaps cover the whole clip and default to the selection or two seconds of free time", () => {
  const a = { first: 1, last: 2, text: "开场" };
  const b = { first: 3, last: 3, text: "切镜" };
  const gap = { first: 4, last: 7, text: "" };
  assert.deepEqual(api.subtitleSlots([a, b], 8), [{ first: 0, last: 0, text: "" }, a, b, gap]);
  const times = [0, 0.1, 0.2, 0.4, 0.5, 1, 2.5, 3, 4];
  assert.deepEqual(api.newSubtitle(gap, 4, null, times), { first: 4, last: 5, text: "" });
  assert.deepEqual(api.newSubtitle(gap, 7, null, times), { first: 7, last: 7, text: "" });
  assert.deepEqual(api.newSubtitle(gap, 5, { first: 4, last: 7 }, times), gap);
  assert.deepEqual(api.newSubtitle(gap, 4, null, null), { first: 4, last: 4, text: "" });
});

test("the subtitle row opens an editor without changing video selection, even for a one-frame clip", () => {
  let edited;
  const props = {
    clip: { frames: 1 },
    times: [0, 0.1],
    index: 0,
    range: null,
    editSubtitle: (cue) => {
      edited = cue;
    },
    select: () => assert.fail("editing a subtitle must preserve the video selection"),
  };
  const ui = timeline(props);
  const rail = findRail(ui);
  rail.onPointerDown({
    button: 0,
    isPrimary: true,
    target: { closest: (s) => s === ".film-subtitles" },
  });
  findControl(ui, "添加字幕").onClick({ detail: 0 });
  assert.deepEqual(edited, { first: 0, last: 0, text: "" });
  const cue = { ...edited, text: "画面" };
  const full = timeline({ ...props, subtitles: [cue] });
  assert.equal(findControl(full, "添加字幕"), undefined);
  findControl(full, "编辑字幕 画面").onClick({ detail: 0 });
  assert.deepEqual(
    edited,
    createTimeline(props.clip, props.times, undefined, [cue]).tracks[2].clips[0],
  );
});

test("subtitle drags stop at neighbors and keep at least one frame", () => {
  const cue = { first: 4, last: 7 };
  assert.deepEqual(model.subtitleBounds(cue, "move", -8, 1, 9), { first: 1, last: 4 });
  assert.deepEqual(model.subtitleBounds(cue, "move", 10, 1, 9), { first: 6, last: 9 });
  assert.deepEqual(model.subtitleBounds(cue, "left", 10, 1, 9), { first: 7, last: 7 });
  assert.deepEqual(model.subtitleBounds(cue, "right", -10, 1, 9), { first: 4, last: 4 });
  assert.deepEqual(model.subtitleBounds(cue, "right", 10, 1, 9), { first: 4, last: 9 });
});

test("subtitle style survives text and timing edits, applying to all is one command", () => {
  const data = createTimeline(
    { id: "film", frames: 6 },
    [0, 0.1, 0.3, 0.5, 0.55, 0.6, 1],
    undefined,
    [
      { first: 0, last: 1, text: "甲" },
      { first: 4, last: 5, text: "乙" },
    ],
  );
  const style = {
    ...model.defaultSubtitleStyle,
    font: "serif",
    fontSize: 72,
    color: "#ffaa00",
    strokeWidth: 4,
    position: "top",
    backgroundOpacity: 0,
  };
  let state = timelineHistory(data);
  const run = (change) => {
    state = dispatchTimeline(state, changeSubtitles(state.current, change));
  };
  const cues = () => state.current.tracks[2].clips;
  const target = cues()[0].id;
  run({ target, style });
  run({ cue: cues()[0], next: { first: 2, last: 3, text: "标题" } });
  assert.equal(cues()[0].id, target);
  assert.equal(cues()[0].start, 0.3);
  assert.equal(cues()[0].trimOut, 0.55);
  assert.equal(cues()[0].style, style);
  run({ cue: cues()[0], next: { first: 2, last: 4, text: "重叠" } });
  assert.equal(state.undo.length, 2);
  const before = state.current;
  run({ target: null, style });
  run({ target: null, style });
  assert.equal(state.undo.length, 3);
  state = dispatchTimeline(state, "undo");
  assert.equal(state.current, before);
  assert.equal(cues()[1].style, model.defaultSubtitleStyle);
  state = dispatchTimeline(state, "redo");
  assert.deepEqual(
    JSON.parse(JSON.stringify(cues())).map((c) => c.style),
    [style, style],
  );
  const split = editClip(state.current, "video-film", { type: "split", frame: 3 }).execute();
  const moved = model.moveClip(split, "video-film", 1).execute();
  assert.equal(moved.tracks[2].clips.length, 3);
  assert.ok(moved.tracks[2].clips.every((c) => c.style === style));
});

test("speech maps to actual frame boundaries and skips existing captions on regeneration", () => {
  const times = [0, 0.05, 0.1, 0.19, 0.35, 0.4, 0.55, 0.61];
  const manual = { first: 2, last: 3, text: "保留我" };
  const speech = [
    { start: 0, end: 0.1, text: " 开始 " },
    { start: 0.1, end: 0.35, text: "重叠" },
    { start: 0.35, end: 0.46, text: "中间" },
    { start: 0.46, end: 0.8, text: "片尾" },
    { start: 0.8, end: 0.9, text: "越界" },
  ];
  const { merged, skipped } = api.mergeSpeech([manual], speech, times);
  assert.equal(skipped, 1);
  assert.deepEqual(merged, [
    { first: 0, last: 1, text: "开始" },
    manual,
    { first: 4, last: 5, text: "中间" },
    { first: 6, last: 6, text: "片尾" },
  ]);
  assert.deepEqual(api.mergeSpeech(merged, speech, times), { merged, skipped: 4 });
  assert.deepEqual(api.mergeSpeech([manual], [], times), { merged: [manual], skipped: 0 });
});

test("a saved timeline keeps exact variable frame boundaries, source URLs and legacy edits", () => {
  const clip = { id: "a".repeat(48), frames: 4 };
  const times = [0, 0.05, 0.2, 0.45, 0.5];
  const edits = { 2: "/api/mira/workspace/assets/" + "d".repeat(64) };
  const cue = { first: 1, last: 3, text: "片尾" };
  const timeline = JSON.parse(JSON.stringify(createTimeline(clip, times, edits, [cue])));
  assert.deepEqual(
    timeline.tracks.map((t) => t.type),
    ["video", "audio", "subtitle"],
  );
  const [video, audio, subtitle] = timeline.tracks.map((t) => t.clips[0]);
  for (const item of [video, audio, subtitle]) {
    assert.equal(item.sourceId, clip.id);
    assert.equal(item.sourceUrl, "/api/mira/videos/" + clip.id + "/source");
    assert.equal(item.speed, 1);
    assert.equal(item.volume, 1);
    assert.equal(item.trimOut, 0.5);
  }
  assert.equal(new Set([video.id, audio.id, subtitle.id]).size, 3);
  assert.deepEqual(timeline.tracks[0].source.times, times);
  assert.deepEqual(timeline.tracks[0].source.edits, edits);
  assert.equal(video.duration, 0.5);
  assert.equal(audio.duration, video.duration);
  assert.equal(subtitle.start, 0.05);
  assert.equal(subtitle.duration, 0.45);
  assert.equal(subtitle.text, cue.text);
});

test("subtitle batches and frame changes undo in order, redo exactly, and fork only on edits", () => {
  const times = [0, 0.05, 0.2, 0.45, 0.5];
  const data = createTimeline({ id: "source", frames: 4 }, times);
  let state = timelineHistory(data);
  const run = (action) => {
    state = dispatchTimeline(state, action);
  };
  run("undo");
  run("redo");
  assert.equal(state.current, data);
  const manual = { first: 0, last: 0, text: "开头" };
  run(changeSubtitles(data, { cue: { ...manual, text: "" }, next: manual }));
  const saved = state.current;
  const cue = saved.tracks[2].clips[0];
  const { merged } = api.mergeSpeech(
    [cue],
    [
      { start: 0.05, end: 0.2, text: "中间" },
      { start: 0.2, end: 0.5, text: "结尾" },
    ],
    times,
  );
  run(changeSubtitles(saved, { merged }));
  const batch = state.current;
  assert.equal(batch.tracks[2].clips.length, 3);
  run(changeFrame(batch, 1, "asset"));
  const changed = state.current;
  run("undo");
  assert.equal(state.current, batch);
  run("undo");
  assert.equal(state.current, saved);
  run(changeSubtitles(saved, { cue, next: { ...manual } }));
  assert.equal(state.redo.length, 2);
  run("redo");
  run("redo");
  assert.equal(state.current, changed);
  run("undo");
  run("undo");
  run(changeSubtitles(saved, { cue, next: { first: 1, last: 2, text: "修改" } }));
  const edited = state.current.tracks[2].clips[0];
  assert.equal(edited.id, cue.id);
  assert.equal(edited.start, 0.05);
  assert.equal(edited.trimOut, 0.45);
  assert.equal(state.redo.length, 0);
  run(changeSubtitles(state.current, { cue: edited }));
  assert.deepEqual(state.current.tracks[2].clips, []);
  run("undo");
  assert.equal(state.current.tracks[2].clips[0], edited);
  assert.equal(timelineHistory(data, state).undo.length, 0);
});

test("split a five second source, ripple delete, undo and redo without changing the original", () => {
  const times = Array.from({ length: 151 }, (_, n) => n / 30);
  const source = createTimeline({ id: "movie", frames: 150 }, times, { 75: "asset" }, [
    { first: 0, last: 19, text: "removed" },
    { first: 60, last: 80, text: "crosses" },
    { first: 90, last: 115, text: "later" },
  ]);
  const original = JSON.stringify(source);
  const part = sequenceOf(source.tracks[0]).parts[0];
  const id = part.clip.id;
  assert.equal(canSplit(part, 0), false);
  assert.equal(canSplit(part, 150), false);
  assert.equal(editClip(source, id, { type: "split", frame: 0 }), null);
  let state = dispatchTimeline(
    timelineHistory(source),
    editClip(source, id, { type: "split", frame: 75 }),
  );
  const split = state.current;
  const positions = (track) => track.clips.map((c) => [c.start, c.duration, c.trimIn, c.trimOut]);
  for (const track of split.tracks.slice(0, 2)) {
    assert.deepEqual(positions(track), [
      [0, 2.5, 0, 2.5],
      [2.5, 2.5, 2.5, 5],
    ]);
    assert.notEqual(track.clips[0].id, track.clips[1].id);
  }
  assert.equal(playbackRuns(sequenceOf(split.tracks[0]), null).length, 1);
  assert.equal(editClip(split, id, { type: "split", frame: 80 }), null);
  state = dispatchTimeline(state, editClip(split, id, { type: "delete" }));
  const saved = JSON.parse(JSON.stringify(state.current));
  const seq = sequenceOf(saved.tracks[0]);
  assert.deepEqual(positions(saved.tracks[0]), [[0, 2.5, 2.5, 5]]);
  assert.deepEqual(positions(saved.tracks[1]), positions(saved.tracks[0]));
  assert.equal(seq.sourceFrames[0], 75);
  assert.equal(seq.media.edits[seq.sourceFrames[0]], "asset");
  assert.equal(seq.times.at(-1), 2.5);
  assert.deepEqual(
    saved.tracks[2].clips.map((c) => [c.text, c.first, c.last, c.start]),
    [
      ["crosses", 0, 5, 0],
      ["later", 15, 40, 0.5],
    ],
  );
  state = dispatchTimeline(state, "undo");
  assert.equal(state.current, split);
  state = dispatchTimeline(state, "redo");
  assert.deepEqual(state.current, saved);
  state = dispatchTimeline(dispatchTimeline(state, "undo"), "undo");
  assert.equal(JSON.stringify(state.current), original);
});

test("both trim edges snap to real frame boundaries, respect 100 ms and allow re-extension", () => {
  const times = [0, 0.04, 0.09, 0.15, 0.2, 0.33, 0.4, 0.42];
  const timeline = createTimeline({ id: "variable", frames: 7 }, times);
  const part = sequenceOf(timeline.tracks[0]).parts[0];
  const id = part.clip.id;
  const trim = (data, edge, frame) => editClip(data, id, { type: "trim", edge, frame });
  assert.equal(trimPoint(times, part, "left", 2), 4);
  assert.equal(trimPoint(times, part, "right", -1), 3);
  assert.equal(trim(timeline, "left", -2), null);
  assert.equal(trim(timeline, "right", 12), null);
  const cut = trim(timeline, "left", 10);
  const trimmed = cut.execute();
  assert.equal(trimmed.tracks[0].clips[0].trimIn, 0.2);
  assert.equal(cut.undo(), timeline);
  assert.deepEqual(sequenceOf(trimmed.tracks[0]).sourceFrames, [4, 5, 6]);
  const end = trim(trimmed, "right", -1).execute();
  assert.equal(end.tracks[0].clips[0].trimOut, 0.33);
  assert.equal(end.tracks[0].clips[0].duration, 0.13);
  const extended = trim(trim(end, "right", 100).execute(), "left", -100).execute();
  assert.deepEqual(extended, timeline);
});

test("clip and track volumes stay independent, restore after mute, and follow split clips through history", () => {
  const data = createTimeline({ id: "sound", frames: 4 }, [0, 0.25, 0.5, 0.75, 1]);
  const id = data.tracks[0].clips[0].id;
  let state = timelineHistory(data);
  const run = (action) => {
    state = dispatchTimeline(state, action);
  };
  const set = (id, level) => run(model.changeVolume(state.current, id, level));
  for (const invalid of [NaN, -1, 2.01, 1]) set(id, invalid);
  set("missing", 0.25);
  assert.equal(state.undo.length, 0);
  set(id, 1.75);
  set(null, 0.4);
  run(editClip(state.current, id, { type: "split", frame: 2 }));
  const second = state.current.tracks[0].clips[1].id;
  set(second, "mute");
  for (const track of state.current.tracks.slice(0, 2)) {
    assert.deepEqual(
      track.clips.map((c) => c.volume),
      [1.75, 0],
    );
  }
  assert.equal(state.current.tracks[1].volume, 0.4);
  run("undo");
  assert.equal(model.clipVolume(state.current, 1), 1.75);
  run("redo");
  set(null, "mute");
  assert.equal(state.current.tracks[1].volume, 0);
  run(model.moveClip(state.current, second, 0));
  state = timelineHistory(JSON.parse(JSON.stringify(state.current)));
  set(second, "mute");
  assert.equal(model.clipVolume(state.current, 0), 1.75);
  set(null, "mute");
  assert.equal(state.current.tracks[1].volume, 0.4);
  assert.equal(data.tracks[0].clips[0].volume, 1);
  assert.equal(data.tracks[1].volume, 1);
});

test("a removed middle section is skipped in playback, waveform and generated captions", () => {
  const times = Array.from({ length: 11 }, (_, n) => n / 10);
  const original = createTimeline({ id: "movie", frames: 10 }, times);
  const split = editClip(original, "video-movie", { type: "split", frame: 6 }).execute();
  const cut = editClip(split, "video-movie", { type: "trim", edge: "right", frame: 3 }).execute();
  const seq = sequenceOf(cut.tracks[0]);
  assert.equal(cut.tracks[0].clips[1].start, 0.3);
  assert.deepEqual(seq.sourceFrames, [0, 1, 2, 6, 7, 8, 9]);
  assert.deepEqual(playbackRuns(seq, { first: 1, last: 4 }), [
    { first: 1, last: 2, from: 1, to: 3 },
    { first: 3, last: 4, from: 6, to: 8 },
  ]);
  const peaks = new Uint8Array(1000);
  peaks.fill(255, 600, 700);
  assert.equal(
    api.waveformPath(peaks, times, 3, 1, 90, seq.sourceFrames),
    api.waveformPath(peaks, times, 6, 1, 90),
  );
  const speech = [
    { start: 0.4, end: 0.5, text: "skip" },
    { start: 0.6, end: 0.7, text: "keep" },
  ];
  const runs = playbackRuns(seq, null).map((run) => ({
    start: times[run.from],
    end: times[run.to],
    offset: seq.times[run.first],
  }));
  const { merged } = api.mergeSpeech([], speech, seq.times, runs);
  assert.deepEqual(merged, [{ first: 3, last: 3, text: "keep" }]);
  assert.equal(changeSubtitles(cut, { merged }).execute().tracks[2].clips[0].start, 0.3);
});

test("single-clip saved drafts can be emptied, reloaded, and restored", () => {
  const data = createTimeline({ id: "movie", frames: 2 }, [0, 0.1, 0.2]);
  const video = data.tracks[0];
  Object.assign(video.clips[0], video.source);
  delete video.source;
  const empty = editClip(data, "video-movie", { type: "delete" }).execute();
  assert.deepEqual(
    empty.tracks.map((t) => t.clips.length),
    [0, 0, 0],
  );
  const restored = model.restoreSource(JSON.parse(JSON.stringify(empty))).execute();
  assert.deepEqual(sequenceOf(restored.tracks[0]).sourceFrames, [0, 1]);
});

test("a shared board appends and reorders different frame rates with linked audio and captions", () => {
  const a = createTimeline({ id: "a", frames: 3 }, [0, 0.1, 0.2, 0.5], undefined, [
    { first: 1, last: 2, text: "A" },
  ]);
  const b = createTimeline({ id: "b", frames: 2 }, [0, 0.5, 1.5], undefined, [
    { first: 0, last: 1, text: "B" },
  ]);
  const c = createTimeline({ id: "c", frames: 4 }, [0, 0.25, 0.5, 0.75, 1], undefined, [
    { first: 2, last: 2, text: "C" },
  ]);
  const original = JSON.stringify([a, b, c]);
  let state = timelineHistory(model.emptyTimeline(a));
  const run = (action) => {
    state = dispatchTimeline(state, action);
  };
  for (const data of [a, b, c])
    run(model.appendTimeline(state.current, data, data.tracks[0].source.sourceId));
  const before = state.current;
  const id = before.tracks[0].clips[2].id;
  run(model.moveClip(before, id, 0));
  const saved = JSON.parse(JSON.stringify(state.current));
  for (const track of saved.tracks.slice(0, 2)) {
    assert.deepEqual(
      track.clips.map((c) => [c.sourceId, c.start, c.duration]),
      [
        ["c", 0, 1],
        ["a", 1, 0.5],
        ["b", 1.5, 1.5],
      ],
    );
  }
  assert.deepEqual(
    saved.tracks[2].clips.map((c) => [c.text, c.first, c.last, c.start]),
    [
      ["C", 2, 2, 0.5],
      ["A", 5, 6, 1.1],
      ["B", 7, 8, 1.5],
    ],
  );
  const seq = sequenceOf(saved.tracks[0]);
  assert.deepEqual(seq.times, [0, 0.25, 0.5, 0.75, 1, 1.1, 1.2, 1.5, 2, 3]);
  assert.deepEqual(seq.sourceFrames, [0, 1, 2, 3, 0, 1, 2, 0, 1]);
  assert.deepEqual(
    playbackRuns(seq, null).map((r) => seq.parts[seq.frameParts[r.first]].media.sourceId),
    ["c", "a", "b"],
  );
  assert.equal(model.moveClip(saved, id, 0), null);
  assert.equal(model.moveClip(saved, id, 3), null);
  run("undo");
  assert.equal(state.current, before);
  run("undo");
  assert.equal(state.current.tracks[0].clips.length, 2);
  run("redo");
  run("redo");
  assert.deepEqual(JSON.parse(JSON.stringify(state.current)), saved);
  for (let i = 0; i < 4; i++) run("undo");
  assert.equal(state.current.tracks[0].clips.length, 0);
  assert.equal(state.undo.length, 0);
  assert.equal(JSON.stringify([a, b, c]), original);
});

test("dragging across clip midpoints commits one reorder on release and none on cancellation", () => {
  const clip = { id: "a", frames: 2 };
  const times = [0, 0.5, 1];
  const input = createTimeline(clip, times);
  const pair = model.appendTimeline(input, input, "B").execute();
  const data = model.appendTimeline(pair, input, "C").execute();
  const moves = [];
  const ui = timeline({
    clip,
    times,
    index: 0,
    range: null,
    timeline: data,
    sequence: sequenceOf(data.tracks[0]),
    moveClip: (id, to) => moves.push([id, to]),
  });
  const element = ui.props.children[1];
  const bar = element.type(element.props);
  const currentTarget = {
    closest: () => ({ getBoundingClientRect: () => ({ left: 10, width: 300 }) }),
    setPointerCapture() {},
  };
  const pointer = (clientX) => ({
    button: 0,
    isPrimary: true,
    pointerId: 1,
    currentTarget,
    clientX,
  });
  const first = findControl(bar, "片段 1");
  first.onPointerDown(pointer(60));
  first.onPointerMove(pointer(170));
  first.onPointerMove(pointer(280));
  assert.deepEqual(moves, []);
  first.onPointerUp({ ...pointer(280), type: "pointerup" });
  first.onLostPointerCapture({ ...pointer(280), type: "lostpointercapture" });
  const last = findControl(bar, "片段 3");
  last.onPointerDown(pointer(270));
  last.onPointerMove(pointer(30));
  last.onPointerCancel({ ...pointer(30), type: "pointercancel" });
  assert.deepEqual(moves, [["video-a", 2]]);
});

test("trimming and splitting shared clips use each node's source boundaries and edits", () => {
  const times = [0, 0.25, 0.5, 0.75, 1];
  const source = createTimeline({ id: "same", frames: 4 }, times, { 2: "first" });
  const copy = createTimeline({ id: "same", frames: 4 }, times, { 2: "second" });
  const a = editClip(source, "video-same", { type: "trim", edge: "right", frame: 2 }).execute();
  const b = editClip(copy, "video-same", { type: "trim", edge: "left", frame: 2 }).execute();
  const first = model.appendTimeline(model.emptyTimeline(a), a, "one").execute();
  const both = model.appendTimeline(first, b, "two").execute();
  const [left, right] = both.tracks[0].clips;
  assert.notEqual(left.id, right.id);
  assert.equal(playbackRuns(sequenceOf(both.tracks[0]), null).length, 2);
  const changed = changeFrame(both, 2, undefined, right.sourceKey).execute();
  const [start, end] = sequenceOf(changed.tracks[0]).parts;
  assert.equal(start.media.edits[2], "first");
  assert.equal(end.media.edits, undefined);
  const split = editClip(changed, right.id, { type: "split", frame: 3 }).execute();
  const trimmed = editClip(split, right.id, { type: "trim", edge: "left", frame: 1 }).execute();
  assert.deepEqual(
    trimmed.tracks[0].clips.map((c) => [c.start, c.trimIn, c.trimOut]),
    [
      [0, 0, 0.5],
      [0.5, 0.25, 0.75],
      [1, 0.75, 1],
    ],
  );
  const deleted = editClip(trimmed, left.id, { type: "delete" }).execute();
  assert.deepEqual(sequenceOf(deleted.tracks[0]).times, [0, 0.25, 0.5, 0.75]);
  assert.equal(playbackRuns(sequenceOf(deleted.tracks[0]), null).length, 1);
});

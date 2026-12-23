import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import * as baseSelect from "@base-ui/react/select";
import * as selectOptions from "../app/kelo/select-options.ts";
import { renderToStaticMarkup } from "react-dom/server";
import * as workflow from "../app/workflow.ts";
import * as timeline from "../app/video/timeline-model.ts";
import * as api from "../app/video/video-api.ts";
import * as videoJobs from "../app/video/video-jobs.ts";
import * as models from "../app/models.ts";
import * as levels from "../app/image-levels.ts";

// Render the actual canvas tree with synthetic nodes and no browser or API requests.
const deps = {
  react: React,
  "react/jsx-runtime": jsx,
  "@base-ui/react/select": baseSelect,
  "./select-options": selectOptions,
  "./select.module.css": { default: {} },
  "react-dom": { createPortal: (child) => child },
  "next/image": { default: () => null },
  "lucide-react": new Proxy({}, { get: () => () => null }),
  "./workflow": workflow,
  "./image-levels": levels,
  "../workflow": workflow,
  "./video-api": api,
  "./video-jobs": videoJobs,
  "./timeline-model": timeline,
  "./video/video-api": api,
  "../models": models,
};
function component(path, extension = ".tsx") {
  const file = new URL("../app/" + path + extension, import.meta.url);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const mod = {};
  new Function("exports", "require", code)(mod, (name) => deps[name]);
  return mod;
}
deps["./video/timeline"] = deps["./timeline"] = component("video/timeline");
deps["./charge-wave"] = component("charge-wave", ".ts");
deps["./generation-charge"] = deps["../generation-charge"] = component("generation-charge");
deps["./canvas-image"] = component("canvas-image");
deps["../kelo/select"] = component("kelo/select");
deps["./use-video-choice"] = component("video/use-video-choice", ".ts");
deps["./subtitle-editor"] = component("video/subtitle-editor");
deps["./video/frame-editor"] = component("video/frame-editor");
const { Canvas } = component("canvas");
const clip = { id: "a".repeat(48), created: 1, name: "sample", status: "unknown" };
const board = workflow.newBoard(workflow.videoDraft(clip));
const render = (board, props = {}) =>
  renderToStaticMarkup(
    React.createElement(
      Canvas,
      {
        board,
        images: new Map(),
        activeRatio: "16:9",
        errors: {},
        ...props,
      },
      "image-composer",
    ),
  );

test("a cleared board restores without an editor and can accept a new video", () => {
  const empty = JSON.parse(JSON.stringify(workflow.removeNode(board, board.active)));
  const html = render(empty);
  assert.doesNotMatch(
    html,
    /data-node=|node-editor|node-actions|back-node|clip-panel|image-composer|NaN/,
  );
  assert.match(html, /添加图片/);
  assert.match(html, /添加视频/);
  const next = workflow.insertNode(empty, workflow.videoDraft(clip));
  assert.equal(workflow.nodeName(workflow.current(next)), "视频 01");
  assert.match(render(next), /data-node="2"/);
});

test("opening a saved board leaves its remembered image or video unselected", () => {
  const images = workflow.insertNode(workflow.newBoard(), {
    ...workflow.initial,
    reference: "image.png",
  });
  const video = workflow.insertNode(images, workflow.videoDraft({ ...clip, status: "completed" }));
  for (const saved of [images, video, board]) {
    const html = render(saved);
    assert.doesNotMatch(html, /node chosen|role="toolbar"|receipt-notice/);
    assert.match(html, /class="(?:node-editor|clip-panel)" inert=""/);
    assert.match(render(saved, { editOnEnter: true }), /node chosen/);
  }
});

test("an unconfirmed video keeps its original prompt below the node and a separate notification", () => {
  for (const status of ["unknown", "submitting"]) {
    const task = workflow.videoDraft({ ...clip, status }, "海边的灯塔\n镜头慢慢拉远");
    const html = render(workflow.insertNode(board, task), { editOnEnter: true });
    assert.match(html, /class="node-editor"/);
    assert.match(
      html,
      /<textarea[^>]*aria-label="视频原文"[^>]*readOnly[^>]*>海边的灯塔\n镜头慢慢拉远<\/textarea>/i,
    );
    assert.match(html, /aria-label="收起原文"/);
    assert.equal(html.match(/未收到任务回执/g)?.length, 1);
    assert.match(
      html,
      /<strong>未收到任务回执<\/strong><p>请核对商家记录，避免重复付款提交。<\/p>/,
    );
    assert.match(html, /aria-label="关闭视频任务通知"/);
    assert.doesNotMatch(html, /node-badge|clip-panel|video-dock|重新查询|查看详情/);
  }
  const diagnosed = workflow.videoDraft({ ...clip, receipt: { message: "HTTP 403" } });
  assert.equal(render(workflow.newBoard(diagnosed)), render(board));
  assert.doesNotMatch(render(board), /查看详情|本地编号|HTTP 403|<details/);
  assert.match(render(board, { unsaved: true }), /无法保存画布/);
});

test("a restored failed video shows only the selected node's prompt", () => {
  const first = workflow.newBoard(workflow.videoDraft(clip, "第一段原文"));
  const second = workflow.insertNode(
    first,
    workflow.videoDraft({ ...clip, status: "failed" }, "第二段原文"),
  );
  const restored = JSON.parse(JSON.stringify(second));
  const html = render(restored);
  assert.match(html, /第二段原文/);
  assert.doesNotMatch(html, /第一段原文|receipt-notice|image-composer/);
  const selected = render({ ...restored, active: first.active });
  assert.match(selected, /第一段原文/);
  assert.doesNotMatch(selected, /第二段原文/);
});

test("a saved composition only supplies frames when explicitly opened", () => {
  const first = timeline.createTimeline({ id: clip.id, frames: 2 }, [0, 1, 2]);
  const empty = timeline.emptyTimeline(first);
  const saved = timeline.appendTimeline(empty, first, "视频 01").execute();
  const video = { ...clip, id: "b".repeat(48), status: "completed", frames: 3 };
  const draft = {
    ...workflow.videoDraft(video),
    timeline: timeline.createTimeline(video, [0, 1, 2, 3]),
  };
  const second = workflow.insertNode(board, draft);
  assert.doesNotMatch(
    render({ ...second, timeline: saved }, { editOnEnter: true }),
    /data-timeline=/,
  );

  const editor = (boardTimeline, sharedOpen) =>
    renderToStaticMarkup(
      React.createElement(deps["./video/frame-editor"].VideoNode, {
        clip: video,
        label: "视频 02",
        draft,
        boardTimeline,
        sharedOpen,
        focused: true,
        tools: {},
        dock: {},
        sharedCache: { current: { sheets: new Map(), peaks: new Map() } },
        timelineExport: { resolution: "1080p", fps: 30 },
      }),
    );
  for (const previous of [saved, empty]) {
    const local = editor(previous, false);
    assert.match(local, /视频 02 逐帧缩略图/);
    assert.match(local, /00:03\.000/);
    assert.doesNotMatch(local, /视频 01|时间轴为空/);
  }
  const shared = editor(saved, true);
  assert.match(shared, /aria-label="导出分辨率"/);
  assert.match(shared, /aria-label="导出帧率"/);
  assert.doesNotMatch(shared, /<select\b/);
  assert.match(shared, /画布时间轴 逐帧缩略图/);
  assert.match(shared, /视频 01 · 00:02\.000/);
  assert.match(shared, /返回视频 02/);
});

test("pending videos share the charging mask, with no invented progress or visible label", () => {
  const node = (status) =>
    renderToStaticMarkup(
      React.createElement(deps["./video/frame-editor"].VideoNode, {
        clip: { ...clip, status, progress: status === "in_progress" ? 58 : undefined },
        dock: {},
      }),
    );
  for (const [status, label] of [
    ["queued", "视频排队中"],
    ["in_progress", "视频生成中"],
  ]) {
    const html = node(status);
    assert.match(html, new RegExp(`<progress aria-label="${label}"`));
    if (status === "queued") assert.doesNotMatch(html, /<progress[^>]* value=/);
    else assert.match(html, /value="58".*translateY\(42%\)/);
    assert.doesNotMatch(html, /node-badge|video-status|>视频生成中<|>视频排队中</);
  }
  assert.match(node("failed"), /video-status/);
  assert.doesNotMatch(node("failed"), /generation-charge/);
});

test("video bounds follow the decoded size even when the editor ratio differs", () => {
  for (const [width, height] of [
    [1280, 720],
    [720, 1280],
    [320, 182],
  ]) {
    const video = workflow.videoDraft({ ...clip, status: "completed", frames: 48, width, height });
    const html = render(workflow.newBoard(video), { activeRatio: "1:1" });
    const box = workflow.nodeBounds({ x: 0, y: 0 }, width + ":" + height);
    assert.ok(html.includes(`width:${box.width}px;height:${box.height}px`));
  }
});

test("completed video cards show their names without dimensions or frame badges", () => {
  const video = (width, height) =>
    workflow.videoDraft({ ...clip, status: "completed", frames: 48, width, height });
  const pair = workflow.insertNode(workflow.newBoard(video(864, 480)), video(2520, 1440));
  const html = render(pair, { activeRatio: "2520:1440" });
  assert.match(html, /视频 01/);
  assert.match(html, /视频 02/);
  assert.doesNotMatch(html, /864:480|2520:1440|node-badge|第 1 帧/);
});

test("unselected receipt warnings do not replace the image editor or other video controls", () => {
  const mixed = render(workflow.insertNode(board, workflow.initial));
  assert.match(mixed, /image-composer/);
  assert.doesNotMatch(mixed, /receipt-notice/);
  for (const status of ["completed", "failed", "queued", "in_progress"]) {
    const video = workflow.videoDraft({ ...clip, status, frames: 48, width: 960, height: 540 });
    const html = render(workflow.insertNode(board, video));
    assert.match(html, /video-dock/);
    assert.doesNotMatch(html, /receipt-notice/);
  }
});

test("images offer both hover actions and the selected image keeps its toolbar shortcut", () => {
  const draft = { ...workflow.initial, reference: "photo.png" };
  const pair = workflow.insertNode(workflow.newBoard(draft), workflow.initial, 1);
  const html = render({ ...pair, active: 1 }, { editOnEnter: true });
  assert.match(html, /data-link="draft"/);
  assert.match(html, /class="node-add upstream" aria-label="为图片 02选择上游参考图"/);
  assert.match(html, /class="node-add downstream" aria-label="从图片 01新建下游节点"/);
  assert.doesNotMatch(render(board), /node-add/);
  assert.match(html, /role="toolbar".*aria-label="新建下游节点"/);
  assert.equal(html.match(/aria-label="新建下游节点"/g)?.length, 1);
  assert.doesNotMatch(render(pair), /aria-label="新建下游节点"/);
});

test("only a running linked image draws current and each node charges independently", () => {
  const pair = workflow.insertNode(workflow.newBoard(), workflow.initial, 1);
  const jobs = new Map([
    [1, { node: 1, total: 4, started: 4, completed: 2, progress: 62 }],
    [2, { node: 2, total: 8, started: 0, completed: 0 }],
  ]);
  const html = render(pair, { jobs });
  assert.match(html, /<progress aria-label="图片生成中" value="62"/);
  assert.match(html, /<progress aria-label="等待生成"/);
  assert.equal(html.match(/class="generation-charge"/g)?.length, 2);
  assert.equal(html.match(/class="charge-wire"/g)?.length, 1);
  assert.doesNotMatch(render(pair), /charge-wire|generation-charge/);
  assert.doesNotMatch(html, />(生成中|已完成|等待生成|取消)|空白图片节点/);
  assert.match(html, /取消图片 01任务/);
  assert.match(html, /取消图片 02任务/);
});

test("editing a completed node preserves its solid origin and charges only the submitted link", () => {
  let graph = workflow.appendResult(workflow.newBoard(), 1, "first");
  graph = workflow.insertNode(graph, workflow.initial, 1);
  graph = workflow.appendResult(graph, 2, "output");
  graph = workflow.updateDraft(graph, 2, { reference: "", prompt: "edited" });
  const images = new Map([
    ["first", { id: "first", src: "a" }],
    ["output", { id: "output", src: "b" }],
  ]);
  const html = render(graph, { images });
  assert.match(html, /data-link="origin"/);
  assert.match(html, /生成来源 图片 01 · 第 1 版/);
  assert.doesNotMatch(html, /data-link="draft"/);
  graph = workflow.connect(workflow.insertNode(graph, workflow.initial), 3, 2);
  const linked = render(graph, { images });
  assert.match(linked, /data-link="origin"/);
  assert.match(linked, /data-link="draft"/);
  const pending = render(graph, {
    images,
    jobs: new Map([[2, { node: 2, started: 1, source: 3 }]]),
  });
  assert.match(pending, /data-link="origin"/);
  assert.equal(pending.match(/class="charge-wire"/g)?.length, 1);
  const textOnly = render(graph, {
    images,
    jobs: new Map([[2, { node: 2, started: 1, source: null }]]),
  });
  assert.doesNotMatch(textOnly, /charge-wire/);
  assert.match(textOnly, /data-link="origin"/);
});

test("eight video submissions start before receipts return and are matched in reverse order", async (t) => {
  const { useVideoJobs } = component("video/use-video-jobs", ".ts");
  const waiting = [],
    drafts = [],
    updates = new Map();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/mira/videos");
    assert.equal(options.method, "POST");
    return new Promise((resolve) => waiting.push(resolve));
  });
  let jobs;
  function Studio() {
    jobs = useVideoJobs([], (id, clip) => updates.set(id, clip));
    return null;
  }
  renderToStaticMarkup(React.createElement(Studio));
  function submit(n) {
    return jobs.submit(
      { provider: "mock", model: "video" },
      { prompt: "p" + n, ratio: "16:9" },
      (draft) => drafts.push(draft),
    );
  }
  for (let i = 0; i < 8; i++) assert.equal(submit(i), "");
  assert.match(submit(8), /8/);
  assert.equal(waiting.length, 8);
  assert.equal(drafts.length, 8);
  for (let i = 7; i >= 0; i--) {
    assert.equal(drafts[i].video.status, "submitting");
    waiting[i](Response.json({ ...clip, id: String(i).repeat(48), status: "queued" }));
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(updates.size, 8);
  for (const [i, draft] of drafts.entries()) {
    assert.equal(draft.prompt, "p" + i);
    assert.equal(updates.get(draft.video.id).id, String(i).repeat(48));
  }
});

test("the charge mask shows progress without a separate gauge or visible text", () => {
  const charge = (props) =>
    renderToStaticMarkup(
      React.createElement(deps["./generation-charge"].GenerationCharge, {
        label: "图片生成中",
        ...props,
      }),
    );
  const estimate = charge({ estimatedProgress: 75 });
  assert.match(estimate, /data-estimating="true"/);
  assert.match(estimate, /translateY\(25%\)/);
  assert.doesNotMatch(estimate, /<progress[^>]* value=/);
  const pending = charge({ progress: 100 });
  assert.match(pending, /translateY\(1%\)/);
  const done = charge({ finishing: true });
  assert.match(done, /translateY\(0%\)/);
  for (const frame of [charge({}), estimate, pending, done]) {
    assert.match(frame, /<canvas class="charge-wave" aria-hidden="true"/);
    assert.doesNotMatch(frame, /charge-gauge|charge-cells|<svg/);
    assert.equal(frame.replace(/<[^>]+>/g, ""), "");
  }
});

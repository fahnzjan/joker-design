import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as workflow from "../app/workflow.ts";
import * as timeline from "../app/video/timeline-model.ts";
import * as api from "../app/video/video-api.ts";
import * as models from "../app/models.ts";
import * as levels from "../app/image-levels.ts";

// Render the actual canvas tree with synthetic nodes and no browser or API requests.
const deps = {
  react: React,
  "react/jsx-runtime": jsx,
  "react-dom": { createPortal: (child) => child },
  "next/image": { default: () => null },
  "lucide-react": new Proxy({}, { get: () => () => null }),
  "./workflow": workflow,
  "./image-levels": levels,
  "../workflow": workflow,
  "./video-api": api,
  "./timeline-model": timeline,
  "./video/video-api": api,
  "../models": models,
};
function component(path) {
  const file = new URL("../app/" + path + ".tsx", import.meta.url);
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
deps["./canvas-image"] = component("canvas-image");
deps["./video-progress"] = component("video/video-progress");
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

test("an unconfirmed video keeps its original prompt below the node and a separate notification", () => {
  for (const status of ["unknown", "submitting"]) {
    const task = workflow.videoDraft({ ...clip, status }, "海边的灯塔\n镜头慢慢拉远");
    const html = render(workflow.insertNode(board, task));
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

test("pending videos show an animated projector with an accessible status and no visible badge", () => {
  const node = (status) =>
    renderToStaticMarkup(
      React.createElement(deps["./video/frame-editor"].VideoNode, {
        clip: { ...clip, status },
        dock: {},
      }),
    );
  for (const [status, label] of [
    ["queued", "视频排队中"],
    ["in_progress", "视频生成中"],
  ]) {
    const html = node(status);
    assert.match(html, new RegExp(`role="status" aria-label="${label}"`));
    assert.match(html, status === "queued" ? /projector-rest/ : /projector-active/);
    assert.doesNotMatch(html, /node-badge|video-status|>视频生成中<|>视频排队中</);
  }
  assert.match(node("failed"), /video-status/);
  assert.doesNotMatch(node("failed"), /video-progress/);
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

import assert from "node:assert/strict";
import test from "node:test";
import {
  appendResult,
  arrangeNodes,
  connect,
  connectionPath,
  current,
  draftOrigin,
  frame,
  generationDraft,
  initial,
  insertNode,
  newBoard,
  nodeName,
  nodeHeight,
  nodeBounds,
  nodeSources,
  nodeWidth,
  removeNode,
  removeResult,
  resolvedDraft,
  resultOrigin,
  updateDraft,
  updateNode,
} from "../app/workflow.ts";

const images = new Map([
  ["v1", { src: "one" }],
  ["v2", { src: "two" }],
]);

test("presets only change the submitted prompt and preserve the reference and editor", () => {
  const preset = {
    id: "test",
    name: "油画风",
    prompt: "oil painting",
    description: "保留画面构图",
    mode: "replace",
  };
  const empty = Object.freeze({ ...initial, reference: "pasted image" });
  const typed = Object.freeze({ ...empty, prompt: "海边" });
  const append = { ...preset, mode: "append" };

  assert.deepEqual(generationDraft(empty, preset), { ...empty, prompt: "oil painting" });
  assert.deepEqual(generationDraft(empty, append), { ...empty, prompt: "oil painting" });
  assert.deepEqual(generationDraft(typed, preset), { ...typed, prompt: "oil painting" });
  assert.deepEqual(generationDraft(typed, append), { ...typed, prompt: "海边，oil painting" });
  assert.equal(generationDraft(typed).prompt, "海边");
});

test("a linked draft follows selected results until the user replaces its reference", () => {
  let board = newBoard({ ...initial, reference: "uploaded" });
  board = insertNode(board, initial, 1);
  assert.equal(resolvedDraft(board, images).reference, "uploaded");
  board = appendResult(appendResult(board, 1, "v1"), 1, "v2");
  assert.equal(board.active, 2);
  assert.deepEqual(current(board).results, []);
  assert.equal(resolvedDraft(board, images).reference, "two");
  board = updateNode(board, 1, (n) => ({ ...n, output: 0 }));
  board = updateDraft(board, 2, { prompt: "crop" });
  assert.equal(resolvedDraft(board, images).reference, "one");
  board = updateDraft(board, 2, { reference: "local" });
  assert.equal(current(board).source, undefined);
  assert.equal(resolvedDraft(board, images).reference, "local");
});

test("a generated version follows the submitted parent even when both drafts change during the job", () => {
  let board = appendResult(newBoard(), 1, "v1");
  board = insertNode(board, initial, 1);
  const submitted = draftOrigin(board, current(board));
  board = appendResult(board, 1, "v2");
  board = updateDraft(board, 2, { prompt: "revision", reference: "replacement", ratio: "3:2" });
  board = appendResult(board, 2, "child", submitted);
  board = updateDraft(board, 2, { model: "updated", reference: "", count: 4 });
  board = JSON.parse(JSON.stringify(board));
  assert.equal(resolvedDraft(board, images).reference, "");
  assert.deepEqual(resultOrigin(current(board)), { node: 1, result: "v1" });
  assert.equal(connect(board, 2, 1), board);
  const arranged = arrangeNodes(board, 800, 600);
  assert.ok(current(arranged).x > arranged.nodes[0].x);
});

test("relinking a legacy result preserves its source per version and cleans up removed nodes", () => {
  let board = insertNode(newBoard(), initial, 1, "legacy");
  board = insertNode(board, { ...initial, reference: "third" });
  board = connect(board, 3, 2);
  assert.equal(resultOrigin(current(board)).node, 1);
  assert.equal(resolvedDraft(board, images).reference, "third");
  board = appendResult(board, 2, "new");
  assert.equal(resultOrigin(current(board)).node, 3);
  board = updateDraft(board, 2, { reference: "" });
  board = appendResult(board, 2, "independent");
  assert.equal(resultOrigin(current(board)), null);
  board = connect(board, 1, 2);
  assert.equal(resultOrigin(current(board)), null);
  board = updateNode(board, 2, (node) => ({ ...node, output: 1 }));
  assert.equal(resultOrigin(current(board)).node, 3);
  board = removeNode(board, 3);
  assert.equal(resultOrigin(current(board)), null);
  board = removeResult(board, "new");
  assert.ok(!("new" in current(board).origins));
  board = updateNode(board, 2, (node) => ({ ...node, output: 0 }));
  assert.equal(resultOrigin(current(board)).node, 1);
});

test("connecting replaces the old reference and prevents self-links, cycles and dangling links", () => {
  let board = insertNode(newBoard(initial), initial, 1);
  board = insertNode(board, { ...initial, reference: "old" });
  board = connect(board, 2, 3);
  assert.equal(current(board).draft.reference, "");
  assert.equal(current(board).source, 2);
  for (const [from, to] of [
    [1, 1],
    [3, 1],
    [3, 2],
    [42, 3],
    [2, 42],
  ])
    assert.equal(connect(board, from, to), board);
});

test("copy places an independent draft below its original without copying generated results", () => {
  let board = insertNode(newBoard(), { ...initial, prompt: "test", count: 3 }, 1, "v1");
  const original = current(board);
  board = insertNode(board, { ...original.draft }, original.source, undefined, true);
  assert.equal(current(board).source, 1);
  assert.equal(current(board).x, original.x);
  assert.ok(current(board).y >= original.y + nodeHeight);
  assert.deepEqual(current(board).results, []);
  board = updateDraft(board, board.active, { count: 1 });
  assert.equal(board.nodes[1].draft.count, 3);
});

test("deleting works keeps the selected version if possible, then falls back safely", () => {
  let board = appendResult(appendResult(newBoard(), 1, "v1"), 1, "v2");
  board = removeResult(board, "v1");
  assert.equal(current(board).output, 0);
  assert.deepEqual(current(board).results, ["v2"]);
  board = insertNode(board, initial, 1);
  board = removeResult(board, "v2");
  assert.equal(resolvedDraft(board, images).reference, "");
  assert.equal(current(board).source, 1);
});

test("deleting the last node keeps the board empty until the next explicit insert", () => {
  const board = removeNode(insertNode(newBoard(), initial, 1), 1);
  assert.equal(current(board).source, undefined);
  const empty = removeNode(board, 2);
  assert.deepEqual(empty, { nodes: [], active: 0, next: 3 });
  assert.equal(current(empty), undefined);
  assert.deepEqual(resolvedDraft(empty, images), initial);
  assert.deepEqual(frame(empty.nodes, 800, 600), { x: 0, y: 0, zoom: 1 });
  const next = insertNode(empty, initial, undefined, "v1");
  assert.equal(current(next).id, 3);
  assert.equal(nodeName(current(next)), "图片 01");
  assert.deepEqual(current(next).results, ["v1"]);
  assert.equal(next.next, 4);
});

test("arranging preserves node content, groups branches and fits a mixed board", () => {
  let board = newBoard();
  for (const source of [1, 1, 2, 2, undefined]) board = insertNode(board, initial, source, "v1");
  board = insertNode(board, { ...initial, video: { id: "test" } });
  board.nodes.forEach((node) => {
    node.x = 30;
    node.y = -20;
  });
  for (const [width, height] of [
    [1350, 780],
    [360, 670],
  ]) {
    const result = arrangeNodes(board, width, height);
    assert.deepEqual(
      result.nodes.map((n) => ({ ...n, x: 30, y: -20 })),
      board.nodes,
    );
    assert.equal(result.active, board.active);
    assert.equal(arrangeNodes(result, width, height), result);
    const view = frame(result.nodes, width, height);
    for (const node of result.nodes) {
      if (node.source) assert.ok(node.x > result.nodes.find((n) => n.id === node.source).x);
      for (const other of result.nodes) {
        if (node !== other)
          assert.ok(
            Math.abs(node.x - other.x) > nodeWidth || Math.abs(node.y - other.y) > nodeHeight,
          );
      }
      assert.ok(
        view.x + node.x * view.zoom >= 0 && view.x + (node.x + nodeWidth) * view.zoom <= width,
      );
      assert.ok(
        view.y + node.y * view.zoom >= 0 && view.y + (node.y + nodeHeight) * view.zoom <= height,
      );
    }
  }
});

test("arranging uses measured sizes, manual sibling order and the selected world position", () => {
  let board = newBoard();
  board = insertNode(board, initial, 1);
  board = insertNode(board, initial, 1);
  board = updateNode(board, 3, (n) => ({ ...n, x: 800.25, y: -340.5 }));
  const measure = (n) => nodeBounds(n, n.id === 1 ? "9:16" : "16:9");
  const arranged = arrangeNodes(board, 1080, 720, measure);
  const [parent, lower, upper] = arranged.nodes.map(measure);
  assert.equal(current(arranged), current(board));
  assert.ok(upper.y < lower.y);
  const gap = lower.y - upper.y - upper.height;
  assert.ok(gap > 40 && gap < 80);
  assert.ok(upper.x - parent.x - parent.width < 90);
  assert.ok(Math.abs(parent.y + parent.height / 2 - (upper.y + lower.y + lower.height) / 2) < 1);
  assert.equal(arrangeNodes(arranged, 1080, 720, measure), arranged);
});

test("crossed chains follow their parents while preserving the order of branches", () => {
  let board = newBoard();
  for (const source of [1, 1, 3, 2]) board = insertNode(board, initial, source);
  board = updateNode(board, 4, (n) => ({ ...n, y: -400 }));
  const [, a, b, childB, childA] = arrangeNodes(board, 1200, 700).nodes;
  assert.ok(a.y < b.y && childA.y < childB.y);
  assert.equal(a.y, childA.y);
  assert.equal(b.y, childB.y);
});

test("both visible sources constrain placement, including an in-flight reference", () => {
  let board = insertNode(newBoard(), initial, 1, "result");
  board = insertNode(board, initial, 1);
  board = insertNode(board, initial, 3);
  board = connect(board, 3, 2);
  const result = board.nodes[1];
  assert.deepEqual(nodeSources(result, result.source), [1, 3]);
  assert.deepEqual(nodeSources(result, 1), [1]);
  assert.deepEqual(nodeSources(result, null), [1]);
  const normal = arrangeNodes(board, 1000, 640);
  assert.ok(normal.nodes[1].x > normal.nodes[2].x);
  const pending = arrangeNodes(board, 1000, 640, undefined, (n) => (n.id === 2 ? 4 : n.source));
  assert.ok(pending.nodes[1].x > pending.nodes[3].x);
  assert.equal(pending.nodes[1].source, 3);
  const boxes = pending.nodes.map((n) => nodeBounds(n, "1:1"));
  const route = connectionPath(boxes[0], boxes[1], boxes);
  const lane = Number(route.match(/,[-\d.]+ ([-\d.]+) H/)[1]);
  assert.ok(lane < boxes[2].y - 35 || lane > boxes[2].y + boxes[2].height);
});

test("dense arrangements retain a readable focus and can fit all without repositioning", () => {
  const boxes = Array.from({ length: 30 }, (_, i) => nodeBounds({ x: i * 340, y: 0 }, "1:1"));
  const overview = frame(boxes, 980, 640);
  assert.ok(overview.zoom < 0.6);
  for (const box of [boxes[0], boxes[15], boxes[29]]) {
    const view = frame(boxes, 980, 640, 0, undefined, box);
    assert.equal(view.zoom, 0.6);
    assert.ok(view.x + box.x * view.zoom >= 0);
    assert.ok(view.x + (box.x + box.width) * view.zoom <= 980);
    assert.ok(view.y + box.y * view.zoom >= 0);
  }
});

test("arranging handles empty boards and wraps independent nodes on narrow screens", () => {
  const empty = removeNode(newBoard(), 1);
  assert.equal(arrangeNodes(empty, 1200, 800), empty);
  const board = insertNode(insertNode(newBoard(), initial), initial);
  const desktop = arrangeNodes(board, 1440, 800);
  const mobile = arrangeNodes(board, 360, 800);
  assert.equal(new Set(desktop.nodes.map((n) => n.y)).size, 1);
  assert.equal(new Set(mobile.nodes.map((n) => n.x)).size, 1);
});

test("fit includes the entire graph, including negative positions, on narrow viewports", () => {
  const nodes = [
    { x: -440, y: 100 },
    { x: 120, y: -235 },
    { x: 832, y: 616 },
  ];
  for (const [width, height] of [
    [320, 300],
    [1280, 700],
  ]) {
    const view = frame(nodes, width, height);
    for (const node of nodes) {
      assert.ok(view.x + node.x * view.zoom >= 0);
      assert.ok(view.y + node.y * view.zoom >= 0);
      assert.ok(view.x + (node.x + nodeWidth) * view.zoom <= width);
      assert.ok(view.y + (node.y + nodeHeight) * view.zoom <= height);
    }
  }
});

test("reuses free display numbers without reusing task IDs or renaming surviving nodes", () => {
  let board = insertNode(insertNode(newBoard(), initial), initial);
  board = removeNode(board, 2);
  board = insertNode(board, initial);
  assert.equal(current(board).id, 4);
  assert.deepEqual(board.nodes.map(nodeName), ["图片 01", "图片 03", "图片 02"]);
  const legacy = { ...newBoard(), next: 3 };
  delete legacy.nodes[0].number;
  assert.deepEqual(insertNode(legacy, initial).nodes.map(nodeName), ["图片 01", "图片 02"]);
  const cleared = removeNode(legacy, 1);
  assert.equal(cleared.nodes.length, 0);
  assert.equal(nodeName(current(insertNode(cleared, initial))), "图片 01");
});

test("node bounds preserve center and image proportions when changing versions", () => {
  const origin = { x: -250, y: 125 };
  for (const ratio of ["16:9", "1:1", "9:16", "1024:576"]) {
    const box = nodeBounds(origin, ratio);
    const [w, h] = ratio.split(":").map(Number);
    assert.equal(box.x + box.width / 2, origin.x + nodeWidth / 2);
    assert.equal(box.y + box.height / 2, origin.y + nodeHeight / 2);
    assert.equal(box.width * h, box.height * w);
  }
});

test("refocusing centers a node in the editing area at the current zoom", () => {
  for (const [width, height, zoom] of [
    [390, 730, 0.85],
    [1470, 740, 1.36],
  ]) {
    const editor = 240;
    const origin = { x: -480, y: 310 };
    for (const ratio of ["16:9", "9:16", "1:1"]) {
      const box = nodeBounds(origin, ratio);
      const view = frame([box], width, height, editor, zoom);
      assert.equal(view.zoom, zoom);
      assert.equal(view.x + (box.x + box.width / 2) * zoom, width / 2);
      const center = view.y + (box.y + box.height / 2) * zoom;
      assert.ok(Math.abs(center - (86 + height - editor - 72) / 2) < 1e-6);
    }
  }
});

test("video focus preserves zoom and world coordinates while the dock slides", () => {
  const box = nodeBounds({ x: -230, y: 410 }, "9:16");
  const width = 1024,
    height = 740;
  const view = frame([box], width, height, { dock: 0 }, 1.44);
  for (const dock of [0, 140, 300, 210, 275, 0]) {
    assert.deepEqual(frame([box], width, height, { dock }, view.zoom), view);
    const fit = frame([box], width, height, { dock });
    const top = fit.y + box.y * fit.zoom - dock / 2;
    const bottom = top + box.height * fit.zoom;
    assert.ok(top >= 86 - 1e-6);
    assert.ok(bottom <= height - dock - 66 + 1e-6);
    assert.ok(Math.abs((top + bottom) / 2 - (height - dock + 20) / 2) < 1e-6);
  }
});

test("framing keeps space for the selected node toolbar and editor", () => {
  const boxes = [nodeBounds({ x: -50, y: 10 }, "16:9"), nodeBounds({ x: 280, y: 55 }, "3:4")];
  for (const [width, height, editor] of [
    [390, 730, 230],
    [1360, 838, 305],
  ]) {
    const view = frame(boxes, width, height, editor);
    for (const b of boxes) {
      assert.ok(view.y + b.y * view.zoom >= 76);
      assert.ok(view.y + (b.y + b.height) * view.zoom + editor + 64 <= height);
    }
  }
});

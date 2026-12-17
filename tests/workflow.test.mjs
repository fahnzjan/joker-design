import assert from "node:assert/strict";
import test from "node:test";
import {
  appendResult,
  connect,
  current,
  frame,
  initial,
  insertNode,
  newBoard,
  nodeName,
  nodeHeight,
  nodeBounds,
  nodeWidth,
  removeNode,
  removeResult,
  resolvedDraft,
  updateDraft,
  updateNode,
} from "../app/workflow.ts";

const images = new Map([
  ["v1", { src: "one" }],
  ["v2", { src: "two" }],
]);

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

test("deleting a parent detaches its children and deleting the last creates a unique blank node", () => {
  const board = removeNode(insertNode(newBoard(), initial, 1), 1);
  assert.equal(current(board).source, undefined);
  const empty = removeNode(board, 2);
  assert.equal(empty.nodes.length, 1);
  assert.equal(current(empty).id, 3);
  assert.equal(empty.next, 4);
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
  assert.equal(nodeName(current(removeNode(legacy, 1))), "图片 01");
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

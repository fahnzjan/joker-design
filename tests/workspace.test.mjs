import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyWorkspace,
  latestBoards,
  mergeWorkspace,
  normalizeBoardTitles,
} from "../app/workspace.ts";
import { initial, newBoard } from "../app/workflow.ts";

function item(id, prompt) {
  return { id, title: prompt, updatedAt: 1, board: newBoard({ ...initial, prompt }) };
}

test("prompt-derived board titles are retired without changing drafts, artwork or custom names", () => {
  const prompt = "银白短发的红衣女子侧脸，发间点缀白色花朵，红色背景";
  const first = item("a", prompt);
  first.title = prompt.slice(0, 18) + "…";
  const edited = item("b", "改为正面");
  edited.title = "曾经的提示词";
  edited.board.nodes[0].results = ["art"];
  const workspace = {
    ...emptyWorkspace,
    currentId: "b",
    items: [first, edited, { ...item("c", "提示词"), title: "人物设定" }],
    history: [{ id: "art", prompt: edited.title }],
  };
  const result = normalizeBoardTitles(workspace);
  assert.deepEqual(
    result.items.map((i) => i.title),
    ["未命名画布", "未命名画布", "人物设定"],
  );
  assert.equal(result.items[0].board, first.board);
  assert.equal(result.items[0].board.nodes[0].draft.prompt, prompt);
  assert.equal(result.items[1].board.nodes[0].draft.prompt, "改为正面");
  assert.equal(result.history, workspace.history);
  assert.equal(normalizeBoardTitles(result), result);
});

test("manual titles survive reload even when they match prompts or old naming patterns", () => {
  const items = ["星空", "画布 1", "参考图画布", "星空（另一版本）"].map((title, i) => ({
    ...item(String(i), "星空"),
    title,
    customTitle: true,
  }));
  const saved = { ...emptyWorkspace, items, currentId: "0" };
  assert.equal(normalizeBoardTitles(latestBoards(saved)), saved);
});

test("first sync imports existing boards, images and favorites without losing account data", () => {
  const local = {
    currentId: "local",
    items: [item("local", "A")],
    history: [{ id: "a" }],
    favorites: ["a", "castle"],
  };
  const remote = {
    currentId: "remote",
    items: [item("remote", "B")],
    history: [{ id: "b" }],
    favorites: ["b", "castle"],
  };
  const merged = mergeWorkspace(emptyWorkspace, local, remote);
  assert.equal(merged.currentId, "local");
  assert.deepEqual(merged.items.map((i) => i.id).sort(), ["local", "remote"]);
  assert.deepEqual(
    merged.history.map((i) => i.id),
    ["a", "b"],
  );
  assert.deepEqual(merged.favorites, ["a", "castle", "b"]);
});

test("sync preserves independent edits and does not revive deleted boards or favorites", () => {
  const base = {
    currentId: "a",
    items: [item("a", "A"), item("b", "B"), item("c", "C")],
    history: [{ id: "a" }, { id: "b" }],
    favorites: ["a", "b"],
  };
  const local = {
    currentId: "b",
    items: [item("b", "changed B"), item("c", "C")],
    history: [{ id: "b" }],
    favorites: ["b"],
  };
  const remote = {
    currentId: "a",
    items: [item("a", "A"), item("b", "B"), item("d", "D")],
    history: [{ id: "a" }],
    favorites: ["a", "d"],
  };
  const merged = mergeWorkspace(base, local, remote);
  assert.deepEqual(
    merged.items.map((i) => i.title),
    ["changed B", "D"],
  );
  assert.equal(merged.currentId, "b");
  assert.deepEqual(merged.history, []);
  assert.deepEqual(merged.favorites, ["d"]);
});

test("concurrent edits keep only the newest board, with server precedence on ties", () => {
  const version = (prompt, updatedAt) => ({
    ...emptyWorkspace,
    currentId: "a",
    items: [{ ...item("a", prompt), updatedAt }],
  });
  const base = version("base", 1);
  const older = version("phone", 2);
  const newer = version("desktop", 3);
  assert.deepEqual(mergeWorkspace(base, older, newer), newer);
  assert.deepEqual(mergeWorkspace(base, newer, older), newer);
  assert.deepEqual(mergeWorkspace(base, version("phone", 3), newer), newer);
  assert.deepEqual(mergeWorkspace(base, newer, newer), newer);
});

test("legacy copies retain the newest content under the original ID without touching other boards", () => {
  const original = item("a", "same title");
  original.board.nodes[0].results = ["first"];
  const older = { ...original, id: "b", versionOf: "a", updatedAt: 2 };
  const latest = { ...structuredClone(original), id: "c", updatedAt: 3 };
  latest.title += "（另一版本）（另一版本）";
  latest.board.nodes[0].results.push("latest");
  const other = item("separate", original.title);
  const workspace = {
    ...emptyWorkspace,
    items: [older, latest, original, other],
    currentId: older.id,
    history: [{ id: "first" }, { id: "latest" }],
    favorites: ["first"],
  };
  const result = latestBoards(workspace);
  assert.deepEqual(result, {
    ...workspace,
    currentId: "a",
    items: [{ ...original, board: latest.board, updatedAt: 3 }, other],
  });
  assert.equal(latestBoards(result), result);
  assert.deepEqual(mergeWorkspace(workspace, workspace, result), result);
});

test("matching covers or ambiguous old version names cannot merge independent boards", () => {
  const a = item("a", "same");
  const b = { ...a, id: "b" };
  const c = { ...a, id: "c", title: "same（另一版本）" };
  const workspace = { ...emptyWorkspace, items: [a, b, c] };
  assert.equal(latestBoards(workspace), workspace);
});

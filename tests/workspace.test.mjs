import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace, mergeWorkspace } from "../app/workspace.ts";
import { initial, newBoard } from "../app/workflow.ts";

function item(id, prompt) {
  return { id, title: prompt, updatedAt: 1, board: newBoard({ ...initial, prompt }) };
}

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

test("two different edits to one board keep both variants, identical edits are idempotent", () => {
  const version = (prompt) => ({ ...emptyWorkspace, currentId: "a", items: [item("a", prompt)] });
  const merged = mergeWorkspace(version("base"), version("phone"), version("desktop"));
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[0].id, "a");
  assert.equal(merged.items[0].board.nodes[0].draft.prompt, "phone");
  assert.notEqual(merged.items[1].id, "a");
  assert.equal(merged.items[1].board.nodes[0].draft.prompt, "desktop");
  assert.deepEqual(
    mergeWorkspace(version("base"), version("same"), version("same")),
    version("same"),
  );
});

import type { Artwork } from "./gallery";
import type { Board } from "./workflow";

export type SavedBoard = {
  id: string;
  title: string;
  updatedAt: number;
  board: Board;
};

export type Workspace = {
  currentId: string;
  items: SavedBoard[];
  history: Artwork[];
  favorites: string[];
};

export const emptyWorkspace: Workspace = { currentId: "", items: [], history: [], favorites: [] };

// Apply local edits to a fresher server snapshot. A missing item is a deletion
// only if this client had previously downloaded it.
export function mergeWorkspace(base: Workspace, local: Workspace, remote: Workspace): Workspace {
  const before = new Map(base.items.map((item) => [item.id, item]));
  const items = new Map(remote.items.map((item) => [item.id, item]));
  const same = (a?: SavedBoard, b?: SavedBoard) =>
    a === b || JSON.stringify(a) === JSON.stringify(b);
  const localIds = new Set(local.items.map((item) => item.id));
  for (const [id, old] of before) {
    if (!localIds.has(id) && same(items.get(id), old)) items.delete(id);
  }
  for (const item of local.items) {
    const old = before.get(item.id);
    const other = items.get(item.id);
    if (same(item, old) || same(item, other)) continue;
    if (other && !same(old, other)) {
      // Keep both edits, retaining the active local ID for running jobs.
      const id = crypto.randomUUID();
      items.set(id, { ...other, id, title: other.title + "（另一版本）" });
    }
    items.set(item.id, item);
  }
  function mergeIds(previous: string[], edited: string[], updated: string[]) {
    const seen = new Set(previous);
    const kept = new Set(edited);
    return [
      ...new Set([
        ...edited.filter((id) => !seen.has(id)),
        ...updated.filter((id) => !seen.has(id) || kept.has(id)),
      ]),
    ];
  }
  const ids = (list: Artwork[]) => list.map((item) => item.id);
  const images = new Map([...local.history, ...remote.history].map((item) => [item.id, item]));
  const history = mergeIds(ids(base.history), ids(local.history), ids(remote.history)).map((id) =>
    images.get(id)!,
  );
  const currentId = items.has(local.currentId)
    ? local.currentId
    : items.has(remote.currentId)
      ? remote.currentId
      : (items.keys().next().value ?? "");
  return {
    currentId,
    items: [...items.values()],
    history,
    favorites: mergeIds(base.favorites, local.favorites, remote.favorites),
  };
}

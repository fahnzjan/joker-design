import type { Artwork } from "./gallery";
import type { Board } from "./workflow";

export type SavedBoard = {
  id: string;
  versionOf?: string;
  title: string;
  customTitle?: boolean;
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
export const defaultBoardTitle = "未命名画布";

// Older workspaces used the first prompt as a title. It may have since
// changed in the editor, so also check the prompts saved with node results.
export function normalizeBoardTitles(workspace: Workspace): Workspace {
  let prompts: Map<string, string> | undefined;
  let changed = false;
  const items = workspace.items.map((item) => {
    const { title } = item;
    if (item.customTitle || title === defaultBoardTitle) return item;
    function matches(prompt?: string) {
      if (!prompt) return false;
      const text = prompt.trim().replace(/\s+/g, " ");
      return (
        title === prompt.trim().slice(0, 18) ||
        title === text.slice(0, 18) + (text.length > 18 ? "…" : "")
      );
    }
    const automatic =
      !title?.trim() ||
      /^(画布 \d+|参考图画布)$/.test(title) ||
      item.board.nodes.some((node) => {
        if (matches(node.draft.prompt)) return true;
        if (!node.results.length) return false;
        prompts ??= new Map(workspace.history.map((art) => [art.id, art.prompt]));
        return node.results.some((id) => matches(prompts?.get(id)));
      });
    if (!automatic) return item;
    changed = true;
    return { ...item, title: defaultBoardTitle };
  });
  return changed ? { ...workspace, items } : workspace;
}

// PostgreSQL jsonb can reorder keys. Omitted optional fields also come back
// without the undefined properties present in a local draft.
function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJSON(v, b[i]));
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return (
    Object.keys(left).every((key) => sameJSON(left[key], right[key])) &&
    Object.keys(right).every((key) => key in left || right[key] === undefined)
  );
}

function sameContent(a?: SavedBoard, b?: SavedBoard) {
  if (a === b) return true;
  if (!a || !b || a.title !== b.title) return false;
  return sameJSON({ ...a.board, active: 0 }, { ...b.board, active: 0 });
}

// Older clients saved conflict copies with a suffix, then with versionOf.
// Never collapse independent boards by their title or cover alone.
function originalId(item: SavedBoard, items: SavedBoard[]) {
  if (item.versionOf) return item.versionOf;
  if (item.customTitle) return item.id;
  const title = item.title.replace(/(?:（另一版本）)+$/, "");
  if (title === item.title) return item.id;
  const originals = items.filter((other) => {
    if (other.versionOf || other.title !== title) return false;
    if (sameContent({ ...item, title }, other)) return true;
    const nodes = new Map(other.board.nodes.map((node) => [node.id, node]));
    return item.board.nodes.some((node) => {
      const match = nodes.get(node.id);
      return (
        match &&
        ((node.draft.video && node.draft.video.id === match.draft.video?.id) ||
          node.results.some((id) => match.results.includes(id)))
      );
    });
  });
  return originals.length === 1 ? originals[0].id : item.id;
}

export function latestBoards(workspace: Workspace): Workspace {
  const latest = new Map<string, SavedBoard>();
  let currentId = workspace.currentId;
  let changed = false;
  for (const item of workspace.items) {
    const id = originalId(item, workspace.items);
    if (item.id === currentId) currentId = id;
    const previous = latest.get(id);
    if (id !== item.id || previous || item.versionOf) changed = true;
    if (
      !previous ||
      item.updatedAt > previous.updatedAt ||
      (item.updatedAt === previous.updatedAt && item.id === id)
    ) {
      latest.set(id, item);
    }
  }
  if (!changed) return workspace;
  const items = [...latest].map(([id, item]) => {
    if (id === item.id && !item.versionOf) return item;
    const { versionOf: _versionOf, ...latestBoard } = item;
    const title = item.customTitle ? item.title : item.title.replace(/(?:（另一版本）)+$/, "");
    return { ...latestBoard, id, title };
  });
  return { ...workspace, currentId, items };
}

// Apply local edits to a fresher server snapshot. A missing item is a deletion
// only if this client had previously downloaded it.
export function mergeWorkspace(base: Workspace, local: Workspace, remote: Workspace): Workspace {
  base = latestBoards(base);
  local = latestBoards(local);
  remote = latestBoards(remote);
  const before = new Map(base.items.map((item) => [item.id, item]));
  const items = new Map(remote.items.map((item) => [item.id, item]));
  const localIds = new Set(local.items.map((item) => item.id));
  for (const [id, old] of before) {
    if (!localIds.has(id) && sameContent(items.get(id), old)) items.delete(id);
  }
  for (const item of local.items) {
    const old = before.get(item.id);
    const other = items.get(item.id);
    if (sameContent(item, old)) continue;
    // On concurrent edits keep the latest snapshot under the original ID.
    // Equal timestamps favor the already committed server copy.
    if (other && !sameContent(old, other) && other.updatedAt >= item.updatedAt) continue;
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

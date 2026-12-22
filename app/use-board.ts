import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { appendResult, initial, newBoard, removeResult, type Board, type Draft } from "./workflow";

import type { Artwork } from "./gallery";
import { emptyWorkspace, type SavedBoard, type Workspace } from "./workspace";
import { syncWorkspace, type SaveStatus } from "./workspace-sync";

export function boardTitle(draft: Draft, fallback = "未命名画布") {
  const text = draft.prompt.trim().replace(/\s+/g, " ");
  if (text) return text.length > 18 ? text.slice(0, 18) + "…" : text;
  if (draft.reference) return "参考图画布";
  return fallback;
}

export function useBoards(scope = "") {
  const [workspace, publish] = useState(emptyWorkspace);
  const [fallback] = useState<Board>(() => newBoard());
  const [status, setStatus] = useState<SaveStatus>(scope ? "loading" : "ready");
  const sync = useRef<ReturnType<typeof syncWorkspace> | undefined>(undefined);
  useEffect(() => {
    if (!scope) return;
    const connection = syncWorkspace(scope, publish, setStatus);
    sync.current = connection;
    return () => {
      connection.close();
      sync.current = undefined;
    };
  }, [scope]);
  const setWorkspace = useCallback((update: (prev: Workspace) => Workspace) => {
    sync.current?.edit(update);
  }, []);

  const activeBoard =
    workspace.items.find((item) => item.id === workspace.currentId) ?? workspace.items[0];
  const board = activeBoard?.board ?? fallback;

  const createBoard = useCallback(
    (draft: Draft = initial, resultId?: string): SavedBoard => {
      const initialBoard = newBoard(draft);
      if (resultId) initialBoard.nodes[0].results = [resultId];
      const entry: SavedBoard = {
        id: crypto.randomUUID(),
        title: boardTitle(draft),
        updatedAt: Date.now(),
        board: initialBoard,
      };
      setWorkspace((prev) => {
        const title = entry.title === "未命名画布" ? `画布 ${prev.items.length + 1}` : entry.title;
        const item = title === entry.title ? entry : { ...entry, title };
        return {
          ...prev,
          currentId: item.id,
          items: [item, ...prev.items],
        };
      });
      return entry;
    },
    [setWorkspace],
  );

  const selectBoard = useCallback(
    (id: string) => {
      setWorkspace((prev) =>
        prev.items.some((item) => item.id === id) ? { ...prev, currentId: id } : prev,
      );
    },
    [setWorkspace],
  );

  const deleteBoard = useCallback(
    (id: string) => {
      setWorkspace((prev) => {
        const items = prev.items.filter((item) => item.id !== id);
        const currentId = prev.currentId === id ? (items[0]?.id ?? "") : prev.currentId;
        return { ...prev, currentId, items };
      });
    },
    [setWorkspace],
  );

  const addResult = useCallback(
    (id: string, nodeId: number, art: Artwork) => {
      setWorkspace((prev) => ({
        ...prev,
        history: [art, ...prev.history],
        items: prev.items.map((item) => {
          if (item.id !== id) return item;
          const nextBoard = appendResult(item.board, nodeId, art.id);
          const first = nextBoard.nodes[0];
          const nextTitle =
            /^画布 \d+$|^未命名画布$|^参考图画布$/.test(item.title) && first?.draft.prompt.trim()
              ? boardTitle(first.draft, item.title)
              : item.title;
          return { ...item, title: nextTitle, updatedAt: Date.now(), board: nextBoard };
        }),
      }));
    },
    [setWorkspace],
  );

  const setBoard = useCallback(
    (action: SetStateAction<Board>) => {
      setWorkspace((prev) => {
        const target = prev.items.find((item) => item.id === prev.currentId) ?? prev.items[0];
        if (!target) {
          const nextBoard = typeof action === "function" ? action(newBoard()) : action;
          const first = nextBoard.nodes[0];
          const entry: SavedBoard = {
            id: crypto.randomUUID(),
            title: first ? boardTitle(first.draft, "画布 1") : "画布 1",
            updatedAt: Date.now(),
            board: nextBoard,
          };
          return { ...prev, currentId: entry.id, items: [entry] };
        }
        const nextBoard = typeof action === "function" ? action(target.board) : action;
        const first = nextBoard.nodes[0];
        const nextTitle =
          /^画布 \d+$|^未命名画布$|^参考图画布$/.test(target.title) && first?.draft.prompt.trim()
            ? boardTitle(first.draft, target.title)
            : target.title;
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.id === target.id
              ? { ...item, title: nextTitle, updatedAt: Date.now(), board: nextBoard }
              : item,
          ),
        };
      });
    },
    [setWorkspace],
  );

  const removeResultFromAll = useCallback(
    (imageId: string) => {
      setWorkspace((prev) => ({
        ...prev,
        history: prev.history.filter((art) => art.id !== imageId),
        favorites: prev.favorites.filter((id) => id !== imageId),
        items: prev.items.map((item) => ({ ...item, board: removeResult(item.board, imageId) })),
      }));
    },
    [setWorkspace],
  );

  return {
    boards: workspace.items,
    activeBoard,
    board,
    setBoard,
    createBoard,
    selectBoard,
    deleteBoard,
    addResult,
    history: workspace.history,
    favorites: workspace.favorites,
    saveFavorites: (favorites: string[]) => setWorkspace((prev) => ({ ...prev, favorites })),
    flush: () => sync.current?.flush() ?? Promise.resolve(false),
    removeResultFromAll,
    status,
  };
}

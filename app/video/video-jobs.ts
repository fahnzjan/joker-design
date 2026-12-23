import type { SavedBoard, Workspace } from "../workspace";
import type { Clip } from "./video-api";

export const videoLimit = 8;

export function pendingVideos(boards: SavedBoard[]) {
  const ids = new Set<string>();
  for (const { board } of boards)
    for (const {
      draft: { video },
    } of board.nodes) {
      if (
        video &&
        (video.status === "queued" || video.status === "in_progress") &&
        /^[a-f0-9]{48}$/.test(video.id)
      )
        ids.add(video.id);
    }
  return ids;
}

// Reconcile by clip ID, including copied nodes, without touching the active
// board selection, subsequent prompt edits or another clip with the same node ID.
export function applyVideoUpdate(workspace: Workspace, id: string, clip: Clip): Workspace {
  let changed = false;
  const items = workspace.items.map((item) => {
    let matched = false;
    const nodes = item.board.nodes.map((node) => {
      const previous = node.draft.video;
      if (
        previous?.id !== id ||
        (previous.id === clip.id &&
          previous.status === clip.status &&
          previous.progress === clip.progress) ||
        !["submitting", "queued", "in_progress"].includes(previous.status)
      )
        return node;
      matched = true;
      const ratio = clip.width && clip.height ? clip.width + ":" + clip.height : node.draft.ratio;
      return { ...node, draft: { ...node.draft, video: clip, ratio } };
    });
    if (!matched) return item;
    changed = true;
    return { ...item, board: { ...item.board, nodes } };
  });
  return changed ? { ...workspace, items } : workspace;
}

export function createVideoPoller(
  read: (id: string, signal: AbortSignal) => Promise<Clip>,
  update: (id: string, clip: Clip) => void,
  failed: (id: string, error: unknown) => void,
) {
  const active = new Map<string, AbortController>();
  const paused = new Set<string>();
  let cursor = 0;
  function tick(ids: Set<string>) {
    for (const [id, controller] of active) if (!ids.has(id)) controller.abort();
    for (const id of paused) if (!ids.has(id)) paused.delete(id);
    const list = [...ids];
    for (let i = 0; i < list.length && active.size < videoLimit; i++) {
      const id = list[cursor % list.length];
      cursor = (cursor + 1) % list.length;
      if (active.has(id) || paused.has(id)) continue;
      const ctrl = new AbortController();
      active.set(id, ctrl);
      void read(id, ctrl.signal)
        .then((clip) => {
          if (ctrl.signal.aborted) return;
          if (clip.id !== id) throw new Error("查询结果与视频任务不匹配。");
          update(id, clip);
        })
        .catch((error) => {
          if (ctrl.signal.aborted) return;
          // Another tab may already be polling this ID. Wait for the next tick.
          if (
            error?.status === 429 ||
            (error?.status === 409 && error.message.includes("正在查询或下载此任务"))
          )
            return;
          paused.add(id);
          failed(id, error);
        })
        .finally(() => {
          active.delete(id);
        });
    }
  }
  return {
    tick,
    retry: (id: string) => paused.delete(id),
    stop: () => {
      for (const ctrl of active.values()) ctrl.abort();
    },
  };
}

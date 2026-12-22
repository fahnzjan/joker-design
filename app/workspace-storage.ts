import { imageAPI } from "./models";
import { emptyWorkspace, type Workspace } from "./workspace";
import type { TimelineData } from "./video/timeline-model";
import type { Board } from "./workflow";
import type { Artwork } from "./gallery";

export type Snapshot = { revision: number; workspace: Workspace };
export type Cache = Snapshot & { pending?: Workspace };

function open(name: string, store: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(store, { autoIncrement: store === "images" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Leave the legacy stores untouched. Once a sync record exists, never reimport
// deleted items from those stores.
export async function openCache(scope: string) {
  const db = await open("mira-workspace" + scope, "boards");
  try {
    const get = (key: string) => read(db.transaction("boards").objectStore("boards").get(key));
    let cache: Cache | undefined = await get("sync");
    if (!cache) {
      const previous = await get("workspace");
      const local: Workspace = { ...emptyWorkspace, ...previous };
      if (!previous) {
        const board: Board | undefined = await get("main");
        if (
          board &&
          (board.nodes.length > 1 ||
            board.nodes.some((n) => n.results.length || n.draft.prompt.trim() || n.draft.reference))
        ) {
          local.currentId = "main";
          local.items = [
            {
              id: "main",
              title: board.nodes[0].draft.prompt.trim().slice(0, 18) || "画布 1",
              updatedAt: Date.now(),
              board,
            },
          ];
        }
      }
      const library = await open("mira" + scope, "images");
      try {
        const images: Artwork[] = await read(
          library.transaction("images").objectStore("images").getAll(),
        );
        local.history = images.reverse();
      } finally {
        library.close();
      }
      try {
        const ids = JSON.parse(localStorage.getItem("mira-favorites" + scope) || "[]");
        if (Array.isArray(ids)) local.favorites = ids.filter((id) => typeof id === "string");
      } catch {
        /* Browser storage may be restricted. */
      }
      cache = { revision: 0, workspace: emptyWorkspace };
      if (local.items.length || local.history.length || local.favorites.length)
        cache.pending = local;
    }
    return { db, cache };
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function requestWorkspace<T>(
  user: string,
  signal: AbortSignal,
  body?: Snapshot | Blob,
  revision?: number,
): Promise<T> {
  const upload = body instanceof Blob;
  const response = await fetch(imageAPI + "/workspace" + (upload ? "/assets" : ""), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    method: body ? "POST" : "GET",
    cache: "no-store",
    redirect: "error",
    headers: {
      "X-Mira-Request": "image",
      "X-Mira-User": user,
      ...(revision === undefined ? {} : { "X-Mira-Revision": String(revision) }),
      "Content-Type": upload ? body.type : "application/json",
    },
    body: upload ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      window.dispatchEvent(new Event("mira-session"));
    throw response;
  }
  return response.json();
}

export async function uploadImages(user: string, signal: AbortSignal, workspace: Workspace) {
  const uploaded = new Map<string, string>();
  async function store(src: string) {
    if (!src?.startsWith("data:") || uploaded.has(src)) return;
    const file = await (await fetch(src, { signal })).blob();
    const result = await requestWorkspace<{ src: string }>(user, signal, file);
    uploaded.set(src, result.src);
  }
  async function storeTimeline(timeline?: TimelineData) {
    if (!timeline) return;
    const track = timeline.tracks[0];
    const sources = track.sources ? Object.values(track.sources) : [track.source ?? track.clips[0]];
    for (const source of sources) {
      for (const src of Object.values(source.edits ?? {})) await store(src);
    }
  }
  function resolveEdits(original?: Record<string, string>) {
    let edits = original;
    for (const [index, src] of Object.entries(original ?? {})) {
      const asset = uploaded.get(src);
      if (asset) edits = { ...edits, [index]: asset };
    }
    return edits;
  }
  function resolveTimeline(timeline?: TimelineData): TimelineData | undefined {
    if (!timeline) return;
    const [video, audio, subtitles] = timeline.tracks;
    if (video.sources) {
      let sources = video.sources;
      for (const [key, source] of Object.entries(sources)) {
        const edits = resolveEdits(source.edits);
        if (edits !== source.edits) sources = { ...sources, [key]: { ...source, edits } };
      }
      return sources === video.sources
        ? timeline
        : { tracks: [{ ...video, sources }, audio, subtitles] };
    }
    const original = (video.source ?? video.clips[0]).edits;
    const edits = resolveEdits(original);
    if (edits === original) return timeline;
    const updated: TimelineData["tracks"][0] = video.source
      ? { ...video, source: { ...video.source, edits } }
      : { ...video, clips: [{ ...video.clips[0], edits }] };
    return { tracks: [updated, audio, subtitles] };
  }
  for (const art of workspace.history) await store(art.src);
  for (const item of workspace.items) {
    await storeTimeline(item.board.timeline);
    for (const node of item.board.nodes) {
      await store(node.draft.reference);
      await storeTimeline(node.draft.timeline);
      for (const src of Object.values(node.draft.videoEdits ?? {})) await store(src);
    }
  }
  return (data: Workspace): Workspace => {
    if (!uploaded.size) return data;
    return {
      ...data,
      history: data.history.map((art) =>
        uploaded.has(art.src) ? { ...art, src: uploaded.get(art.src)! } : art,
      ),
      items: data.items.map((item) => ({
        ...item,
        board: {
          ...item.board,
          timeline: resolveTimeline(item.board.timeline),
          nodes: item.board.nodes.map((node) => {
            const reference = uploaded.get(node.draft.reference);
            const timeline = resolveTimeline(node.draft.timeline);
            const videoEdits = resolveEdits(node.draft.videoEdits);
            if (
              !reference &&
              timeline === node.draft.timeline &&
              videoEdits === node.draft.videoEdits
            )
              return node;
            return {
              ...node,
              draft: {
                ...node.draft,
                reference: reference ?? node.draft.reference,
                timeline,
                videoEdits,
              },
            };
          }),
        },
      })),
    };
  };
}

import {
  emptyWorkspace,
  latestBoards,
  mergeWorkspace,
  normalizeBoardTitles,
  type Workspace,
} from "./workspace";
import {
  openCache,
  requestWorkspace,
  uploadImages,
  type Cache,
  type Snapshot,
} from "./workspace-storage";

export type SaveStatus = "loading" | "ready" | "saving" | "error";

export function syncWorkspace(
  scope: string,
  publish: (data: Workspace) => void,
  status: (value: SaveStatus) => void,
) {
  const user = scope.slice(1);
  const controller = new AbortController();
  const { signal } = controller;
  let db: IDBDatabase | undefined;
  let saved: Snapshot = { revision: 0, workspace: emptyWorkspace };
  let data = emptyWorkspace;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | undefined;
  let loaded = false;
  let refresh = true;

  function cache() {
    if (!db) return;
    const record: Cache = { ...saved };
    if (data !== saved.workspace) record.pending = data;
    try {
      const tx = db.transaction("boards", "readwrite");
      tx.objectStore("boards").put(record, "sync");
      tx.onabort = () => {
        if (!signal.aborted && data !== saved.workspace) status("error");
      };
    } catch {
      // Storage restrictions must not prevent the server save.
      status("error");
    }
  }

  async function sync() {
    // Serialize writes so a late response can never replace a newer edit.
    let conflicts = 0;
    while (conflicts < 3) {
      if (refresh) {
        refresh = false;
        const remote = await requestWorkspace<Snapshot>(user, signal, undefined, saved.revision);
        signal.throwIfAborted();
        if (remote.revision !== saved.revision) {
          remote.workspace ??= emptyWorkspace;
          data =
            data === saved.workspace
              ? remote.workspace
              : mergeWorkspace(saved.workspace, data, remote.workspace);
          saved = remote;
        }
        // Keep the original revision so cleanup uses the same conditional save as edits.
        data = normalizeBoardTitles(latestBoards(data));
        publish(data);
        cache();
      }
      if (data === saved.workspace) return;
      status("saving");
      const draft = data;
      const resolveImages = await uploadImages(user, signal, draft);
      signal.throwIfAborted();
      const workspace = resolveImages(draft);
      // Cache the uploaded paths before committing metadata. If the response
      // is lost, a retry can match the server copy without duplicating a board.
      if (workspace !== draft) {
        data = data === draft ? workspace : resolveImages(data);
        publish(data);
        cache();
      }
      try {
        const { revision } = await requestWorkspace<{ revision: number }>(user, signal, {
          revision: saved.revision,
          workspace,
        });
        signal.throwIfAborted();
        saved = { revision, workspace };
        cache();
      } catch (error) {
        if (!(error instanceof Response) || error.status !== 409) throw error;
        refresh = true;
        conflicts++;
      }
    }
    throw new Error("画布版本冲突");
  }

  function flush(): Promise<boolean> {
    clearTimeout(timer);
    if (running) return running;
    if (signal.aborted || !loaded) return Promise.resolve(false);
    running = sync()
      .then(() => {
        if (!signal.aborted) status("ready");
        return true;
      })
      .catch(() => {
        if (!signal.aborted) {
          publish(data);
          status("error");
          refresh = true;
          timer = setTimeout(flush, 10000);
        }
        return false;
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  }
  function reload() {
    if (!loaded || running) return;
    refresh = true;
    void flush();
  }
  function onHide() {
    if (document.hidden && data !== saved.workspace) void flush();
  }
  async function start() {
    try {
      const local = await openCache(scope);
      if (signal.aborted) {
        local.db.close();
        return;
      }
      db = local.db;
      saved = {
        revision: local.cache.revision,
        workspace: local.cache.workspace,
      };
      data = normalizeBoardTitles(latestBoards(local.cache.pending ?? saved.workspace));
    } catch {
      // IndexedDB is optional for signed-in users.
    }
    if (signal.aborted) return;
    loaded = true;
    window.addEventListener("online", reload);
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", onHide);
    await flush();
  }
  void start();
  return {
    edit(update: (previous: Workspace) => Workspace) {
      if (!loaded || signal.aborted) return;
      const next = update(data);
      if (next === data) return;
      data = next;
      publish(data);
      status("saving");
      cache();
      clearTimeout(timer);
      timer = setTimeout(flush, 350);
    },
    flush,
    close() {
      controller.abort();
      clearTimeout(timer);
      db?.close();
      window.removeEventListener("online", reload);
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", onHide);
    },
  };
}

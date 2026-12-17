import { useEffect, useRef, useState } from "react";
import { newBoard, type Board } from "./workflow";

// A separate store keeps the existing artwork library and its schema untouched.
// Result IDs point to library images. Connection settings and jobs never go into this store.
function storage(scope: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("mira-workspace" + scope, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("boards");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function useBoard(scope = "") {
  const [board, setBoard] = useState(() => newBoard());
  const saved = useRef<Board>(board);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [db, setDb] = useState<IDBDatabase>();
  useEffect(() => {
    let active = true;
    let connection: IDBDatabase | undefined;
    storage(scope)
      .then((database) => {
        if (!active) {
          database.close();
          return;
        }
        connection = database;
        const read = database.transaction("boards").objectStore("boards").get("main");
        read.onsuccess = () => {
          if (!active) return;
          if (read.result) {
            saved.current = read.result;
            setBoard(read.result);
          }
          setDb(database);
          setStatus("ready");
        };
        read.onerror = () => setStatus("error");
      })
      .catch(() => {
        if (active) setStatus("error");
      });
    return () => {
      active = false;
      connection?.close();
    };
  }, [scope]);
  useEffect(() => {
    if (!db || saved.current === board) return;
    // Start the transaction with the edit. A delayed save can be lost on reload.
    const transaction = db.transaction("boards", "readwrite");
    transaction.objectStore("boards").put(board, "main");
    saved.current = board;
    transaction.onabort = () => setStatus("error");
    transaction.oncomplete = () => setStatus("ready");
  }, [db, board]);
  return { board, setBoard, status };
}

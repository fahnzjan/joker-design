export const imageLimit = 8;
export type RunningJob = {
  boardId: string;
  node: number;
  started: number;
  completed: number;
  total: number;
  progress?: number;
  estimatedProgress?: number;
  preview?: string;
  source?: number | null;
};

// A queue belongs to one signed-in studio. Keep the synchronous node lock outside
// React state so a second click cannot submit the same batch before repaint.
export function createImageQueue() {
  const batches = new Map<string, AbortController>();
  let waiting: { signal: AbortSignal; start: () => void; skip: () => void }[] = [];
  let running = 0;
  function pump() {
    while (running < imageLimit && waiting.length) waiting.shift()!.start();
  }

  return {
    get size() {
      return batches.size;
    },
    cancel(boardId: string, node: number) {
      batches.get(boardId + ":" + node)?.abort();
    },
    dispose() {
      for (const controller of batches.values()) controller.abort();
      batches.clear();
      pump();
    },
    start<T>(
      boardId: string,
      node: number,
      total: number,
      generate: (
        signal: AbortSignal,
        progress: (percent: number, estimated?: boolean) => void,
      ) => Promise<T>,
      save: (result: T) => void,
      progress: (job: RunningJob | null) => void,
    ) {
      const key = boardId + ":" + node;
      if (
        batches.has(key) ||
        batches.size >= imageLimit ||
        !Number.isInteger(total) ||
        total < 1 ||
        total > imageLimit
      )
        return;
      const controller = new AbortController();
      const { signal } = controller;
      batches.set(key, controller);
      let started = 0;
      let completed = 0;
      let failure: unknown;
      const levels = new Map<number, number>();
      const estimates = new Map<number, number>();
      const report = () => {
        const sum = Array.from(levels.values()).reduce((a, b) => a + b, 0);
        const estimated = Array.from(estimates.values()).reduce((a, b) => a + b, 0);
        progress({
          boardId,
          node,
          total,
          started,
          completed,
          progress: levels.size ? sum / total : undefined,
          estimatedProgress: estimates.size ? (sum + estimated) / total : undefined,
        });
      };
      report();

      // A failed request stops unsent work in this batch. Other in-flight
      // results still belong to their original node and should be saved.
      const promises = Array.from(
        { length: total },
        (_, index) =>
          new Promise<void>((resolve) => {
            waiting.push({
              signal,
              skip: resolve,
              start: () => {
                if (signal.aborted || failure) return resolve();
                running++;
                started++;
                report();
                void Promise.resolve()
                  .then(() => {
                    signal.throwIfAborted();
                    return generate(signal, (percent, estimated) => {
                      if (
                        signal.aborted ||
                        !Number.isFinite(percent) ||
                        percent < 0 ||
                        percent > 100
                      )
                        return;
                      if (estimated && levels.has(index)) return;
                      const target = estimated ? estimates : levels;
                      if (percent <= (target.get(index) ?? -1)) return;
                      if (!estimated) estimates.delete(index);
                      target.set(index, Math.min(99, percent));
                      report();
                    });
                  })
                  .then((result) => {
                    if (signal.aborted) return;
                    save(result);
                    estimates.delete(index);
                    levels.set(index, 100);
                    completed++;
                    report();
                  })
                  .catch((error) => {
                    failure ||= error || new Error("图片生成失败。");
                  })
                  .finally(() => {
                    running--;
                    resolve();
                    pump();
                  });
              },
            });
          }),
      );
      signal.addEventListener(
        "abort",
        () => {
          waiting = waiting.filter((entry) => {
            if (entry.signal !== signal) return true;
            entry.skip();
            return false;
          });
        },
        { once: true },
      );
      pump();
      return Promise.all(promises).then(() => {
        const disposed = batches.get(key) !== controller;
        if (!disposed) {
          batches.delete(key);
          progress(null);
        }
        return { completed, failure, cancelled: signal.aborted, disposed };
      });
    },
  };
}

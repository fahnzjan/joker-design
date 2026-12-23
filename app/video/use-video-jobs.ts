import { useEffect, useMemo, useRef, useState } from "react";
import type { SavedBoard } from "../workspace";
import { videoDraft, type Draft } from "../workflow";
import { problem, videoRequest, type Clip, type VideoChoice, type videoIntent } from "./video-api";
import { createVideoPoller, pendingVideos, videoLimit } from "./video-jobs";

export type VideoJobs = ReturnType<typeof useVideoJobs>;

export function useVideoJobs(boards: SavedBoard[], update: (id: string, clip: Clip) => void) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(new Set<string>());
  const requests = useRef(new Set<string>());
  const pending = useMemo(() => pendingVideos(boards), [boards]);
  const [poller] = useState(() =>
    createVideoPoller(
      async (id, signal) => (await videoRequest("videos/" + id, signal)).json(),
      update,
      (id, error) => setErrors((prev) => ({ ...prev, [id]: problem(error) })),
    ),
  );
  const pendingKey = [...pending].sort().join(",");
  useEffect(() => {
    if (!pendingKey) {
      poller.tick(new Set());
      return;
    }
    const ids = new Set(pendingKey.split(","));
    const timer = setInterval(() => poller.tick(ids), 1000);
    return () => clearInterval(timer);
  }, [pendingKey, poller]);
  useEffect(() => {
    const live = requests.current;
    return () => {
      live.clear();
      poller.stop();
    };
  }, [poller]);

  function submit(
    route: VideoChoice,
    input: ReturnType<typeof videoIntent>,
    insert: (draft: Draft) => void,
  ) {
    if (requests.current.size + pending.size >= videoLimit)
      return "已有 8 个视频任务在进行，请稍后再试。";
    const id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const draft: Clip = {
      id,
      created: Date.now(),
      name: route.provider + " · " + route.model,
      status: "submitting",
      frames: 0,
      width: 0,
      height: 0,
    };
    requests.current.add(id);
    setSubmitting(new Set(requests.current));
    insert(videoDraft(draft, input.prompt, typeof input.ratio === "string" ? input.ratio : "16:9"));
    // Keep this one confirmed POST alive when the insert dialog closes. A
    // refresh during submission leaves a review notice, never a new POST.
    void videoRequest("videos", undefined, JSON.stringify(input))
      .then((response) => response.json())
      .then((clip: Clip) => {
        if (!/^[a-f0-9]{48}$/.test(clip?.id)) throw new Error("未收到有效的视频编号。");
        if (requests.current.has(id)) update(id, clip);
      })
      .catch((error) => {
        if (!requests.current.has(id)) return;
        const rejected = [400, 401, 403, 404, 429].includes(error?.status);
        update(id, {
          ...draft,
          status: rejected ? "failed" : "unknown",
          receipt: { code: "submit", message: problem(error), elapsed_ms: 0 },
        });
      })
      .finally(() => {
        if (requests.current.delete(id)) setSubmitting(new Set(requests.current));
      });
    return "";
  }
  function retry(id: string) {
    poller.retry(id);
    setErrors((prev) => ({ ...prev, [id]: "" }));
  }
  return { submit, retry, errors, submitting, full: pending.size + submitting.size >= videoLimit };
}

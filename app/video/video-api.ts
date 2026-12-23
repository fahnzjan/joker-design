import type { TimelineData } from "./timeline-model";
import type { NumberOptions } from "../models";

export type VideoChoice = {
  reshoot?: "file" | "url" | "needs_url";
  listing: string;
  model: string;
  provider: string;
  variant: string;
  durations?: NumberOptions;
  min?: number;
  max?: number;
  resolutions: string[];
  aspectRatios?: string[];
  ratios?: string[];
  defaultSeconds?: number;
  defaultResolution?: string;
  defaultRatio?: string;
  estimatedCredits?: number;
  audio: boolean;
  fixed_audio?: boolean;
};

type VideoReceipt = {
  code: string;
  message?: string;
  http?: number;
  elapsed_ms: number;
};

export type Clip = {
  receipt?: VideoReceipt;
  progress?: number;
  ratio?: string;
  id: string;
  name: string;
  created: number;
  status: "submitting" | "queued" | "in_progress" | "completed" | "failed" | "unknown";
  frames: number;
  width: number;
  height: number;
};

export function videoIntent(route: VideoChoice, form: FormData) {
  const prompt = form.get("prompt");
  return {
    variant: route.variant,
    prompt: typeof prompt === "string" ? prompt.trim() : "",
    ratio: form.get("ratio"),
    resolution: form.get("resolution"),
    seconds: Number(form.get("seconds")),
    ...(route.audio ? { audio: form.has("audio") } : {}),
  };
}

export function needsReview(clip: Clip) {
  return clip.status === "unknown" || clip.status === "submitting";
}

export function videoConfirmation(route: VideoChoice, seconds: number, clips: Clip[]) {
  const count = clips.filter(
    (c) => needsReview(c) && c.name === `${route.provider} · ${route.model}`,
  ).length;
  const warning = count
    ? `该商家和模型还有 ${count} 笔提交待核对。请先查商家任务和账单，避免重复付费。\n`
    : "";
  return (
    warning +
    `将向 ${route.provider} 的 ${route.model} 提交新的 ${seconds} 秒视频，可能产生费用。确认生成？`
  );
}

export function videoStatusText(clip: Clip) {
  if (isPending(clip)) return "";
  const reason = clip.receipt?.message;
  if (clip.status === "failed") return reason || "视频生成失败，请核对商家记录。";
  const fallback =
    clip.status === "submitting"
      ? "尚未确认提交结果，请稍后在画布的「添加视频」中刷新视频列表"
      : "历史记录无可用回执，无法确定是否受理";
  return (reason || fallback) + "。请先核对商家任务与账单，勿重复提交。";
}

export function isPending(clip: Clip) {
  return clip.status === "queued" || clip.status === "in_progress";
}

export function replacementBody(changes: Map<number, Blob>) {
  const body = new FormData();
  for (const [index, file] of changes) body.set(String(index), file, "frame");
  return body;
}

function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

export async function videoRequest(path: string, signal?: AbortSignal, body?: BodyInit) {
  const send = () =>
    fetch("/api/mira/" + path, {
      method: body ? "POST" : "GET",
      body,
      signal,
      redirect: "error",
      credentials: "same-origin",
      cache: "no-store",
      headers: body
        ? {
            "X-Mira-Request": "video",
            ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}),
          }
        : {},
    });
  let response = await send();
  // Retry only idempotent media reads, never job submission or polling.
  if (
    body === undefined &&
    (path.startsWith("videos?ids=") ||
      /^videos\/[^/]+\/(timing|waveform|frames\/\d+|sheets\/\d+)$/.test(path))
  ) {
    for (const ms of [250, 500, 1000, 2000, 4000]) {
      if (response.status !== 429) break;
      await response.body?.cancel();
      await delay(ms + Math.random() * 150, signal);
      response = await send();
    }
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw Object.assign(
      new Error(data?.error?.message || "视频服务不可用，请检查本地服务版本和登录状态。"),
      { status: response.status },
    );
  }
  return response;
}

export function problem(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "无法连接本地视频服务，请保留当前页面，待服务恢复后重试。";
}

export async function exportTimeline(
  timeline: TimelineData,
  resolution: string,
  fps: number,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  const body = JSON.stringify({ timeline, resolution, fps });
  const job = await (await videoRequest("video-exports", signal, body)).json();
  if (!/^[a-f0-9]{48}$/.test(job.id)) throw new Error("导出任务编号无效。");
  const path = "video-exports/" + job.id;
  let failures = 0;
  for (;;) {
    await delay(800, signal);
    const response = await videoRequest(path, signal).catch((error) => {
      if (signal.aborted || ++failures > 3) throw error;
    });
    if (!response) continue;
    failures = 0;
    const state = await response.json();
    if (state.status === "completed") return "/api/mira/" + path + "/download";
    if (state.status !== "running") throw new Error(state.error || "导出失败，请重试。");
    progress(state.progress);
  }
}

export async function loadFrameEdits(
  edits: Record<string, string>,
  frames: number,
  signal: AbortSignal,
) {
  const entries = Object.entries(edits);
  const changes = new Map<number, Blob>();
  if (entries.length > 16) throw new Error("画布替换帧数量超限。");
  for (const [key, src] of entries) {
    const index = Number(key);
    const asset = /^\/api\/mira\/workspace\/assets\/[a-f0-9]{64}$/.test(src);
    if (
      !/^(0|[1-9]\d{0,3})$/.test(key) ||
      index >= frames ||
      (!asset && !/^data:image\/(?:jpeg|png);base64,/.test(src))
    ) {
      throw new Error("画布替换帧记录无效。");
    }
    const res = await fetch(src, {
      signal,
      redirect: "error",
      credentials: asset ? "same-origin" : "omit",
    });
    if (!res.ok) throw new Error(`第 ${index + 1} 帧的替换图读取失败。`);
    const file = await res.blob();
    if (!/^image\/(jpeg|png)$/i.test(file.type) || !file.size || file.size > 12 * 1024 * 1024)
      throw new Error("保存的替换图格式或大小不正确。");
    changes.set(index, file);
  }
  return changes;
}

export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export type Span = { first: number; last: number };
export type SubtitleStyle = {
  font: "sans" | "serif" | "bold";
  fontSize: number;
  color: string;
  strokeWidth: number;
  strokeColor: string;
  backgroundColor: string;
  backgroundOpacity: number;
  position: "top" | "middle" | "bottom";
};
export type Subtitle = Span & { id?: string; text: string; style?: SubtitleStyle };

type SpeechSegment = { start: number; end: number; text: string };

export function mergeSpeech(
  cues: Subtitle[],
  speech: SpeechSegment[],
  times: number[],
  runs?: { start: number; end: number; offset: number }[],
) {
  if (runs)
    speech = runs.flatMap((run) =>
      speech
        .filter((segment) => segment.start < run.end && segment.end > run.start)
        .map((segment) => ({
          start: run.offset + Math.max(0, segment.start - run.start),
          end: run.offset + (Math.min(segment.end, run.end) - run.start),
          text: segment.text,
        })),
    );
  const merged = [...cues];
  let nextFrame = 0;
  let skipped = 0;
  for (const { start, end, text } of speech) {
    if (!text.trim() || start < 0 || start >= times[times.length - 1] || end <= start) continue;
    // Whisper's end is exclusive. Adjacent phrases can share a boundary inside a frame.
    const first = Math.max(nextFrame, frameAtTime(times, start + 0.000001));
    const last = frameAtTime(times, end - 0.000001);
    if (last < first) continue;
    nextFrame = last + 1;
    if (cues.some((cue) => first <= cue.last && last >= cue.first)) {
      skipped++;
      continue;
    }
    merged.push({ first, last, text: text.trim() });
  }
  return { merged: merged.sort((a, b) => a.first - b.first), skipped };
}

// Empty intervals are clickable too. The track uses inclusive frame indices.
export function subtitleSlots(cues: Subtitle[], frames: number) {
  const slots: Subtitle[] = [];
  let first = 0;
  for (const cue of cues) {
    if (first < cue.first) slots.push({ first, last: cue.first - 1, text: "" });
    slots.push(cue);
    first = cue.last + 1;
  }
  if (first < frames) slots.push({ first, last: frames - 1, text: "" });
  return slots;
}

export function newSubtitle(
  slot: Span,
  frame: number,
  range: Span | null,
  times?: number[] | null,
): Subtitle {
  if (range && range.first >= slot.first && range.last <= slot.last) return { ...range, text: "" };
  const first = Math.max(slot.first, Math.min(slot.last, frame));
  let last = first;
  if (times) {
    while (last < slot.last && times[last + 1] < times[first] + 2) last++;
  }
  return { first, last, text: "" };
}

// Our ZIP writer emits a single, comment-free directory (at most 120 entries).
// Check the end record before offering a file, even if the HTTP status was OK.
export async function frameArchive(response: Response, part: Span) {
  const file = await response.blob();
  const count = part.last - part.first + 1;
  const end = new DataView(await file.slice(-22).arrayBuffer());
  if (
    file.type !== "application/zip" ||
    end.byteLength !== 22 ||
    end.getUint32(0, true) !== 0x06054b50 ||
    end.getUint16(10, true) !== count ||
    end.getUint32(12, true) + end.getUint32(16, true) !== file.size - 22
  ) {
    throw new Error("压缩包不完整，请重新打包。");
  }
  return { file, count, part, name: `frames-${part.first + 1}-${part.last + 1}.zip` };
}

export const sheetSize = 48;
export const thumbWidth = 112;

// Leave at least three full frames visible in a phone-sized editing area.
export function defaultCellWidth(viewport: number) {
  return viewport > 0
    ? Math.max(64, Math.min(thumbWidth, Math.floor(viewport / 24) * 8))
    : thumbWidth;
}

export function railScroll(scroll: number, viewport: number, content: number) {
  // Safari can report positions outside the track during elastic scrolling.
  return Math.max(0, Math.min(scroll, content - viewport));
}

export function validTimes(value: unknown, count: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === count + 1 &&
    value[0] === 0 &&
    value.every((t, n) => Number.isFinite(t) && (!n || t > value[n - 1]))
  );
}

export function timecode(seconds: number) {
  const ms = Math.round(seconds * 1000);
  return (
    [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
      .map((v) => String(v).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
}

// The final entry is the exclusive end, never a frame itself.
export function frameAtTime(times: number[], seconds: number) {
  let lo = 0,
    hi = times.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= seconds) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function frameWindow(scroll: number, viewport: number, width: number, count: number) {
  const first = Math.max(0, Math.floor(scroll / width) - 4);
  return { first, length: Math.max(0, Math.min(count - first, Math.ceil(viewport / width) + 10)) };
}

export function zoomScroll(
  scroll: number,
  viewport: number,
  index: number,
  before: number,
  after: number,
  count: number,
) {
  const playhead = (index + 0.5) * before - scroll;
  const pivot = playhead >= 0 && playhead <= viewport ? playhead : viewport / 2;
  return Math.max(
    0,
    Math.min(count * after - viewport, ((scroll + pivot) * after) / before - pivot),
  );
}

export function frameAt(x: number, scroll: number, frames: number, width = thumbWidth) {
  return Math.max(0, Math.min(frames - 1, Math.floor((x + scroll) / width)));
}

export function spanBetween(a: number, b: number): Span {
  return { first: Math.min(a, b), last: Math.max(a, b) };
}

export function zipBatches(range: Span, clip: Pick<Clip, "width" | "height">) {
  // Matches the backend's conservative raw-pixel budget and file limit.
  const limit = Math.max(
    1,
    Math.min(120, Math.floor((128 * 1024 * 1024) / (4 * clip.width * clip.height))),
  );
  const parts: Span[] = [];
  for (let first = range.first; first <= range.last; first += limit)
    parts.push({ first, last: Math.min(range.last, first + limit - 1) });
  return parts;
}

export function rangeBody(changes: Map<number, Blob>, range: Span) {
  const body = replacementBody(
    new Map([...changes].filter(([i]) => i >= range.first && i <= range.last)),
  );
  body.set("first", String(range.first));
  body.set("last", String(range.last));
  return body;
}

// Fetch only this board's videos. The JPEG is display data, never part of a saved draft.
export async function videoNodePosters(ids: string[], signal: AbortSignal) {
  const list: { id: string; poster?: string }[] = await (
    await videoRequest("videos?ids=" + ids.join(","), signal)
  ).json();
  const covers = new Map<string, string>();
  for (const { id, poster } of list) {
    if (ids.includes(id) && poster?.startsWith("data:image/jpeg;base64,")) covers.set(id, poster);
  }
  return covers;
}

// The filmstrip uses equal-width frames, including for variable frame rates.
// Map each bar into that frame's actual time interval in the 1 ms peak data.
export function waveformPath(
  peaks: Uint8Array,
  times: number[],
  first: number,
  length: number,
  width: number,
  sourceFrames?: number[],
) {
  const bars = Math.floor(width / 3);
  let path = "";
  for (let frame = first; frame < first + length; frame++) {
    const source = sourceFrames?.[frame] ?? frame;
    const start = times[source] * 1000;
    const step = (times[source + 1] * 1000 - start) / bars;
    for (let i = 0; i < bars; i++) {
      const from = Math.floor(start + step * i);
      const to = Math.min(peaks.length, Math.max(from + 1, Math.floor(start + step * (i + 1))));
      let peak = 0;
      for (let n = from; n < to; n++) peak = Math.max(peak, peaks[n]);
      if (!peak) continue;
      const x = (frame - first) * width + Math.floor(((i + 0.5) * width) / bars);
      const height = Math.round(18 * Math.sqrt(peak / 255));
      path += `M${x} ${20 - height}v${2 * height}`;
    }
  }
  return path;
}

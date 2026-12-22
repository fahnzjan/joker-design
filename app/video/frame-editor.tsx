import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  ChevronDown,
  Film,
  Download,
  ListPlus,
  Play,
  Pause,
  Undo2,
  Redo2,
  RotateCcw,
  Scissors,
  SquareX,
  Trash2,
  Captions,
  Clapperboard,
  FileVideo,
  TriangleAlert,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  exportTimeline,
  frameAtTime,
  mergeSpeech,
  timecode,
  validTimes,
  download,
  loadFrameEdits,
  problem,
  replacementBody,
  videoRequest,
  videoStatusText,
  isPending,
  needsReview,
  rangeBody,
  videoIntent,
  videoConfirmation,
  type VideoChoice,
  type Clip,
  type Span,
  type Subtitle,
} from "./video-api";
import { createPortal } from "react-dom";
import { videoDraft, type Draft } from "../workflow";
import {
  changeFrame,
  changeSubtitles,
  changeVolume,
  clipVolume,
  createTimeline,
  dispatchTimeline,
  timelineHistory,
  appendTimeline,
  emptyTimeline,
  moveClip,
  type TimelineHistory,
  canSplit,
  editClip,
  playbackRuns,
  restoreSource,
  sequenceOf,
  type TimelineData,
  type TimelineAction,
} from "./timeline-model";
import { Timeline, useTimelineCache } from "./timeline";
import { SubtitleLayer, SubtitlePanel } from "./subtitle-editor";
import { VideoProgress } from "./video-progress";
import "./video.css";

function useRevokeURL(url?: string) {
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
}

function useFocusedFrame(path: string, focused: boolean) {
  const [state, setState] = useState<{ path: string; url?: string; error?: string }>();
  const frame = state?.path === path ? state : undefined;
  useRevokeURL(state?.url);
  const loaded = !!frame?.url;
  useEffect(() => {
    if (!focused || !path || loaded) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const file = await (await videoRequest(path, signal)).blob();
        if (!signal.aborted) setState({ path, url: URL.createObjectURL(file) });
      } catch (err) {
        if (!signal.aborted) setState({ path, error: problem(err) });
      }
    }
    const timer = setTimeout(load, 130);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, focused, loaded]);
  return frame;
}

// Seeking can display frame zero before the seek completes, and a delayed
// pause can expose the next frame. Only paint decoded frames inside the cut.
function SelectionPreview({
  player,
  start,
  firstEnd,
  end,
  runIndex,
}: {
  runIndex: number;
  player: React.RefObject<HTMLVideoElement | null>;
  start: number;
  firstEnd: number;
  end: number;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const video = player.current!;
    const canvas = surface.current!;
    const ctx = canvas.getContext("2d")!;
    function paint(time: number) {
      if (
        video.seeking ||
        video.readyState < 2 ||
        time < start - 0.000001 ||
        time >= end - 0.000001
      )
        return;
      if (!canvas.width || canvas.dataset.run !== String(runIndex)) {
        canvas.dataset.run = String(runIndex);
        const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }
    // Some engines omit the first frame callback on a seek. Prime only
    // the start; a corrective seek at the end can still show a stale image.
    function prime() {
      if (video.currentTime < firstEnd && (!video.paused || video.currentTime === start))
        paint(video.currentTime);
    }
    prime();
    video.addEventListener("seeked", prime);
    video.addEventListener("loadeddata", prime);
    const useFrames = typeof video.requestVideoFrameCallback === "function";
    let id: number;
    const next = () => {
      if (useFrames) {
        id = video.requestVideoFrameCallback((_, frame) => {
          paint(frame.mediaTime);
          next();
        });
      } else {
        id = requestAnimationFrame(() => {
          paint(video.currentTime);
          next();
        });
      }
    };
    next();
    return () => {
      video.removeEventListener("seeked", prime);
      video.removeEventListener("loadeddata", prime);
      if (useFrames) video.cancelVideoFrameCallback(id);
      else cancelAnimationFrame(id);
    };
  }, [player, start, firstEnd, end, runIndex]);
  return (
    <canvas className="canvas-player" ref={surface} width={0} height={0} aria-label="选区预览" />
  );
}

// A board can switch active nodes while its export is running.
export function useTimelineExport() {
  const [resolution, setResolution] = useState("1080p");
  const [fps, setFps] = useState(30);
  const [job, setJob] = useState<{ progress?: number; url?: string; error?: string }>({});
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!job.url) return;
    const timer = setTimeout(() => setJob({}), 30 * 60 * 1000);
    return () => clearTimeout(timer);
  }, [job.url]);
  async function start(timeline: TimelineData) {
    if (request.current) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setJob({ progress: 0 });
    try {
      const url = await exportTimeline(timeline, resolution, fps, ctrl.signal, (progress) =>
        setJob({ progress }),
      );
      setJob({ url });
    } catch (error) {
      if (!ctrl.signal.aborted) setJob({ error: problem(error) });
    } finally {
      request.current = null;
    }
  }
  return { resolution, setResolution, fps, setFps, start, ...job };
}

type Props = {
  clip: Clip;
  label: string;
  focused: boolean;
  poster?: string;
  draft: Draft;
  shared?: TimelineData;
  sharedHistory?: TimelineHistory;
  sharedCache: ReturnType<typeof useTimelineCache>;
  timelineExport: ReturnType<typeof useTimelineExport>;
  onShared: (history: TimelineHistory) => void;
  onTimeline: (timeline: TimelineData) => void;
  tools: HTMLDivElement | null;
  dock: HTMLDivElement | null;
  playbackButton?: Ref<HTMLButtonElement>;
  update: (clip: Clip) => void;
  insert: (draft: Draft) => void;
};

export function VideoReceiptNotice() {
  const [closed, setClosed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (closed || hovered || focused) return;
    const timer = setTimeout(() => setClosed(true), 8000);
    return () => clearTimeout(timer);
  }, [closed, hovered, focused]);
  if (closed) return null;
  return (
    <aside
      className="receipt-notice"
      aria-label="视频任务通知"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <TriangleAlert aria-hidden="true" size={20} />
      <div role="alert" aria-atomic="true">
        <strong>未收到任务回执</strong>
        <p>请核对商家记录，避免重复付款提交。</p>
      </div>
      <button type="button" aria-label="关闭视频任务通知" onClick={() => setClosed(true)}>
        <X size={16} />
      </button>
    </aside>
  );
}

export function VideoNode(props: Props) {
  const { clip, update, dock } = props;
  const [retry, setRetry] = useState(0);
  const [failure, setFailure] = useState("");
  const latest = useRef(update);
  useEffect(() => {
    latest.current = update;
  }, [update]);
  const valid = /^[a-f0-9]{48}$/.test(clip.id);
  useEffect(() => {
    if (!valid || !dock || !isPending(clip)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let inFlight = false;
    async function poll() {
      if (inFlight || signal.aborted) return;
      inFlight = true;
      try {
        const next: Clip = await (await videoRequest("videos/" + clip.id, signal)).json();
        if (signal.aborted) return;
        if (next.status !== clip.status) {
          clearInterval(timer);
          latest.current(next);
        }
      } catch (err) {
        clearInterval(timer);
        if (!signal.aborted) setFailure(problem(err));
      } finally {
        inFlight = false;
      }
    }
    const timer = setInterval(poll, 1000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [valid, clip.id, clip.status, dock, retry]);
  if (!valid) return <span>视频编号无效</span>;
  if (clip.status === "completed")
    return <FrameEditor key={clip.id + (props.shared ? "-shared" : "")} {...props} />;
  if (needsReview(clip)) return <Film size={28} />;
  if (isPending(clip) && !failure) return <VideoProgress queued={clip.status === "queued"} />;
  const label = failure ? "查询中断" : "生成失败";
  const message = failure || videoStatusText(clip);
  return (
    <>
      <Film size={28} />
      <span className="node-badge">{label}</span>
      {dock &&
        message &&
        createPortal(
          <div className="video-status">
            {message}
            {failure && (
              <button
                onClick={() => {
                  setFailure("");
                  setRetry((n) => n + 1);
                }}
              >
                重新查询
              </button>
            )}
          </div>,
          dock,
        )}
    </>
  );
}

function createPreviewMixer() {
  const context = new AudioContext();
  const gain = context.createGain();
  gain.connect(context.destination);
  // Each preloaded video can be connected to Web Audio only once.
  const sources = new WeakMap<HTMLVideoElement, MediaElementAudioSourceNode>();
  let active: MediaElementAudioSourceNode | undefined;
  return {
    update(el: HTMLVideoElement, volume: number) {
      if (active?.mediaElement !== el) {
        active?.disconnect();
        active = sources.get(el) ?? context.createMediaElementSource(el);
        sources.set(el, active);
        active.connect(gain);
      }
      if (context.state === "suspended") void context.resume();
      gain.gain.value = volume;
    },
    close() {
      void context.close();
    },
  };
}

function placeMenu(button: HTMLButtonElement) {
  const menu = button.popoverTargetElement;
  if (!(menu instanceof HTMLElement)) return;
  const rect = button.getBoundingClientRect();
  menu.style.right =
    Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - 302)) + "px";
  menu.style.bottom = window.innerHeight - rect.top + 10 + "px";
}

function VolumeControl({
  label,
  volume,
  disabled,
  preview,
  commit,
}: {
  label: string;
  volume: number;
  disabled: boolean;
  preview: (value?: number) => void;
  commit: (value: number | "mute") => void;
}) {
  const pointer = useRef<number | null>(null);
  const percent = Math.round(volume * 100);
  const action = (volume ? "静音" : "取消静音") + label;
  return (
    <div className="volume-control">
      <button
        type="button"
        aria-label={action}
        title={action}
        aria-pressed={!volume}
        disabled={disabled}
        onClick={() => commit("mute")}
      >
        {volume ? <Volume2 size={15} /> : <VolumeX size={15} />}
        {label}
      </button>
      <input
        type="range"
        aria-label={label + "音量"}
        aria-valuetext={percent + "%"}
        min={0}
        max={200}
        step={1}
        value={percent}
        disabled={disabled}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          pointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onChange={(e) => {
          const value = e.currentTarget.valueAsNumber / 100;
          if (pointer.current === null) commit(value);
          else preview(value);
        }}
        onPointerUp={(e) => {
          if (pointer.current !== e.pointerId) return;
          pointer.current = null;
          commit(e.currentTarget.valueAsNumber / 100);
        }}
        onLostPointerCapture={(e) => {
          if (pointer.current !== e.pointerId) return;
          pointer.current = null;
          preview();
        }}
      />
      <span>{percent}%</span>
    </div>
  );
}

function FrameEditor({
  clip,
  label,
  focused,
  poster,
  tools,
  dock,
  playbackButton,
  insert,
  draft,
  onTimeline,
  shared,
  sharedCache,
  sharedHistory,
  onShared,
  timelineExport,
}: Props) {
  const soundMenu = useId();
  const exportMenu = useId();
  const nodeTimeline = useMemo(
    () => draft.timeline ?? createTimeline(clip, undefined, draft.videoEdits, draft.videoSubtitles),
    [draft.timeline, clip, draft.videoEdits, draft.videoSubtitles],
  );
  const timeline = shared ?? nodeTimeline;
  const nodeVideo = nodeTimeline.tracks[0];
  const nodeReady = !!(nodeVideo.sources || (nodeVideo.source ?? nodeVideo.clips[0]).times);
  const [video, audio, subtitle] = timeline.tracks;
  const sequence = useMemo(() => sequenceOf(video), [video]);
  const { times, frames, sourceFrames, parts, frameParts } = sequence;
  const [selectedId, setSelectedId] = useState<string>();
  const selectedIndex = parts.findIndex((part) => part.clip.id === selectedId);
  const selected = parts[selectedIndex];
  const [volumeDrag, setVolumeDrag] = useState<{ id: string | null; value: number }>();
  const trackVolume = volumeDrag?.id === null ? volumeDrag.value : (audio.volume ?? 1);
  const levels = useMemo(
    () =>
      video.clips.map((clip, i) =>
        volumeDrag?.id === clip.id ? volumeDrag.value : clipVolume(timeline, i),
      ),
    [timeline, video, volumeDrag],
  );
  const gains = useMemo(() => levels.map((level) => level * trackVolume), [levels, trackVolume]);
  const subtitles = subtitle.clips;
  const [selectedCueId, setSelectedCueId] = useState<string>();
  const selectedCue = subtitles.find((cue) => cue.id === selectedCueId);
  const nodeBase = "videos/" + clip.id;
  const [previous, setPrevious] = useState<ReturnType<typeof timelineHistory>>();
  const history = timelineHistory(timeline, shared ? sharedHistory : previous);
  const [timingFailed, setTimingFailed] = useState(false);
  const nodePart = parts.find(
    (part) => part.clip.label === label && part.clip.sourceId === clip.id,
  );
  const [cursor, setIndex] = useState(nodePart?.first ?? 0);
  const [showNode, setShowNode] = useState(!!shared && !nodePart);
  const index = Math.max(0, Math.min(cursor, frames - 1));
  const [selection, setRange] = useState<Span | null>(null);
  const range = selection && selection.last < frames ? selection : null;
  const runs = useMemo(() => playbackRuns(sequence, range), [sequence, range]);
  const [runIndex, setRunIndex] = useState(0);
  const run = runs[runIndex] ?? runs[0];
  const currentPart = parts[frameParts[index]];
  const source = currentPart?.media ?? sequence.media;
  const rangeSource = range ? parts[frameParts[range.first]].media : source;
  const base = "videos/" + source.sourceId;
  const { edits } = source;
  const playingSource = parts[frameParts[run?.first]]?.media ?? source;
  const sourceTimes = playingSource.times;
  const [editingCue, setEditingCue] = useState<Subtitle>();
  const [subtitleNotice, setSubtitleNotice] = useState("");
  useEffect(() => {
    if (!subtitleNotice) return;
    const timer = setTimeout(() => setSubtitleNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [subtitleNotice]);
  const [loaded, setLoaded] = useState<{ edits?: typeof edits; files: Map<number, Blob> }>(() => ({
    files: new Map(),
  }));
  const [restoreError, setRestoreError] = useState<{ edits: typeof edits; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const restoring = loaded.edits !== edits;
  const changes = restoring ? new Map<number, Blob>() : loaded.files;
  const [reshooting, setReshooting] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [output, setOutput] = useState<{ source: typeof source; url: string }>();
  useRevokeURL(output?.url);
  const result = output?.source === source ? output.url : undefined;
  const [preview, setPreview] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const mixer = useRef<ReturnType<typeof createPreviewMixer> | null>(null);
  const finished = useRef(false);
  const position = preview && times ? Math.min(playhead, frames - 1) : index;
  const playingVolume = gains[frameParts[position]] ?? 1;
  const showSubtitles = focused && !showNode && !!times && !!subtitles.length;
  const nextCaption = showSubtitles ? subtitles.findIndex((cue) => cue.last >= position) : -1;
  const request = useRef<AbortController | null>(null);
  const localCache = useTimelineCache();
  const cache = shared ? sharedCache : localCache;
  const sourceIndex = sourceFrames[index];
  const replaced = edits?.[sourceIndex];
  const path = showNode
    ? nodeBase + "/frames/0"
    : replaced || !frames
      ? ""
      : base + "/frames/" + sourceIndex;
  const frame = useFocusedFrame(path, focused && !preview);
  const current = !showNode && changes.has(sourceIndex) ? replaced : frame?.url;
  const picture = focused
    ? (current ??
      (showNode || (sourceIndex === 0 && source.sourceId === clip.id) ? poster : undefined))
    : (poster ?? current);
  const disabled = !!progress || restoring;
  const locked = disabled || preview;
  const start = sourceTimes?.[run?.from] ?? 0;
  const bounded =
    !!run && (run.from !== 0 || run.to !== playingSource.frames || !!range || runs.length > 1);
  const end = bounded ? sourceTimes?.[run.to] : undefined;
  const splittable = !!times && canSplit(selected, position);

  function dispatch(action: TimelineAction, joining?: TimelineData, target?: number) {
    const stack = joining && !shared ? timelineHistory(joining) : history;
    const next = dispatchTimeline(stack, action);
    if (next === stack) return;
    const changed = action === "undo" ? next.redo.at(-1) : next.undo.at(-1);
    setShowNode(false);
    if (selectedCue && (action === "undo" || action === "redo")) {
      const restored = next.current.tracks[2].clips.find((cue) => cue.id === selectedCue.id);
      if (
        restored &&
        (restored.first !== selectedCue.first || restored.last !== selectedCue.last)
      ) {
        exitPreview();
        setIndex(restored.first);
      }
    }
    if (!changed?.volumeOnly && next.current.tracks[0] !== video) {
      setSelectedCueId(undefined);
      exitPreview();
      setOutput(undefined);
      if (next.current.tracks[0].clips !== video.clips) {
        setRange(null);
        setRunIndex(0);
        const updated = sequenceOf(next.current.tracks[0]);
        const focus = joining ? joining.tracks[0].clips.length : target;
        if (focus !== undefined) {
          const added = updated.parts[focus];
          setIndex(added.first);
          setSelectedId(added.clip.id);
        } else setIndex(Math.max(0, Math.min(position, updated.frames - 1)));
      }
    }
    setSubtitleNotice("");
    if (shared || joining) onShared(next);
    else {
      setPrevious(next);
      onTimeline(next.current);
    }
    return next.current;
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !focused ||
      !dock ||
      disabled ||
      volumeDrag ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      document.querySelector("dialog[open], .video-dock [data-dragging=true], .clip-insertion")
    )
      return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("textarea, select, input:not([type=range])"))
    )
      return;
    if (!event.metaKey && !event.ctrlKey) {
      if (selectedCue && !event.repeat && (event.key === "Delete" || event.key === "Backspace")) {
        event.preventDefault();
        dispatch(changeSubtitles(timeline, { cue: selectedCue }));
        return;
      }
      if (!selected || event.shiftKey || !times || event.repeat) return;
      const split = event.key.toLowerCase() === "s";
      if (split ? !splittable : event.key !== "Delete" && event.key !== "Backspace") return;
      event.preventDefault();
      dispatch(
        editClip(
          timeline,
          selected.clip.id,
          split ? { type: "split", frame: position } : { type: "delete" },
        ),
      );
      return;
    }
    if (event.key.toLowerCase() !== "z") return;
    const action = event.shiftKey ? "redo" : "undo";
    if (!history[action].length) return;
    event.preventDefault();
    dispatch(action);
  });
  useEffect(() => {
    if (!focused || !dock) return;
    const down = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [focused, dock]);

  // A closing dock remains mounted for its exit. Stop playback immediately.
  useLayoutEffect(() => {
    if (!tools) player.current?.pause();
  }, [tools]);

  useEffect(() => {
    if (!dock) return;
    return () => {
      setEditingCue(undefined);
      setVolumeDrag(undefined);
      setReshooting(false);
      setPreview(false);
      setPlaying(false);
    };
  }, [dock]);

  const initialize = useEffectEvent((value: number[]) => {
    onTimeline(createTimeline(clip, value, draft.videoEdits, draft.videoSubtitles));
  });
  useEffect(() => {
    if (!dock || !focused || nodeReady || timingFailed) return;
    const ctrl = new AbortController();
    videoRequest(nodeBase + "/timing", ctrl.signal)
      .then((r) => r.json())
      .then((value) => {
        if (ctrl.signal.aborted) return;
        if (validTimes(value, clip.frames)) initialize(value);
        else setTimingFailed(true);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setTimingFailed(true);
      });
    return () => ctrl.abort();
  }, [nodeBase, clip.frames, dock, focused, nodeReady, timingFailed]);

  // Native media fragments bound playback even when animation frames are throttled.
  // Also enforce the end here for browsers that only honor the start time.
  const syncPlayer = useCallback(
    (el: HTMLVideoElement) => {
      if (!sourceTimes || !run || el !== player.current || el.seeking || finished.current) return;
      const last = sourceTimes[run.to - 1];
      const stop = end === undefined ? Infinity : end - Math.min(0.008, (end - last) / 4);
      if (el.ended || el.currentTime >= stop) {
        const next = runs[runIndex + 1];
        if (next) {
          el.pause();
          setRunIndex(runIndex + 1);
          setPlayhead(next.first);
        } else {
          finished.current = true;
          el.pause();
          if (end !== undefined && el.currentTime >= end) el.currentTime = (last + end) / 2;
          setPlayhead(run.last);
          setPlaying(false);
        }
        return;
      }
      const n = run.first + frameAtTime(sourceTimes, el.currentTime) - run.from;
      setPlayhead(Math.max(run.first, Math.min(run.last, n)));
    },
    [sourceTimes, run, runs, runIndex, end, setRunIndex, setPlayhead, setPlaying],
  );

  useEffect(() => {
    const el = player.current;
    if (!preview || !playing || !el || !times) return;
    let raf = 0;
    function follow() {
      syncPlayer(el!);
      if (!el!.paused) raf = requestAnimationFrame(follow);
    }
    follow();
    return () => cancelAnimationFrame(raf);
  }, [preview, playing, times, syncPlayer]);

  useLayoutEffect(() => {
    if (!preview || !dock || typeof AudioContext === "undefined") return;
    mixer.current = createPreviewMixer();
    return () => {
      mixer.current?.close();
      mixer.current = null;
    };
  }, [preview, dock]);

  useLayoutEffect(() => {
    const el = player.current;
    if (!preview || !dock || !el) return;
    if (mixer.current) mixer.current.update(el, playingVolume);
    else el.volume = Math.min(1, playingVolume);
  }, [preview, dock, runIndex, playingVolume]);

  useLayoutEffect(() => {
    const el = player.current;
    if (!preview || !focused || !el) return;
    void el.play().catch((err) => {
      if (player.current === el && err.name !== "AbortError")
        setError("无法播放，请检查视频格式。");
    });
  }, [preview, runIndex, focused]);

  function beginPreview() {
    setShowNode(false);
    finished.current = false;
    setRunIndex(0);
    setPlayhead(range?.first ?? 0);
    setPreview(true);
  }
  function playback() {
    if (!preview) {
      beginPreview();
    } else if (player.current?.paused) {
      const el = player.current;
      if (finished.current || el.ended) {
        finished.current = false;
        if (runIndex) return beginPreview();
        el.currentTime = start;
        setPlayhead(range?.first ?? 0);
      }
      void el.play().catch((err) => {
        if (player.current === el && err.name !== "AbortError")
          setError("无法播放，请检查视频格式。");
      });
    } else {
      player.current?.pause();
    }
  }
  function exitPreview() {
    setPreview(false);
    setPlaying(false);
  }

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!restoring || !dock) return;
    const ctrl = new AbortController();
    loadFrameEdits(edits ?? {}, source.frames, ctrl.signal)
      .then((files) => {
        if (!ctrl.signal.aborted) setLoaded({ edits, files });
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) setRestoreError({ edits, message: problem(err) });
      });
    return () => ctrl.abort();
  }, [dock, restoring, edits, source.frames, attempt]);
  useEffect(() => {
    if (!Object.values(edits ?? {}).some((src) => src.startsWith("data:"))) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edits]);

  function select(n: number, span: Span | null, pick = false) {
    setShowNode(false);
    setSelectedCueId(undefined);
    if (pick) setSelectedId(parts.find((part) => n >= part.first && n <= part.last)?.clip.id);
    setRunIndex(0);
    setIndex(n);
    setRange(span);
    setPlaying(false);
    setReshooting(false);
    setPreview(false);
    setError("");
  }
  function pickSubtitle(cue: Subtitle, frame: number, span?: Span) {
    select(frame, null);
    setSelectedId(undefined);
    setSelectedCueId(cue.id);
    if (span) dispatch(changeSubtitles(timeline, { cue, next: { ...cue, ...span } }));
  }
  async function operation(label: string, work: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setSubtitleNotice("");
    setProgress(label);
    setError("");
    try {
      await work(ctrl.signal);
    } catch (err) {
      if (!ctrl.signal.aborted) setError(problem(err));
    } finally {
      request.current = null;
      setProgress("");
    }
  }
  function generateSubtitles() {
    if (!times || !sourceTimes) return;
    void operation("正在识别整段视频的人声…", async (signal) => {
      const spans = playbackRuns(sequence, null);
      let merged: Subtitle[] = subtitles;
      let skipped = 0;
      for (const id of new Set(parts.map((part) => part.media.sourceId))) {
        const speech = await (
          await videoRequest("videos/" + id + "/subtitles", signal, "{}")
        ).json();
        signal.throwIfAborted();
        const intervals = spans.flatMap((span) => {
          const media = parts[frameParts[span.first]].media;
          if (media.sourceId !== id || !media.times) return [];
          return [
            { start: media.times[span.from], end: media.times[span.to], offset: times[span.first] },
          ];
        });
        const result = mergeSpeech(merged, speech, times, intervals);
        merged = result.merged;
        skipped += result.skipped;
      }
      const added = merged.length - subtitles.length;
      if (added) dispatch(changeSubtitles(timeline, { merged }));
      setSubtitleNotice(
        added || skipped
          ? `新增 ${added} 条字幕。` + (skipped ? `已跳过与现有字幕重叠的 ${skipped} 条。` : "")
          : "未识别到清晰人声，可以手动添加字幕。",
      );
    });
  }
  function exportClip() {
    void operation("正在合成视频…", async (signal) => {
      const response = await videoRequest(base + "/export", signal, replacementBody(changes));
      const output = await response.blob();
      signal.throwIfAborted();
      setOutput({ source, url: URL.createObjectURL(output) });
      if (!range || times) beginPreview();
      download(output, "edited.mp4");
    });
  }
  return (
    <>
      <div className="video-stage" data-subtitles={showSubtitles || undefined}>
        {!frames && !showNode ? (
          <span>时间轴为空</span>
        ) : preview && dock ? (
          <>
            {runs.slice(runIndex, runIndex + 2).map((span, offset) => {
              const i = frameParts[span.first];
              const { media, clip: part } = parts[i];
              const active = offset === 0;
              const from = media.times?.[span.from] ?? 0;
              const to = media.times?.[span.to];
              const fragment =
                to !== undefined && (span.from || span.to !== media.frames || range)
                  ? `#t=${from.toFixed(6)},${to.toFixed(6)}`
                  : "";
              const url = output?.source === media ? output.url : media.sourceUrl;
              return (
                <video
                  key={runIndex + offset}
                  ref={active ? player : undefined}
                  className="canvas-player"
                  playsInline
                  preload="auto"
                  disablePictureInPicture
                  src={url + fragment}
                  aria-hidden={!active}
                  style={!active || end !== undefined ? { opacity: 0 } : undefined}
                  onLoadedMetadata={(e) => {
                    e.currentTarget.playbackRate = part.speed;
                    if (from) e.currentTarget.currentTime = from;
                  }}
                  onPlay={() => {
                    if (active) setPlaying(true);
                  }}
                  onPause={(e) => {
                    if (active) {
                      setPlaying(false);
                      syncPlayer(e.currentTarget);
                    }
                  }}
                  onSeeked={(e) => syncPlayer(e.currentTarget)}
                  onTimeUpdate={(e) => syncPlayer(e.currentTarget)}
                  onEnded={(e) => syncPlayer(e.currentTarget)}
                  onError={() => {
                    if (active) {
                      exitPreview();
                      setError("当前浏览器无法播放此视频，仍可逐帧查看。");
                    }
                  }}
                />
              );
            })}
            {sourceTimes && end !== undefined && (
              <>
                {runIndex === 0 && index === runs[0].first && picture && (
                  <img className="canvas-frame" src={picture} alt="" draggable={false} />
                )}
                <SelectionPreview
                  runIndex={runIndex}
                  player={player}
                  start={start}
                  firstEnd={sourceTimes[run.from + 1]}
                  end={end}
                />
              </>
            )}
          </>
        ) : picture ? (
          <img
            className="canvas-frame"
            draggable={false}
            src={picture}
            alt={picture === poster ? label + " 首图" : `视频第 ${index + 1} 帧`}
          />
        ) : (
          <span>{focused ? frame?.error || "正在读取帧…" : <Film size={28} />}</span>
        )}
        {nextCaption >= 0 &&
          subtitles
            .slice(nextCaption, nextCaption + 3)
            .map((cue) => (
              <SubtitleLayer
                key={cue.id}
                cue={cue}
                resolution={timelineExport.resolution}
                visible={cue.first <= position}
              />
            ))}
      </div>
      {tools &&
        createPortal(
          <>
            <button
              type="button"
              disabled={disabled || !nodeReady || !nodeVideo.clips.length}
              title="将该节点的剪辑追加到画布时间轴"
              onClick={() => {
                const target = shared ?? emptyTimeline(nodeTimeline);
                dispatch(appendTimeline(target, nodeTimeline, label), target);
              }}
            >
              <ListPlus size={16} />
              加入时间轴
            </button>
            <a
              href={"/api/mira/" + nodeBase + "/source"}
              download="source.mp4"
              title="下载原片"
              aria-label="下载原片"
            >
              <Download size={16} />
              下载原片
            </a>
          </>,
          tools,
        )}
      {dock &&
        createPortal(
          <>
            <Timeline
              cache={cache}
              timeline={timeline}
              sequence={sequence}
              gains={gains}
              selectedId={selectedId}
              options={
                <div className="clip-files">
                  {!!frames && times && (
                    <>
                      <button
                        type="button"
                        className="sound-button"
                        data-muted={!trackVolume}
                        aria-label="音轨音量设置"
                        popoverTarget={soundMenu}
                        onClick={(e) => placeMenu(e.currentTarget)}
                        title={"音轨音量 " + Math.round(trackVolume * 100) + "%"}
                      >
                        {trackVolume ? <Volume2 size={16} /> : <VolumeX size={16} />}
                        <span>{Math.round(trackVolume * 100)}%</span>
                        <ChevronDown size={12} />
                      </button>
                      <div popover="auto" id={soundMenu} className="clip-menu">
                        <VolumeControl
                          label="音轨"
                          volume={trackVolume}
                          disabled={disabled}
                          preview={(value) =>
                            setVolumeDrag(value === undefined ? undefined : { id: null, value })
                          }
                          commit={(value) => {
                            setVolumeDrag(undefined);
                            dispatch(changeVolume(timeline, null, value));
                          }}
                        />
                      </div>
                    </>
                  )}
                  {timelineExport.progress !== undefined ? (
                    <output className="export-progress">
                      <progress aria-label="导出进度" max={100} value={timelineExport.progress} />
                      {timelineExport.progress}%
                    </output>
                  ) : (
                    <>
                      {timelineExport.url && (
                        <a
                          href={timelineExport.url}
                          download="timeline.mp4"
                          aria-label="下载 MP4"
                          title="下载上次导出的 MP4，30 分钟内有效"
                        >
                          <Download size={15} />
                          <span>下载 MP4</span>
                        </a>
                      )}
                      <div className="export-buttons">
                        <button
                          type="button"
                          disabled={disabled || !frames || !times}
                          title={`导出 MP4 · ${timelineExport.resolution} · ${timelineExport.fps} fps`}
                          onClick={() => timelineExport.start(timeline)}
                        >
                          <Download size={15} />
                          导出
                        </button>
                        <button
                          type="button"
                          popoverTarget={exportMenu}
                          onClick={(e) => placeMenu(e.currentTarget)}
                          aria-label="导出设置"
                          title="导出设置"
                        >
                          <ChevronDown size={14} />
                        </button>
                      </div>
                      <div popover="auto" id={exportMenu} className="clip-menu">
                        <strong>
                          导出设置 <small>MP4</small>
                        </strong>
                        <label>
                          分辨率
                          <select
                            aria-label="导出分辨率"
                            value={timelineExport.resolution}
                            onChange={(e) => timelineExport.setResolution(e.target.value)}
                          >
                            <option>720p</option>
                            <option>1080p</option>
                          </select>
                        </label>
                        <label>
                          帧率
                          <select
                            aria-label="导出帧率"
                            value={timelineExport.fps}
                            onChange={(e) => timelineExport.setFps(Number(e.target.value))}
                          >
                            {[24, 25, 30, 60].map((rate) => (
                              <option key={rate} value={rate}>
                                {rate} fps
                              </option>
                            ))}
                          </select>
                        </label>
                        {result && (
                          <a href={result} download="edited.mp4" title="下载合成视频">
                            <FileVideo size={16} />
                            下载合成视频
                          </a>
                        )}
                        {frames > 0 && changes.size > 0 && (
                          <button disabled={disabled} onClick={exportClip}>
                            {frames === source.frames && runs.length === 1
                              ? "合成导出"
                              : "原片换帧导出"}{" "}
                            · 已换 {changes.size} 帧
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              }
              selectedCueId={selectedCueId}
              pickSubtitle={pickSubtitle}
              pick={(id, n) => {
                setSelectedId(id);
                select(n, null);
              }}
              moveClip={(id, target) => dispatch(moveClip(timeline, id, target), undefined, target)}
              trim={(id, edge, frame) =>
                dispatch(editClip(timeline, id, { type: "trim", edge, frame }))
              }
              label={shared ? "画布时间轴" : label}
              timingFailed={timingFailed && !shared}
              playing={playing}
              focused={focused}
              disabled={disabled}
              editSubtitle={(cue) => {
                player.current?.pause();
                if (cue.text) pickSubtitle(cue, Math.max(cue.first, Math.min(position, cue.last)));
                setEditingCue(cue);
              }}
              restoring={restoring}
              index={position}
              range={range}
              select={select}
            >
              <div className="clip-actions" role="group" aria-label="剪辑工具">
                <button
                  aria-label="撤销"
                  title="撤销 (⌘/Ctrl+Z)"
                  aria-keyshortcuts="Meta+Z Control+Z"
                  disabled={disabled || !history.undo.length}
                  onClick={() => dispatch("undo")}
                >
                  <Undo2 size={16} />
                </button>
                <button
                  aria-label="重做"
                  title="重做 (⌘/Ctrl+Shift+Z)"
                  aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z"
                  disabled={disabled || !history.redo.length}
                  onClick={() => dispatch("redo")}
                >
                  <Redo2 size={16} />
                </button>
                <span className="tool-divider" />
                <button
                  aria-label="分割"
                  disabled={disabled || !splittable}
                  title="在播放头处分割 (S)"
                  aria-keyshortcuts="S"
                  onClick={() =>
                    selected &&
                    dispatch(
                      editClip(timeline, selected.clip.id, { type: "split", frame: position }),
                    )
                  }
                >
                  <Scissors size={16} />
                  <span>分割</span>
                </button>
                <button
                  disabled={disabled || !selected || !times}
                  aria-label="删除片段"
                  title="波纹删除片段 (Delete / Backspace)"
                  aria-keyshortcuts="Delete Backspace"
                  onClick={() =>
                    selected && dispatch(editClip(timeline, selected.clip.id, { type: "delete" }))
                  }
                >
                  <Trash2 size={16} />
                </button>
                {!frames && !shared && (
                  <button onClick={() => dispatch(restoreSource(timeline))}>恢复原片</button>
                )}
                <span className="tool-divider" />
                <button
                  aria-label="片段重拍"
                  disabled={disabled || !range || runs.length > 1}
                  onClick={() => {
                    if (preview) exitPreview();
                    setError("");
                    setReshooting(true);
                  }}
                  title={
                    !range
                      ? "点击一帧或拖选片段后重拍"
                      : runs.length > 1
                        ? "请选取原片中连续的画面重拍"
                        : "用 AI 重新拍摄选中片段"
                  }
                  aria-haspopup="dialog"
                >
                  <Clapperboard size={16} />
                  <span>片段重拍</span>
                </button>
                {range && (
                  <button
                    disabled={disabled}
                    onClick={() => select(position, null)}
                    aria-label="取消选区"
                    title="取消选区，恢复整片播放"
                  >
                    <SquareX size={16} />
                  </button>
                )}
                <button
                  aria-label="一键生成字幕"
                  disabled={disabled || !times || !frames}
                  onClick={generateSubtitles}
                  title="识别时间轴中的人声，保留已有字幕"
                >
                  <Captions size={16} />
                  <span>一键生成字幕</span>
                </button>
                {changes.has(sourceIndex) && (
                  <button
                    disabled={locked || !times}
                    title="还原此帧"
                    aria-label="还原此帧"
                    onClick={() => {
                      dispatch(
                        changeFrame(timeline, sourceIndex, undefined, currentPart.clip.sourceKey),
                      );
                    }}
                  >
                    <RotateCcw size={16} />
                  </button>
                )}
                {selected && (
                  <VolumeControl
                    key={selected.clip.id}
                    label="片段"
                    volume={levels[selectedIndex]}
                    disabled={disabled}
                    preview={(value) =>
                      setVolumeDrag(
                        value === undefined ? undefined : { id: selected.clip.id, value },
                      )
                    }
                    commit={(value) => {
                      setVolumeDrag(undefined);
                      dispatch(changeVolume(timeline, selected.clip.id, value));
                    }}
                  />
                )}
              </div>
              <div className="clip-transport">
                <button
                  ref={playbackButton}
                  disabled={disabled || !frames || (!!range && !times)}
                  onClick={playback}
                  aria-keyshortcuts="Space"
                  aria-label={
                    playing
                      ? "暂停"
                      : range
                        ? "播放选区"
                        : result
                          ? "播放合成视频"
                          : bounded || shared
                            ? "播放时间轴"
                            : "播放原片"
                  }
                >
                  {playing ? (
                    <Pause size={15} fill="currentColor" />
                  ) : (
                    <Play size={15} fill="currentColor" />
                  )}
                </button>
                {times ? (
                  <span>
                    <strong>{timecode(times[position])}</strong> / {timecode(times[frames])}
                  </span>
                ) : (
                  <strong>
                    第 {index + 1} / {source.frames} 帧
                  </strong>
                )}
              </div>
              {selectedCue && (
                <SubtitlePanel
                  cue={selectedCue}
                  disabled={disabled}
                  close={() => setSelectedCueId(undefined)}
                  edit={() => {
                    player.current?.pause();
                    setEditingCue(selectedCue);
                  }}
                  update={(style, all) => {
                    if (position < selectedCue.first || position > selectedCue.last)
                      pickSubtitle(selectedCue, selectedCue.first);
                    dispatch(
                      changeSubtitles(timeline, { style, target: all ? null : selectedCue.id }),
                    );
                  }}
                />
              )}
            </Timeline>
            {timelineExport.error && <p role="alert">{timelineExport.error}</p>}
            {editingCue && (
              <SubtitleDialog
                cue={editingCue}
                cues={subtitles}
                frames={frames}
                close={() => setEditingCue(undefined)}
                save={(next) => {
                  const updated = dispatch(changeSubtitles(timeline, { cue: editingCue, next }));
                  setEditingCue(undefined);
                  if (next) {
                    const saved = (updated ?? timeline).tracks[2].clips.find(
                      (cue) => cue.first === next.first,
                    );
                    if (saved) pickSubtitle(saved, saved.first);
                  }
                }}
              />
            )}
            {timingFailed && !nodeReady && (
              <p role="alert">
                无法读取视频时间刻度。
                <button onClick={() => setTimingFailed(false)}>重新读取</button>
              </p>
            )}
            {focused && !preview && picture && frame?.error && <p role="alert">{frame.error}</p>}
            {reshooting && range && !preview && (
              <ReshootDialog
                ratio={rangeSource.ratio ?? clip.width / clip.height}
                range={range}
                times={times ?? null}
                busy={!!progress}
                error={error}
                close={() => {
                  setReshooting(false);
                  setError("");
                }}
                submit={(input) => {
                  if (locked || !range) return;
                  void operation("正在提交重拍…", async (signal) => {
                    const files =
                      rangeSource === source
                        ? changes
                        : await loadFrameEdits(rangeSource.edits ?? {}, rangeSource.frames, signal);
                    const body = rangeBody(files, {
                      first: sourceFrames[range.first],
                      last: sourceFrames[range.last],
                    });
                    body.set("intent", JSON.stringify(input));
                    const response = await videoRequest(
                      "videos/" + rangeSource.sourceId + "/reshoot",
                      signal,
                      body,
                    );
                    const next: Clip = await response.json();
                    signal.throwIfAborted();
                    setReshooting(false);
                    insert(videoDraft(next, input.prompt, String(input.ratio)));
                  });
                }}
              />
            )}
            {!reshooting && error && <p role="alert">{error}</p>}
            {restoring &&
              (restoreError && restoreError.edits === edits ? (
                <p role="alert">
                  {restoreError.message}
                  <button
                    onClick={() => {
                      setRestoreError(undefined);
                      setAttempt((n) => n + 1);
                    }}
                  >
                    重新读取换帧
                  </button>
                </p>
              ) : (
                <p role="status">正在读取替换图…</p>
              ))}
            {(progress || subtitleNotice) && <output>{progress || subtitleNotice}</output>}
          </>,
          dock,
        )}
    </>
  );
}

function SubtitleDialog({
  cue,
  cues,
  frames,
  close,
  save,
}: {
  cue: Subtitle;
  cues: Subtitle[];
  frames: number;
  close: () => void;
  save: (next?: Subtitle) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const title = cue.text ? "编辑字幕" : "添加字幕";
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  return (
    <dialog className="clip-dialog video-composer" ref={dialog} aria-label={title} onCancel={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const first = Number(data.get("first")) - 1;
          const last = Number(data.get("last")) - 1;
          const text = String(data.get("text")).trim();
          if (!text) return setError("请输入字幕内容。");
          if (last < first) return setError("结束帧不能早于开始帧。");
          if (cues.some((other) => other !== cue && first <= other.last && last >= other.first)) {
            return setError("这段时间已有字幕，请调整起止帧。");
          }
          save({ first, last, text });
        }}
      >
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label="关闭字幕编辑" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <textarea
          name="text"
          aria-label="字幕内容"
          placeholder="输入字幕内容"
          rows={3}
          required
          autoFocus
          defaultValue={cue.text}
          maxLength={240}
        />
        <div className="subtitle-frames">
          <label>
            开始帧
            <input
              type="number"
              name="first"
              min={1}
              max={frames}
              defaultValue={cue.first + 1}
              required
            />
          </label>
          <label>
            结束帧
            <input
              type="number"
              name="last"
              min={1}
              max={frames}
              defaultValue={cue.last + 1}
              required
            />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          {cue.text && (
            <button type="button" onClick={() => save()}>
              删除字幕
            </button>
          )}
          <button className="primary">保存字幕</button>
        </footer>
      </form>
    </dialog>
  );
}

function ReshootDialog({
  ratio: sourceRatio,
  range,
  times,
  busy,
  error,
  close,
  submit,
}: {
  ratio: number;
  range: Span;
  times?: number[] | null;
  busy: boolean;
  error: string;
  close: () => void;
  submit: (input: ReturnType<typeof videoIntent>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<VideoChoice[]>();
  const [failure, setFailure] = useState("");
  const [variant, setVariant] = useState("");
  const routes = catalog?.filter((r) => r.reshoot === "file" || r.reshoot === "url");
  const route = routes?.find((r) => r.variant === variant) ?? routes?.[0];
  const duration = times && times[range.last + 1] - times[range.first];
  const frames =
    range.first === range.last
      ? `第 ${range.first + 1} 帧`
      : `第 ${range.first + 1}–${range.last + 1} 帧`;
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    videoRequest("video-models", ctrl.signal)
      .then((r) => r.json())
      .then((data) => {
        if (!ctrl.signal.aborted) setCatalog(data);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) setFailure(problem(err));
      });
    return () => ctrl.abort();
  }, []);
  const ratio = route?.ratios.reduce((best, candidate) => {
    const distance = (value: string) => {
      const [w, h] = value.split(":").map(Number);
      return Math.abs(w / h - sourceRatio);
    };
    return distance(candidate) < distance(best) ? candidate : best;
  });
  return (
    <dialog
      className="clip-dialog reshoot-dialog video-composer"
      aria-label="片段重拍"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!route || busy || range.last < range.first) return;
          const input = videoIntent(route, new FormData(e.currentTarget));
          if (!input.prompt) return;
          const mode = route.reshoot === "url" ? "通过 15 分钟有效的临时链接发送" : "上传";
          if (
            window.confirm(
              `将${mode}${frames}的视频片段（含原有音轨）和重拍描述。\n` +
                videoConfirmation(route, input.seconds, []),
            )
          )
            submit(input);
        }}
      >
        <header>
          <h2>片段重拍</h2>
          <button type="button" aria-label="关闭重拍" disabled={busy} onClick={close}>
            <X size={16} />
          </button>
        </header>
        <small>
          {frames}
          {duration ? " · " + timecode(duration) : ""} · 重拍结果将添加为新视频节点
        </small>
        {route ? (
          <>
            <textarea
              name="prompt"
              aria-label="重拍描述"
              required
              rows={3}
              maxLength={4000}
              defaultValue="保持参考片段中的人物、场景和动作连贯，重新拍摄这段镜头。"
              onInput={(e) =>
                e.currentTarget.setCustomValidity(
                  e.currentTarget.value.trim() ? "" : "请填写重拍描述。",
                )
              }
              placeholder="描述想改变的动作、运镜或光线…"
              disabled={busy}
            />
            <select
              aria-label="重拍模型"
              disabled={busy}
              value={route.variant}
              onChange={(e) => setVariant(e.target.value)}
            >
              {routes?.map((r) => (
                <option value={r.variant} key={r.variant}>
                  {r.provider} · {r.model}
                </option>
              ))}
            </select>
            <div key={route.variant} className="video-options">
              <select name="resolution" aria-label="重拍分辨率" disabled={busy}>
                {route.resolutions.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              <select name="ratio" aria-label="重拍画幅" defaultValue={ratio} disabled={busy}>
                {route.ratios.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              <select
                name="seconds"
                aria-label="生成时长"
                disabled={busy}
                defaultValue={Math.min(route.max, Math.max(route.min, Math.round(duration || 5)))}
              >
                {Array.from({ length: route.max - route.min + 1 }, (_, i) => (
                  <option value={route.min + i} key={i}>
                    生成 {route.min + i} 秒
                  </option>
                ))}
              </select>
              {route.audio && (
                <label>
                  <input name="audio" type="checkbox" defaultChecked disabled={busy} /> 生成音频
                </label>
              )}
              {route.fixed_audio && <small>含音轨</small>}
            </div>
            {error && <p role="alert">{error} 请先核对任务记录，避免重复计费。</p>}
            <button className="primary" disabled={busy}>
              {busy ? "正在提交…" : "提交重拍（可能计费）"}
            </button>
          </>
        ) : (
          <p role="status">
            {failure ||
              (!catalog
                ? "正在读取重拍模型…"
                : catalog.some((r) => r.reshoot === "needs_url")
                  ? "参考视频通道需要先配置可供商家读取的 HTTPS 片段地址。"
                  : "暂无支持片段重拍的通道。请在后台视频协议中配置参考视频输入。")}
          </p>
        )}
      </form>
    </dialog>
  );
}

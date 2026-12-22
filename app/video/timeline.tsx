import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import { subtitleBounds, trimPoint, type Sequence, type TimelineData } from "./timeline-model";
import { ZoomIn, ZoomOut } from "lucide-react";
import {
  frameAtTime,
  defaultCellWidth,
  frameAt,
  frameWindow,
  railScroll,
  timecode,
  zoomScroll,
  sheetSize,
  spanBetween,
  videoRequest,
  waveformPath,
  newSubtitle,
  subtitleSlots,
  type Span,
  type Subtitle,
} from "./video-api";

// The clip stays mounted when the shared timeline switches to another node.
export function useTimelineCache() {
  const cache = useRef<{
    sheets: Map<string, string>;
    peaks: Map<string, Uint8Array>;
    width?: number;
    scroll?: number;
  }>({ sheets: new Map(), peaks: new Map() });
  useEffect(() => {
    const { sheets } = cache.current;
    return () => {
      sheets.forEach((url) => URL.revokeObjectURL(url));
      sheets.clear();
    };
  }, []);
  return cache;
}

type Props = {
  children?: ReactNode;
  options: ReactNode;
  cache: ReturnType<typeof useTimelineCache>;
  timeline: TimelineData;
  sequence: Sequence;
  gains: number[];
  selectedId?: string;
  pick: (id: string, frame: number) => void;
  moveClip: (id: string, target: number) => void;
  trim: (id: string, edge: "left" | "right", frame: number) => void;
  label: string;
  timingFailed: boolean;
  playing: boolean;
  focused: boolean;
  restoring: boolean;
  index: number;
  range: Span | null;
  editSubtitle: (cue: Subtitle) => void;
  selectedCueId?: string;
  pickSubtitle: (cue: Subtitle, frame: number, span?: Span) => void;
  disabled: boolean;
  select: (index: number, span: Span | null, pick?: boolean) => void;
};

function AudioTrack({
  cache,
  sequence,
  gains,
  focused,
  range,
  first,
  length,
  width,
  timingFailed,
}: Pick<Props, "cache" | "focused" | "range" | "sequence" | "gains" | "timingFailed"> & {
  first: number;
  length: number;
  width: number;
}) {
  const [peaks, setPeaks] = useState(cache.current.peaks);
  const [failed, setFailed] = useState(false);
  const ids = useMemo(
    () => [...new Set(sequence.parts.map((part) => part.media.sourceId))],
    [sequence],
  );
  useEffect(() => {
    if (!focused || !sequence.times) return;
    const ctrl = new AbortController();
    async function load() {
      for (const id of ids) {
        if (cache.current.peaks.has(id)) continue;
        try {
          const response = await videoRequest("videos/" + id + "/waveform", ctrl.signal);
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (ctrl.signal.aborted) return;
          cache.current.peaks.set(id, bytes);
          setPeaks(new Map(cache.current.peaks));
        } catch {
          if (ctrl.signal.aborted) return;
          setFailed(true);
        }
      }
    }
    const timer = setTimeout(load, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [cache, ids, focused, sequence.times]);

  const paths = useMemo(
    () =>
      sequence.parts.flatMap((part, index) => {
        const start = Math.max(first, part.first);
        const count = Math.min(first + length, part.last + 1) - start;
        const bytes = peaks.get(part.media.sourceId);
        if (count <= 0 || !bytes?.length || !part.media.times) return [];
        return [
          {
            id: part.clip.id,
            index,
            x: start * width,
            width: count * width,
            path: waveformPath(bytes, part.media.times, start, count, width, sequence.sourceFrames),
          },
        ];
      }),
    [peaks, sequence, first, length, width],
  );
  const message =
    failed || timingFailed
      ? "波形暂不可用"
      : ids.some((id) => !peaks.has(id))
        ? "正在读取音轨…"
        : "无音轨";
  return (
    <div
      className="film-audio"
      role="group"
      aria-label="音频轨道"
      title="拖动音轨移动播放头，保留选区"
    >
      {!paths.length ? (
        <span>{message}</span>
      ) : (
        <>
          {paths.map(({ id, index, x, width, path }) => (
            <svg
              key={id}
              aria-hidden="true"
              style={{ left: x, transform: `scaleY(${gains[index]})` }}
              width={width}
              viewBox={`0 0 ${width} 40`}
              preserveAspectRatio="none"
            >
              <path d={path} />
            </svg>
          ))}
          {range && (
            <div
              className="audio-range"
              style={{
                left: range.first * width,
                width: (range.last - range.first + 1) * width,
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function sheetKey(id: string, frame: number) {
  return "videos/" + id + "/sheets/" + Math.floor(frame / sheetSize);
}

export function Timeline({
  children,
  options,
  cache: cacheRef,
  timeline,
  sequence,
  gains,
  selectedId,
  pick,
  trim,
  moveClip,
  label,
  timingFailed,
  playing,
  focused,
  restoring,
  index,
  range,
  editSubtitle,
  selectedCueId,
  pickSubtitle,
  disabled,
  select,
}: Props) {
  const [, , subtitle] = timeline.tracks;
  const { frames, sourceFrames, frameParts, parts } = sequence;
  const times = sequence.times ?? (timingFailed ? null : undefined);
  const subtitles = subtitle.clips;
  const [sheets, setSheets] = useState(new Map<string, string>());
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [manualWidth, setWidth] = useState<number>();
  const pendingScroll = useRef<number | null>(null);
  const restoringScroll = useRef(false);
  const [scroll, setScroll] = useState(0);
  const [viewport, setViewport] = useState(0);
  const width = manualWidth ?? defaultCellWidth(viewport);
  const rail = useRef<HTMLDivElement>(null);
  const browsing = useRef(false);
  const drag = useRef<{
    anchor: number;
    pointer: number;
    scrub: boolean;
    x: number;
    n: number;
    raf: number;
    startX: number;
    startY: number;
    pendingTouch: boolean;
    previous: Span | null;
    previousIndex: number;
  } | null>(null);
  const waiting = times === undefined;
  const keys = useMemo(() => {
    const paths = new Set(parts.map((part) => sheetKey(part.media.sourceId, part.from)));
    for (const { from, to, media } of parts) {
      for (let n = from - (from % sheetSize); n < to; n += sheetSize)
        paths.add(sheetKey(media.sourceId, n));
    }
    return [...paths];
  }, [parts]);
  const slots = useMemo(() => subtitleSlots(subtitles, frames), [subtitles, frames]);
  const cueDrag = useRef<{
    pointer: number;
    cue: Subtitle;
    edge: "left" | "right" | "move";
    min: number;
    max: number;
    origin: number;
    x: number;
    raf: number;
    moved: boolean;
  } | null>(null);
  const [pendingCue, setPendingCue] = useState<Subtitle>();
  useLayoutEffect(() => {
    const saved = cacheRef.current;
    setViewport(rail.current!.clientWidth);
    setSheets(new Map(saved.sheets));
    setWidth(saved.width);
    pendingScroll.current = saved.scroll ?? null;
    restoringScroll.current = saved.scroll !== undefined;
  }, [cacheRef]);
  useEffect(() => {
    const el = rail.current!;
    const size = new ResizeObserver(() => setViewport(el.clientWidth));
    size.observe(el);
    function wheel(e: WheelEvent) {
      if (
        e.ctrlKey ||
        e.metaKey ||
        Math.abs(e.deltaX) >= Math.abs(e.deltaY) ||
        el.scrollWidth <= el.clientWidth
      )
        return;
      const panel = el.closest(".clip-panel");
      if (
        panel &&
        !e.shiftKey &&
        (e.deltaY > 0
          ? panel.scrollTop + panel.clientHeight < panel.scrollHeight - 1
          : panel.scrollTop > 0)
      )
        return;
      const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      const next = railScroll(el.scrollLeft + e.deltaY * step, el.clientWidth, el.scrollWidth);
      if (next === el.scrollLeft) return;
      e.preventDefault();
      browsing.current = true;
      el.scrollLeft = next;
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      size.disconnect();
      el.removeEventListener("wheel", wheel);
      if (drag.current) cancelAnimationFrame(drag.current.raf);
      drag.current = null;
      if (cueDrag.current) cancelAnimationFrame(cueDrag.current.raf);
      cueDrag.current = null;
    };
  }, []);
  useEffect(() => {
    if (waiting || !focused) return;
    const urls = cacheRef.current.sheets;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    async function load() {
      setFailed(false);
      // Keep requests serial. Each sheet holds consecutive images, including
      // the final short sheet. Only the visible buttons need DOM nodes.
      for (const path of keys) {
        if (urls.has(path)) continue;
        const response = await videoRequest(path, signal);
        const sheet = await response.blob();
        if (signal.aborted) return;
        urls.set(path, URL.createObjectURL(sheet));
        setSheets(new Map(urls));
      }
    }
    void load().catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => ctrl.abort();
  }, [cacheRef, keys, retry, waiting, focused]);

  function zoom(next: number) {
    if (width === next || drag.current) return;
    pendingScroll.current = zoomScroll(
      rail.current!.scrollLeft,
      viewport,
      index,
      width,
      next,
      frames,
    );
    cacheRef.current.width = next;
    setWidth(next);
  }
  useLayoutEffect(() => {
    const el = rail.current!;
    if (viewport && pendingScroll.current !== null) {
      el.scrollLeft = pendingScroll.current;
      pendingScroll.current = null;
    }
    setScroll(railScroll(el.scrollLeft, viewport, frames * width));
  }, [viewport, width, frames]);

  useLayoutEffect(() => {
    browsing.current = false;
  }, [playing]);

  useLayoutEffect(() => {
    const el = rail.current!;
    if (!viewport || drag.current || cueDrag.current || (playing && browsing.current)) return;
    if (restoringScroll.current) {
      restoringScroll.current = false;
      return;
    }
    const x = index * width;
    if (x < el.scrollLeft || x + width > el.scrollLeft + viewport) {
      el.scrollLeft = x + (width - viewport) / 2;
    }
  }, [index, playing, viewport]);

  function point(x: number) {
    const el = rail.current!;
    const rect = el.getBoundingClientRect();
    const offset = railScroll(el.scrollLeft, rect.right - rect.left, frames * width);
    return frameAt(
      Math.max(0, Math.min(rect.right - rect.left - 1, x - rect.left)),
      offset,
      frames,
      width,
    );
  }
  function cueSpan(state: NonNullable<typeof cueDrag.current>) {
    const delta = Math.round((state.x + rail.current!.scrollLeft - state.origin) / width);
    return subtitleBounds(state.cue, state.edge, delta, state.min, state.max);
  }
  function dragCue() {
    const state = cueDrag.current;
    const el = rail.current;
    if (!state || !el) return;
    const rect = el.getBoundingClientRect();
    const edge =
      state.x < rect.left + 24
        ? state.x - rect.left - 24
        : state.x > rect.right - 24
          ? state.x - rect.right + 24
          : 0;
    const before = el.scrollLeft;
    if (edge) el.scrollLeft += Math.max(-18, Math.min(18, edge));
    const span = cueSpan(state);
    setPendingCue((prev) =>
      prev?.first === span.first && prev.last === span.last ? prev : { ...state.cue, ...span },
    );
    state.raf = before !== el.scrollLeft ? requestAnimationFrame(dragCue) : 0;
  }
  function finishCue(e: PointerEvent<HTMLButtonElement>) {
    const state = cueDrag.current;
    if (!state || state.pointer !== e.pointerId) return;
    cancelAnimationFrame(state.raf);
    cueDrag.current = null;
    setPendingCue(undefined);
    if (disabled || e.type !== "pointerup") return;
    state.x = e.clientX;
    const span = state.moved ? cueSpan(state) : state.cue;
    const frame = Math.max(span.first, Math.min(span.last, point(e.clientX)));
    pickSubtitle(state.cue, frame, state.moved ? span : undefined);
  }
  // Scrubbing changes only the playhead, including on the first touch move.
  function updateDrag(n: number) {
    const state = drag.current;
    if (!state) return;
    state.n = n;
    select(n, state.scrub ? state.previous : spanBetween(state.anchor, n));
  }
  function track() {
    const state = drag.current;
    const el = rail.current;
    if (!state || !el) return;
    const rect = el.getBoundingClientRect();
    const edge =
      state.x - rect.left < 25
        ? state.x - rect.left - 25
        : state.x - rect.right > -25
          ? state.x - rect.right + 25
          : 0;
    if (edge)
      el.scrollLeft = railScroll(
        el.scrollLeft + Math.max(-18, Math.min(18, edge * 0.45)),
        rect.width,
        frames * width,
      );
    const n = point(state.x);
    if (n !== state.n) updateDrag(n);
    state.raf = edge ? requestAnimationFrame(track) : 0;
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!frames || disabled || e.button !== 0 || !e.isPrimary || drag.current) return;
    const target = e.target as HTMLElement;
    if (target.closest(".film-subtitles")) return;
    const scrub = !!target.closest(".film-ruler, .film-audio");
    if (!scrub && !target.closest("button")) return;
    const n = point(e.clientX);
    const handle = target.dataset.edge;
    const anchor =
      range && handle === "first"
        ? range.last
        : range && handle === "last"
          ? range.first
          : !scrub && e.shiftKey
            ? index
            : n;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pendingTouch = e.pointerType === "touch";
    drag.current = {
      anchor,
      scrub,
      pointer: e.pointerId,
      x: e.clientX,
      n,
      raf: 0,
      pendingTouch,
      startX: e.clientX,
      startY: e.clientY,
      previous: range,
      previousIndex: index,
    };
    if (!pendingTouch) updateDrag(n);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointer !== e.pointerId) return;
    if (state.pendingTouch) {
      const dx = Math.abs(e.clientX - state.startX);
      const dy = Math.abs(e.clientY - state.startY);
      if (dy >= 6 && dy > dx) {
        drag.current = null;
        return;
      }
      if (dx < 6) return;
      state.pendingTouch = false;
      updateDrag(state.n);
    }
    state.x = e.clientX;
    if (!state.raf) track();
  }
  function stop(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== e.pointerId) return;
    const state = drag.current;
    if (e.type === "pointerup") {
      const n =
        state.pendingTouch && Math.abs(e.clientX - state.startX) < 6 ? state.n : point(e.clientX);
      if (state.scrub) updateDrag(n);
      else {
        const span = spanBetween(state.anchor, n);
        select(span.first, span, true);
      }
    } else if (!state.pendingTouch) {
      select(state.previousIndex, state.previous);
    }
    cancelAnimationFrame(state.raf);
    drag.current = null;
  }
  const windowed = frameWindow(scroll, viewport, width, frames);
  const visible = Array.from({ length: windowed.length }, (_, i) => windowed.first + i);
  const selected = range ? range.last - range.first + 1 : 0;
  const offset = (index + 0.5) * width;
  return (
    <div className="film" style={{ "--cell": width + "px" } as CSSProperties}>
      <div className="clip-controls">
        {children}
        <div className="clip-options">
          <div className="film-zoom">
            <button disabled={width <= 64} aria-label="缩小时间轴" onClick={() => zoom(width - 8)}>
              <ZoomOut size={15} />
            </button>
            <input
              type="range"
              aria-label="缩略图大小"
              min={64}
              max={152}
              step={8}
              value={width}
              onChange={(e) => zoom(Number(e.target.value))}
            />
            <button disabled={width >= 152} aria-label="放大时间轴" onClick={() => zoom(width + 8)}>
              <ZoomIn size={15} />
            </button>
          </div>
          {options}
        </div>
      </div>
      {!!frames && times && (
        <ClipBar
          sequence={sequence}
          selectedId={selectedId}
          index={index}
          disabled={disabled}
          pick={pick}
          trim={trim}
          moveClip={moveClip}
        />
      )}
      {!frames && <small>时间轴为空，可从视频节点加入片段。</small>}
      <div className="film-track" hidden={!frames}>
        <div
          className="film-rail"
          ref={rail}
          aria-label={`${label} 逐帧缩略图`}
          role="group"
          onScroll={(e) => {
            const left = railScroll(e.currentTarget.scrollLeft, viewport, frames * width);
            cacheRef.current.scroll = left;
            setScroll(left);
          }}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={stop}
          onPointerCancel={stop}
          onLostPointerCapture={stop}
        >
          <div className="film-strip" style={{ width: frames * width }}>
            <div className="film-ruler" title="拖动刻度移动播放头，保留选区">
              {visible.map((n) => (
                <span key={n} style={{ left: n * width }}>
                  {width >= 88 || n % 2 === 0 ? (times ? timecode(times[n]) : `#${n + 1}`) : ""}
                </span>
              ))}
            </div>
            {visible.map((n) => {
              const frame = sourceFrames[n];
              const clip = parts[frameParts[n]].media;
              const sheet = sheets.get(sheetKey(clip.sourceId, frame));
              const slot = frame % sheetSize;
              const changed = !restoring && clip.edits?.[frame];
              const inRange = range !== null && n >= range.first && n <= range.last;
              return (
                <button
                  key={n}
                  className="film-cell"
                  aria-label={`第 ${n + 1} 帧${changed ? "，已换帧" : ""}`}
                  disabled={disabled}
                  aria-pressed={inRange}
                  aria-current={n === index ? "true" : undefined}
                  data-range-start={n === range?.first || undefined}
                  data-range-end={n === range?.last || undefined}
                  style={{ left: n * width }}
                  title={times ? timecode(times[n]) : undefined}
                  onClick={(e) => {
                    if (e.detail === 0) select(n, spanBetween(n, n), true);
                  }}
                >
                  <span
                    className="film-picture"
                    style={
                      changed
                        ? {
                            backgroundImage: `url("${changed}")`,
                            backgroundSize: "contain",
                            backgroundPosition: "center",
                          }
                        : {
                            backgroundImage: sheet ? `url("${sheet}")` : undefined,
                            backgroundSize: "800% 600%",
                            backgroundPosition: `${((slot % 8) * 100) / 7}% ${(Math.floor(slot / 8) * 100) / 5}%`,
                          }
                    }
                  />
                  <small>{n + 1}</small>
                  {changed && <b>已换</b>}
                  {selected > 1 && n === range?.first && <i data-edge="first" />}
                  {selected > 1 && n === range?.last && <i data-edge="last" />}
                </button>
              );
            })}
            {range && (
              <div
                className="film-range"
                style={{ left: range.first * width, width: selected * width }}
              />
            )}
            {parts
              .filter(
                (part) =>
                  part.last >= windowed.first && part.first < windowed.first + windowed.length,
              )
              .map((part) => (
                <div
                  key={part.clip.id}
                  className="film-part"
                  data-selected={part.clip.id === selectedId}
                  style={{ left: part.first * width, width: (part.last - part.first + 1) * width }}
                >
                  {part.clip.id === selectedId && times && !disabled && (
                    <>
                      <TrimHandle
                        part={part}
                        edge="left"
                        sequence={sequence}
                        cell={width}
                        trim={trim}
                      />
                      <TrimHandle
                        part={part}
                        edge="right"
                        sequence={sequence}
                        cell={width}
                        trim={trim}
                      />
                    </>
                  )}
                </div>
              ))}
            {frames > 0 && (
              <AudioTrack
                cache={cacheRef}
                timingFailed={timingFailed}
                sequence={sequence}
                gains={gains}
                focused={focused}
                range={range}
                first={windowed.first}
                length={windowed.length}
                width={width}
              />
            )}
            <div className="film-subtitles" role="group" aria-label="字幕轨道">
              {slots
                .filter(
                  (cue) =>
                    (pendingCue && cue.id === pendingCue.id) ||
                    (cue.last >= windowed.first && cue.first < windowed.first + windowed.length),
                )
                .map((cue) => {
                  const moving = !!pendingCue && pendingCue.id === cue.id;
                  const span = moving ? pendingCue : cue;
                  return (
                    <button
                      key={cue.id ?? "gap-" + cue.first}
                      type="button"
                      disabled={disabled || !times}
                      className={cue.text ? "subtitle-cue" : "subtitle-gap"}
                      style={{
                        left: span.first * width,
                        width: (span.last - span.first + 1) * width,
                      }}
                      aria-label={cue.text ? "编辑字幕 " + cue.text : "添加字幕"}
                      aria-pressed={cue.text ? selectedCueId === cue.id : undefined}
                      data-dragging={moving || undefined}
                      title={cue.text ? cue.text + " · 拖动调整时间，双击编辑文字" : "添加字幕"}
                      onPointerDown={(e) => {
                        if (!cue.text || !e.isPrimary || e.button !== 0 || cueDrag.current) return;
                        const n = subtitles.findIndex((item) => item.id === cue.id);
                        const edge = (e.target as HTMLElement).dataset.edge;
                        cueDrag.current = {
                          pointer: e.pointerId,
                          cue,
                          edge: edge === "left" || edge === "right" ? edge : "move",
                          min: (subtitles[n - 1]?.last ?? -1) + 1,
                          max: (subtitles[n + 1]?.first ?? frames) - 1,
                          origin: e.clientX + rail.current!.scrollLeft,
                          x: e.clientX,
                          raf: 0,
                          moved: false,
                        };
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const state = cueDrag.current;
                        if (!state || state.pointer !== e.pointerId) return;
                        if (!state.moved && Math.abs(e.clientX - state.x) < 4) return;
                        state.moved = true;
                        state.x = e.clientX;
                        if (!state.raf) dragCue();
                      }}
                      onPointerUp={finishCue}
                      onPointerCancel={finishCue}
                      onLostPointerCapture={finishCue}
                      onDoubleClick={() => {
                        if (cue.text) editSubtitle(cue);
                      }}
                      onClick={(e) => {
                        if (cue.text) {
                          if (!e.detail) editSubtitle(cue);
                          return;
                        }
                        const atHead =
                          e.target !== e.currentTarget &&
                          index >= cue.first &&
                          index <= cue.last &&
                          offset >= scroll &&
                          offset < scroll + viewport;
                        const frame = e.detail && !atHead ? point(e.clientX) : index;
                        editSubtitle(newSubtitle(cue, frame, range, times));
                      }}
                    >
                      <span>
                        {moving && times
                          ? timecode(times[span.first]) + " – " + timecode(times[span.last + 1])
                          : cue.text ||
                            (cue.first === cue.last && width < 96 ? "＋" : "＋ 添加字幕")}
                      </span>
                      {cue.text && (
                        <>
                          <i data-edge="left" />
                          <i data-edge="right" />
                        </>
                      )}
                    </button>
                  );
                })}
            </div>
            {frames > 0 && <div className="film-head" style={{ left: offset }} />}
          </div>
        </div>
      </div>
      {failed ? (
        <button onClick={() => setRetry((n) => n + 1)}>缩略图加载中断，点击继续加载</button>
      ) : (
        keys.some((key) => !sheets.has(key)) && <small>正在读取逐帧图片…</small>
      )}
      {times === null && <small>无法读取时间戳，刻度暂以帧号显示。</small>}
    </div>
  );
}

function ClipBar({
  sequence,
  selectedId,
  index: playhead,
  disabled,
  pick,
  trim,
  moveClip,
}: Pick<Props, "sequence" | "selectedId" | "index" | "disabled" | "pick" | "trim" | "moveClip">) {
  const { times, frames, parts } = sequence;
  const drag = useRef<{
    pointer: number;
    origin: number;
    left: number;
    width: number;
    moved: boolean;
  } | null>(null);
  const [hint, setHint] = useState<{ index: number; left: number }>();
  if (!times) return null;
  const duration = times[frames];
  function slot(x: number, index: number) {
    const state = drag.current!;
    const at = ((x - state.left) / state.width) * duration;
    const tolerance = duration / state.width;
    const before = parts.findIndex(
      ({ clip }, i) => at < clip.start + clip.duration / 2 + (i < index ? tolerance : -tolerance),
    );
    const gap = before === -1 ? parts.length : before;
    const to = gap > index ? gap - 1 : gap;
    return { to, left: (100 * (parts[gap]?.clip.start ?? duration)) / duration };
  }
  function finish(event: PointerEvent<HTMLButtonElement>, i: number) {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    const { to } = slot(event.clientX, i);
    drag.current = null;
    setHint(undefined);
    if (event.type !== "pointerup" || disabled) return;
    const { clip, first, last } = parts[i];
    if (state.moved) {
      if (to !== i) moveClip(clip.id, to);
      return;
    }
    const time = (duration * (event.clientX - state.left)) / state.width;
    pick(clip.id, Math.max(first, Math.min(last, frameAtTime(times!, time))));
  }
  return (
    <div className="clip-bar" role="group" aria-label="视频片段">
      {parts.map((part, i) => {
        const { clip, first, last } = part;
        const active = selectedId === clip.id;
        const name = clip.label ?? "片段 " + (i + 1);
        return (
          <div
            className="clip-block"
            key={clip.id}
            data-selected={active}
            data-moving={hint?.index === i}
            style={{ width: (100 * clip.duration) / duration + "%" }}
          >
            <button
              type="button"
              aria-label={"片段 " + (i + 1)}
              aria-pressed={active}
              disabled={disabled}
              title={`${name} · ${timecode(clip.duration)} · 点击定位，左右拖动排序，两端修剪`}
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0 || drag.current) return;
                const el = event.currentTarget;
                const { left, width } = el.closest(".clip-bar")!.getBoundingClientRect();
                el.setPointerCapture(event.pointerId);
                drag.current = {
                  pointer: event.pointerId,
                  origin: event.clientX,
                  left,
                  width,
                  moved: false,
                };
              }}
              onPointerMove={(event) => {
                const state = drag.current;
                if (!state || state.pointer !== event.pointerId || parts.length < 2) return;
                if (!state.moved && Math.abs(state.origin - event.clientX) < 5) return;
                state.moved = true;
                const { left, to } = slot(event.clientX, i);
                setHint((previous) =>
                  to === i ? undefined : previous?.left === left ? previous : { index: i, left },
                );
              }}
              onPointerUp={(e) => finish(e, i)}
              onPointerCancel={(e) => finish(e, i)}
              onLostPointerCapture={(e) => finish(e, i)}
              onClick={(e) => {
                if (!e.detail) pick(clip.id, Math.max(first, Math.min(last, playhead)));
              }}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                e.preventDefault();
                moveClip(clip.id, i + (e.key === "ArrowLeft" ? -1 : 1));
              }}
            >
              {name} · {timecode(clip.duration)}
            </button>
            {active && !disabled && (
              <>
                <TrimHandle part={part} edge="left" sequence={sequence} trim={trim} />
                <TrimHandle part={part} edge="right" sequence={sequence} trim={trim} />
              </>
            )}
          </div>
        );
      })}
      {hint && <div className="clip-insertion" style={{ left: hint.left + "%" }} />}
    </div>
  );
}

function TrimHandle({
  part,
  edge,
  sequence,
  cell,
  trim,
}: Pick<Props, "sequence" | "trim"> & {
  part: Sequence["parts"][number];
  edge: "left" | "right";
  cell?: number;
}) {
  const drag = useRef<{
    pointer: number;
    origin: number;
    x: number;
    scale: number;
    raf: number;
    min: number;
    max: number;
    extra: number;
    stamp: number;
  } | null>(null);
  const [preview, setPreview] = useState<{ x: number; duration: number; flip: boolean } | null>(
    null,
  );
  const left = edge === "left";
  const times = part.media.times!;
  const original = left ? part.from : part.to;
  useEffect(
    () => () => {
      if (drag.current) cancelAnimationFrame(drag.current.raf);
      drag.current = null;
    },
    [part],
  );

  function point(dx: number, scale: number) {
    const time = cell
      ? times[Math.max(0, Math.min(part.media.frames, original + Math.round(dx / cell)))]
      : times[original] + (dx / scale) * part.clip.speed;
    const next = trimPoint(times, part, edge, time);
    const offset = (times[next] - times[original]) / part.clip.speed;
    return {
      frame: next,
      x: (cell ? next - original : offset) * scale,
      duration: part.clip.duration + (left ? -offset : offset),
    };
  }

  // At the viewport boundary keep revealing trimmed source without moving the pointer off screen.
  function previewTrim(stamp: number) {
    const state = drag.current;
    if (!state) return;
    const { x, min, max, origin, scale } = state;
    const direction =
      left && x < min && x < origin - 3 ? -1 : !left && x > max && x > origin + 3 ? 1 : 0;
    if (direction)
      state.extra += direction * Math.min(32, stamp - state.stamp) * (cell ? cell / 100 : 0.35);
    state.stamp = stamp;
    const next = point(x - origin + state.extra, scale);
    const at = Math.max(min, Math.min(max, origin + next.x));
    setPreview({
      x: at - origin,
      duration: next.duration,
      flip: left ? at > max - 86 : at < min + 86,
    });
    const more = direction < 0 ? next.frame > 0 : direction > 0 && next.frame < part.media.frames;
    state.raf = more ? requestAnimationFrame(previewTrim) : 0;
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    cancelAnimationFrame(state.raf);
    drag.current = null;
    setPreview(null);
    if (event.type !== "pointerup") return;
    const { frame } = point(event.clientX - state.origin + state.extra, state.scale);
    if (frame !== original) trim(part.clip.id, edge, frame);
  }

  return (
    <button
      type="button"
      className="trim-handle"
      data-side={edge}
      data-dragging={!!preview}
      aria-label={(cell ? "逐帧" : "") + (left ? "修剪入点" : "修剪出点")}
      title={left ? "拖动修剪入点" : "拖动修剪出点"}
      style={
        preview
          ? ({
              transform: "translateX(" + preview.x + "px)",
              "--cut": Math.max(0, left ? preview.x : -preview.x) + "px",
            } as CSSProperties)
          : undefined
      }
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        trim(part.clip.id, edge, original + (event.key === "ArrowLeft" ? -1 : 1));
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        const el = event.currentTarget;
        const rect = el.closest(cell ? ".film-rail" : ".clip-bar")!.getBoundingClientRect();
        const scale = cell ?? rect.width / sequence.times![sequence.frames];
        el.setPointerCapture(event.pointerId);
        drag.current = {
          pointer: event.pointerId,
          origin: event.clientX,
          x: event.clientX,
          scale,
          raf: 0,
          min: rect.left + 7,
          max: rect.right - 7,
          extra: 0,
          stamp: performance.now(),
        };
        setPreview({ x: 0, duration: part.clip.duration, flip: false });
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state || state.pointer !== event.pointerId) return;
        state.x = event.clientX;
        if (!state.raf) state.raf = requestAnimationFrame(previewTrim);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    >
      {preview && (
        <span data-align={left !== preview.flip ? "left" : "right"}>
          {preview.duration.toFixed(3)} 秒
        </span>
      )}
    </button>
  );
}

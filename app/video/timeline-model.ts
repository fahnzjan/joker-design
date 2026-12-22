import type { Clip, Span, Subtitle, SubtitleStyle } from "./video-api";

type TimelineClip = {
  id: string;
  sourceKey?: string;
  label?: string;
  sourceId: string;
  sourceUrl: string;
  start: number;
  duration: number;
  trimIn: number;
  trimOut: number;
  speed: number;
  volume: number;
  unmutedVolume?: number;
};

type VideoSource = Pick<TimelineClip, "sourceId" | "sourceUrl"> & {
  frames: number;
  ratio?: number;
  times?: number[];
  edits?: Record<string, string>;
};

// Single-clip drafts written before splitting stored source metadata on the clip.
type VideoTrack = { id: string; type: "video" } & (
  | { sources: Record<string, VideoSource>; source?: undefined; clips: TimelineClip[] }
  | { sources?: undefined; source: VideoSource; clips: TimelineClip[] }
  | { sources?: undefined; source?: undefined; clips: [TimelineClip & VideoSource] }
);

type SubtitleClip = TimelineClip & Subtitle;

export const defaultSubtitleStyle: SubtitleStyle = {
  font: "sans",
  fontSize: 48,
  color: "#ffffff",
  strokeWidth: 0,
  strokeColor: "#000000",
  backgroundColor: "#000000",
  backgroundOpacity: 60,
  position: "bottom",
};

// Frame indices are inclusive, trimOut is exclusive. A shared track keys each
// addition separately so two nodes using the same file can retain different edits.
export type TimelineData = {
  tracks: [
    VideoTrack,
    { id: string; type: "audio"; clips: TimelineClip[]; volume?: number; unmutedVolume?: number },
    { id: string; type: "subtitle"; clips: SubtitleClip[] },
  ];
};

function sourceOf(track: VideoTrack, clip = track.clips[0]): VideoSource {
  if (track.sources)
    return clip?.sourceKey ? track.sources[clip.sourceKey] : Object.values(track.sources)[0];
  return track.source ?? track.clips[0];
}

function subtitleClip(
  source: VideoSource,
  cue: Subtitle,
  id: string,
  times = source.times,
): SubtitleClip {
  const start = times?.[cue.first] ?? 0;
  const end = times?.[cue.last + 1] ?? 0;
  return {
    id,
    sourceId: source.sourceId,
    sourceUrl: source.sourceUrl,
    first: cue.first,
    last: cue.last,
    text: cue.text,
    style: cue.style ?? defaultSubtitleStyle,
    start,
    duration: end - start,
    trimIn: start,
    trimOut: end,
    speed: 1,
    volume: 1,
  };
}

export function createTimeline(
  clip: Pick<Clip, "id" | "frames"> & Partial<Pick<Clip, "width" | "height">>,
  times?: number[],
  edits?: VideoSource["edits"],
  subtitles: Subtitle[] = [],
): TimelineData {
  const duration = times?.[clip.frames] ?? 0;
  const source = {
    sourceId: clip.id,
    sourceUrl: "/api/mira/videos/" + clip.id + "/source",
    start: 0,
    duration,
    trimIn: 0,
    trimOut: duration,
    speed: 1,
    volume: 1,
  };
  const video: VideoSource = {
    sourceId: source.sourceId,
    sourceUrl: source.sourceUrl,
    frames: clip.frames,
  };
  if (clip.width && clip.height) video.ratio = clip.width / clip.height;
  if (times) video.times = times;
  if (edits) video.edits = edits;
  return {
    tracks: [
      { id: "video", type: "video", source: video, clips: [{ ...source, id: "video-" + clip.id }] },
      { id: "audio", type: "audio", volume: 1, clips: [{ ...source, id: "audio-" + clip.id }] },
      {
        id: "subtitle",
        type: "subtitle",
        clips: subtitles.map((cue) => subtitleClip(video, cue, "subtitle-" + cue.first)),
      },
    ],
  };
}

type Command = {
  volumeOnly?: boolean;
  execute: () => TimelineData;
  undo: () => TimelineData;
};

function command(before: TimelineData, after: TimelineData): Command {
  return { execute: () => after, undo: () => before };
}

export function clipVolume(timeline: TimelineData, index: number) {
  const [video, audio] = timeline.tracks;
  const volume = video.clips[index].volume;
  return volume === 1 ? audio.clips[index].volume : volume;
}

// The video clip and its linked audio describe one gain. The track fader
// applies once more to the whole mix, including subsequently appended clips.
export function changeVolume(
  timeline: TimelineData,
  id: string | null,
  value: number | "mute",
): Command | null {
  const [video, audio, subtitles] = timeline.tracks;
  const index = video.clips.findIndex((clip) => clip.id === id);
  if (id !== null && index < 0) return null;
  const target = id === null ? audio : video.clips[index];
  const before = id === null ? (audio.volume ?? 1) : clipVolume(timeline, index);
  const volume = value === "mute" ? (before ? 0 : (target.unmutedVolume ?? 1)) : value;
  if (!Number.isFinite(volume) || volume < 0 || volume > 2 || volume === before) return null;
  function update<T extends { volume?: number; unmutedVolume?: number }>(item: T) {
    const next = { ...item, volume };
    if (volume === 0) next.unmutedVolume = before;
    else delete next.unmutedVolume;
    return next;
  }
  let next: TimelineData;
  if (id === null) {
    next = { tracks: [video, update(audio), subtitles] };
  } else {
    const replace = (clips: TimelineClip[]) =>
      clips.map((clip, i) => (i === index ? update(clip) : clip));
    const track: VideoTrack =
      video.source || video.sources
        ? { ...video, clips: replace(video.clips) }
        : { ...video, clips: [update(video.clips[0])] };
    next = { tracks: [track, { ...audio, clips: replace(audio.clips) }, subtitles] };
  }
  return { ...command(timeline, next), volumeOnly: true };
}

export function subtitleBounds(
  cue: Span,
  edge: "left" | "right" | "move",
  delta: number,
  min: number,
  max: number,
): Span {
  const { first, last } = cue;
  if (edge === "left") return { first: Math.max(min, Math.min(last, first + delta)), last };
  if (edge === "right") return { first, last: Math.min(max, Math.max(first, last + delta)) };
  const offset = Math.max(min - first, Math.min(max - last, delta));
  return { first: first + offset, last: last + offset };
}

type SubtitleChange =
  | { cue: Subtitle; next?: Subtitle }
  | { merged: Subtitle[] }
  | { style: SubtitleStyle; target: string | null };

export function changeSubtitles(timeline: TimelineData, change: SubtitleChange) {
  const [video, audio, track] = timeline.tracks;
  if ("style" in change) {
    const { target, style } = change;
    const keys = Object.keys(style) as (keyof SubtitleStyle)[];
    const clips = track.clips.map((clip) => {
      if (target !== null && clip.id !== target) return clip;
      const current = clip.style ?? defaultSubtitleStyle;
      return keys.every((key) => current[key] === style[key]) ? clip : { ...clip, style };
    });
    if (clips.every((clip, i) => clip === track.clips[i])) return null;
    return command(timeline, { tracks: [video, audio, { ...track, clips }] });
  }
  const { times, frameParts, parts } = sequenceOf(video);
  const sourceAt = (cue: Subtitle) => parts[frameParts[cue.first]].media;
  let clips: SubtitleClip[];
  if ("merged" in change) {
    const existing = new Map(track.clips.map((clip) => [clip.first, clip]));
    clips = change.merged.map(
      (cue) =>
        existing.get(cue.first) ?? subtitleClip(sourceAt(cue), cue, crypto.randomUUID(), times),
    );
  } else {
    const { cue, next } = change;
    const original = track.clips.find((clip) => clip === cue);
    if (cue.text && !original) return null;
    if (
      next &&
      original &&
      original.first === next.first &&
      original.last === next.last &&
      original.text === next.text
    )
      return null;
    clips = track.clips.filter((clip) => clip !== original);
    if (next) {
      if (
        !Number.isInteger(next.first) ||
        !Number.isInteger(next.last) ||
        next.first < 0 ||
        next.last < next.first ||
        next.last >= frameParts.length ||
        clips.some((other) => next.first <= other.last && next.last >= other.first)
      )
        return null;
      clips.push(
        subtitleClip(
          sourceAt(next),
          { ...next, style: original?.style ?? next.style },
          original?.id ?? crypto.randomUUID(),
          times,
        ),
      );
      clips.sort((a, b) => a.first - b.first);
    }
  }
  if (clips.length === track.clips.length && clips.every((clip, i) => clip === track.clips[i]))
    return null;
  return command(timeline, { tracks: [video, audio, { ...track, clips }] });
}

export function changeFrame(
  timeline: TimelineData,
  index: number,
  src?: string,
  sourceKey?: string,
) {
  const [track, audio, subtitles] = timeline.tracks;
  const video = track.sources && sourceKey ? track.sources[sourceKey] : sourceOf(track);
  if (
    !video ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= video.frames ||
    video.edits?.[index] === src
  )
    return null;
  const edits = { ...video.edits };
  if (src) edits[index] = src;
  else delete edits[index];
  const next = { ...video, edits: Object.keys(edits).length ? edits : undefined };
  if (track.sources) {
    if (!sourceKey) return null;
    const sources = { ...track.sources, [sourceKey]: next };
    return command(timeline, { tracks: [{ ...track, sources }, audio, subtitles] });
  }
  const updated: VideoTrack = track.source
    ? { ...track, source: next }
    : { ...track, clips: [{ ...track.clips[0], edits: next.edits }] };
  return command(timeline, { tracks: [updated, audio, subtitles] });
}

export type TimelineHistory = { current: TimelineData; undo: Command[]; redo: Command[] };
export type TimelineAction = Command | "undo" | "redo" | null;

export function timelineHistory(
  current: TimelineData,
  previous?: TimelineHistory,
): TimelineHistory {
  return previous?.current === current ? previous : { current, undo: [], redo: [] };
}

export function dispatchTimeline(
  history: TimelineHistory,
  action: TimelineAction,
): TimelineHistory {
  const { undo, redo } = history;
  if (action === "undo") {
    const last = undo.at(-1);
    return last
      ? { current: last.undo(), undo: undo.slice(0, -1), redo: [...redo, last] }
      : history;
  }
  const next = action === "redo" ? redo.at(-1) : action;
  if (!next) return history;
  return {
    current: next.execute(),
    undo: [...undo, next],
    redo: action === "redo" ? redo.slice(0, -1) : [],
  };
}

// Source frames and timeline frames diverge as soon as a cut removes material.
export function sequenceOf(track: VideoTrack) {
  const media = sourceOf(track);
  const frameParts: number[] = [];
  const sourceFrames: number[] = [];
  const times = media.times ? [0] : undefined;
  const parts = track.clips.map((clip, index) => {
    const media = sourceOf(track, clip);
    const sourceTimes = media.times;
    const from = sourceTimes ? boundary(sourceTimes, clip.trimIn) : 0;
    const to = sourceTimes ? boundary(sourceTimes, clip.trimOut) : media.frames;
    const first = sourceFrames.length;
    for (let i = from; i < to; i++) {
      sourceFrames.push(i);
      frameParts.push(index);
      if (times && sourceTimes)
        times.push(clip.start + (sourceTimes[i + 1] - clip.trimIn) / clip.speed);
    }
    return { clip, media, first, last: sourceFrames.length - 1, from, to };
  });
  return { media, parts, times, frameParts, sourceFrames, frames: sourceFrames.length };
}

export type Sequence = ReturnType<typeof sequenceOf>;
type Part = Sequence["parts"][number];

function boundary(times: number[], time: number) {
  let lo = 0,
    hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function trimPoint(times: number[], part: Part, edge: "left" | "right", time: number) {
  const { trimIn, trimOut, speed } = part.clip;
  const at = boundary(times, time);
  const nearest = at && time - times[at - 1] < times[at] - time ? at - 1 : at;
  const min = 0.1 * speed;
  if (edge === "left") {
    const limit = boundary(times, trimOut - min + 1e-9);
    return Math.max(0, Math.min(nearest, limit - 1));
  }
  return Math.max(nearest, boundary(times, trimIn + min - 1e-9));
}

export function canSplit(part: Part | undefined, frame: number) {
  return !!part && frame > part.first && frame <= part.last;
}

type ClipEdit =
  | { type: "split"; frame: number }
  | { type: "delete" }
  | { type: "trim"; edge: "left" | "right"; frame: number };

export function editClip(timeline: TimelineData, id: string, edit: ClipEdit) {
  const [video, , subtitles] = timeline.tracks;
  const { parts } = sequenceOf(video);
  const index = parts.findIndex((part) => part.clip.id === id);
  if (index < 0) return null;
  const part = parts[index];
  const { media } = part;
  const { times } = media;
  if (!times) return null;
  const cuts = parts.map(({ clip, media, from, to }) => ({ clip, media, id: clip.id, from, to }));
  const cut = cuts[index];
  let at = part.first;
  let delta = 0;
  if (edit.type === "split") {
    if (!Number.isInteger(edit.frame) || !canSplit(part, edit.frame)) return null;
    const point = part.from + edit.frame - part.first;
    cuts.splice(index, 1, { ...cut, to: point }, { ...cut, from: point, id: crypto.randomUUID() });
  } else if (edit.type === "delete") {
    cuts.splice(index, 1);
    delta = part.from - part.to;
  } else {
    if (!Number.isInteger(edit.frame)) return null;
    const target = Math.max(0, Math.min(edit.frame, media.frames));
    const frame = trimPoint(times, part, edit.edge, times[target]);
    if (edit.edge === "left") {
      delta = part.from - frame;
      cut.from = frame;
    } else {
      delta = frame - part.to;
      cut.to = frame;
      at = part.last + 1 + Math.min(0, delta);
    }
    if (!delta || (times[cut.to] - times[cut.from]) / cut.clip.speed < 0.1 - 1e-9) return null;
  }

  const clips = cuts.map(({ clip, media, id, from, to }) => {
    const trimIn = media.times![from],
      trimOut = media.times![to];
    const duration = (trimOut - trimIn) / clip.speed;
    return { ...clip, id, duration, trimIn, trimOut };
  });
  const [next, linked] = layout(timeline, clips, index);
  let captions = subtitles;
  if (delta && subtitles.clips.length) {
    const seq = sequenceOf(next);
    // Map half-open subtitle intervals through the removed or inserted frames.
    const shift = (n: number, end: boolean) => {
      if (delta < 0) return n <= at ? n : Math.max(at, n + delta);
      return n < at || (end && n === at) ? n : n + delta;
    };
    captions = {
      ...subtitles,
      clips: subtitles.clips.flatMap((cue) => {
        const first = shift(cue.first, false),
          last = shift(cue.last + 1, true) - 1;
        return last < first
          ? []
          : [
              subtitleClip(
                seq.parts[seq.frameParts[first]].media,
                { ...cue, first, last },
                cue.id,
                seq.times,
              ),
            ];
      }),
    };
  }
  return command(timeline, { tracks: [next, linked, captions] });
}

// Adjacent splits play without seeking. Only a source discontinuity starts another run.
export function playbackRuns(sequence: Sequence, range: { first: number; last: number } | null) {
  const { frames, sourceFrames, parts, frameParts } = sequence;
  const runs: { first: number; last: number; from: number; to: number }[] = [];
  for (let n = range?.first ?? 0; n <= (range?.last ?? frames - 1); n++) {
    const frame = sourceFrames[n];
    const run = runs.at(-1);
    if (
      run &&
      run.to === frame &&
      parts[frameParts[run.first]].media === parts[frameParts[n]].media
    ) {
      run.last = n;
      run.to++;
    } else runs.push({ first: n, last: n, from: frame, to: frame + 1 });
  }
  return runs;
}

export function restoreSource(timeline: TimelineData) {
  const video = timeline.tracks[0];
  if (video.clips.length || !video.source) return null;
  const { sourceId, frames, times, edits } = video.source;
  const restored = createTimeline({ id: sourceId, frames }, times, edits);
  restored.tracks[1] = { ...timeline.tracks[1], clips: restored.tracks[1].clips };
  return command(timeline, restored);
}

function layout(
  timeline: TimelineData,
  order: TimelineClip[],
  splitIndex?: number,
): [VideoTrack, TimelineData["tracks"][1]] {
  const [video, audio] = timeline.tracks;
  const sound = new Map(video.clips.map((clip, i) => [clip.id, audio.clips[i]]));
  let start = 0;
  const clips = order.map((clip) => {
    const next = { ...clip, start };
    start += clip.duration;
    return next;
  });
  const linked = clips.map((clip) => {
    const old = sound.get(clip.id);
    const volume =
      old?.volume ?? (splitIndex === undefined ? clip.volume : audio.clips[splitIndex].volume);
    return { ...clip, id: old?.id ?? "audio-" + clip.id, volume };
  });
  let next: VideoTrack;
  if (video.sources && clips.length) {
    const sources: Record<string, VideoSource> = {};
    for (const clip of clips) sources[clip.sourceKey!] = sourceOf(video, clip);
    next = { ...video, sources, clips };
  } else next = { id: video.id, type: "video", source: sourceOf(video), clips };
  return [next, { ...audio, clips: linked }];
}

export function emptyTimeline(input: TimelineData): TimelineData {
  const [video, audio, subtitle] = input.tracks;
  return {
    tracks: [
      { id: video.id, type: "video", source: sourceOf(video), clips: [] },
      { ...audio, clips: [] },
      { ...subtitle, clips: [] },
    ],
  };
}

export function appendTimeline(timeline: TimelineData, input: TimelineData, label: string) {
  const [video, audio, subtitles] = timeline.tracks;
  const [incoming, sound, captions] = input.tracks;
  const source = sourceOf(incoming);
  if (!source.times || !incoming.clips.length) return null;
  const key = crypto.randomUUID();
  const sources = { ...video.sources, [key]: source };
  let existing = video.clips;
  if (!video.sources && existing.length) {
    const originalKey = crypto.randomUUID();
    sources[originalKey] = sourceOf(video);
    existing = existing.map((clip) => ({ ...clip, sourceKey: originalKey }));
  }
  const offset = sequenceOf(video).frames;
  const added = incoming.clips.map((clip, i) => ({
    id: key + "-" + i,
    sourceKey: key,
    label,
    sourceId: clip.sourceId,
    sourceUrl: clip.sourceUrl,
    start: clip.start,
    trimIn: clip.trimIn,
    trimOut: clip.trimOut,
    duration: clip.duration,
    speed: clip.speed,
    volume: clip.volume,
    unmutedVolume: clip.unmutedVolume,
  }));
  const clips = [...existing, ...added];
  const sounds = [
    ...audio.clips,
    ...added.map((clip, i) => ({
      ...clip,
      id: "audio-" + clip.id,
      volume: sound.clips[i].volume,
    })),
  ];
  const combined: TimelineData = {
    tracks: [
      { id: video.id, type: "video", sources, clips },
      { ...audio, clips: sounds },
      subtitles,
    ],
  };
  const [next, linked] = layout(combined, clips);
  const { times } = sequenceOf(next);
  const cues = captions.clips.map((cue) =>
    subtitleClip(
      source,
      { ...cue, first: cue.first + offset, last: cue.last + offset },
      key + "-" + cue.id,
      times,
    ),
  );
  return command(timeline, {
    tracks: [next, linked, { ...subtitles, clips: [...subtitles.clips, ...cues] }],
  });
}

export function moveClip(timeline: TimelineData, id: string, target: number) {
  const [video, , subtitles] = timeline.tracks;
  const from = video.clips.findIndex((clip) => clip.id === id);
  if (
    from < 0 ||
    from === target ||
    !Number.isInteger(target) ||
    target < 0 ||
    target >= video.clips.length
  )
    return null;
  const order = [...video.clips];
  order.splice(target, 0, ...order.splice(from, 1));
  const [next, linked] = layout(timeline, order);
  const before = sequenceOf(video);
  const after = sequenceOf(next);
  const original = new Map(before.parts.map((part) => [part.clip.id, part]));
  const cues: SubtitleClip[] = [];
  for (const part of after.parts) {
    const old = original.get(part.clip.id)!;
    for (const cue of subtitles.clips) {
      if (cue.last < old.first || cue.first > old.last) continue;
      const first = part.first + Math.max(0, cue.first - old.first);
      const last = part.first + Math.min(cue.last, old.last) - old.first;
      cues.push(
        subtitleClip(
          part.media,
          { ...cue, first, last },
          cue.first < old.first ? crypto.randomUUID() : cue.id,
          after.times,
        ),
      );
    }
  }
  return command(timeline, { tracks: [next, linked, { ...subtitles, clips: cues }] });
}

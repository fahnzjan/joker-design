import type { Artwork } from "./gallery";
import type { TimelineData } from "./video/timeline-model";
import type { Clip, Subtitle } from "./video/video-api";

export type Draft = {
  video?: Clip;
  timeline?: TimelineData;
  // Older workspaces keep frame overrides and subtitles outside the timeline.
  videoEdits?: Record<string, string>;
  videoSubtitles?: Subtitle[];
  prompt: string;
  reference: string;
  model: string;
  variant?: string;
  option?: string;
  ratio: string;
  resolution: string;
  count: number;
};

export type PromptPreset = {
  id: string;
  name: string;
  description?: string;
  mode: "append" | "replace";
  prompt: string;
};

// Apply the selected template to the outgoing task only, never to the editor.
export function generationDraft(draft: Draft, preset?: PromptPreset): Draft {
  if (!preset) return draft;
  const prompt =
    preset.mode === "append" && draft.prompt.trim()
      ? draft.prompt.trimEnd() + "，" + preset.prompt
      : preset.prompt;
  return { ...draft, prompt };
}

export const initial: Draft = {
  prompt: "",
  reference: "",
  model: "",
  ratio: "",
  resolution: "",
  count: 1,
};

export type Point = { x: number; y: number };
export type PictureNode = Point & {
  id: number;
  // Older saved boards used the internal ID as their display number.
  number?: number;
  draft: Draft;
  source?: number;
  results: string[];
  output: number;
};
// Node IDs start at 1. An empty board has active = 0 and keeps its next ID.
export type Board = { nodes: PictureNode[]; active: number; next: number; timeline?: TimelineData };
export type Job = { node: number; completed: number; total: number };
export const nodeWidth = 248;
export const nodeHeight = 254;

export function newBoard(draft = initial, id = 1): Board {
  return {
    nodes: [{ id, number: 1, x: 0, y: 0, draft, results: [], output: 0 }],
    next: id + 1,
    active: id,
  };
}

export function nodeName(node: PictureNode) {
  return (node.draft.video ? "视频 " : "图片 ") + String(node.number ?? node.id).padStart(2, "0");
}

export function videoDraft(clip: Clip, prompt = "", ratio = "16:9"): Draft {
  return {
    ...initial,
    prompt: prompt || clip.name,
    video: clip,
    ratio: clip.width && clip.height ? clip.width + ":" + clip.height : ratio,
  };
}

export function current(board: Board) {
  return board.nodes.find((node) => node.id === board.active);
}

export function updateNode(
  board: Board,
  id: number,
  update: (node: PictureNode) => PictureNode,
): Board {
  return { ...board, nodes: board.nodes.map((node) => (node.id === id ? update(node) : node)) };
}

export function updateDraft(board: Board, id: number, patch: Partial<Draft>): Board {
  return updateNode(board, id, (node) => ({
    ...node,
    draft: { ...node.draft, ...patch },
    source: patch.reference === undefined ? node.source : undefined,
  }));
}

export function updateTimeline(
  board: Board,
  id: number,
  previous: TimelineData | undefined,
  timeline: TimelineData,
): Board {
  const draft = board.nodes.find((n) => n.id === id)?.draft;
  const video = timeline.tracks[0];
  if (
    !draft?.video ||
    video.sources ||
    draft.video.id !== (video.source ?? video.clips[0]).sourceId ||
    draft.timeline !== previous
  )
    return board;
  return updateDraft(board, id, { timeline, videoEdits: undefined, videoSubtitles: undefined });
}

export function insertNode(
  board: Board,
  draft: Draft,
  source?: number,
  result?: string,
  below = false,
): Board {
  const origin = current(board);
  const x = origin ? origin.x + (below ? 0 : nodeWidth + 94) : 0;
  let y = origin ? origin.y + (below ? nodeHeight + 50 : 0) : 0;
  while (
    board.nodes.some(
      (node) => Math.abs(node.x - x) < nodeWidth + 44 && Math.abs(node.y - y) < nodeHeight + 22,
    )
  ) {
    y += nodeHeight + 50;
  }
  const taken = new Set(board.nodes.map((node) => node.number ?? node.id));
  let number = 1;
  while (taken.has(number)) number++;
  const node = {
    id: board.next,
    number,
    x,
    y,
    draft,
    source,
    results: result ? [result] : [],
    output: 0,
  };
  return { ...board, nodes: [...board.nodes, node], active: node.id, next: node.id + 1 };
}

export function outputSource(node: PictureNode, images: Map<string, Artwork>) {
  return images.get(node.results[node.output])?.src || node.draft.reference;
}

export function resolvedDraft(board: Board, images: Map<string, Artwork>): Draft {
  const node = current(board);
  if (!node) return initial;
  const parent = board.nodes.find((item) => item.id === node.source);
  return parent ? { ...node.draft, reference: outputSource(parent, images) } : node.draft;
}

export function connect(board: Board, source: number, target: number): Board {
  const byId = new Map(board.nodes.map((node) => [node.id, node]));
  if (!byId.has(source) || !byId.has(target)) return board;
  if (byId.get(source)?.draft.video || byId.get(target)?.draft.video) return board;
  for (let node = byId.get(source); node; node = node.source ? byId.get(node.source) : undefined) {
    if (node.id === target) return board;
  }
  return updateNode({ ...board, active: target }, target, (node) => ({
    ...node,
    source,
    draft: { ...node.draft, reference: "" },
  }));
}

export function removeNode(board: Board, id: number): Board {
  const nodes = board.nodes
    .filter((node) => node.id !== id)
    .map((node) => (node.source === id ? { ...node, source: undefined } : node));
  return {
    ...board,
    nodes,
    active: board.active === id ? (nodes.at(-1)?.id ?? 0) : board.active,
  };
}

export function appendResult(board: Board, id: number, imageId: string): Board {
  return updateNode(board, id, (node) => ({
    ...node,
    results: [...node.results, imageId],
    output: node.results.length,
  }));
}

export function removeResult(board: Board, imageId: string): Board {
  return {
    ...board,
    nodes: board.nodes.map((node) => {
      const results = node.results.filter((id) => id !== imageId);
      const chosen = results.indexOf(node.results[node.output]);
      return { ...node, results, output: chosen < 0 ? Math.max(0, results.length - 1) : chosen };
    }),
  };
}

export type Bounds = Point & { width: number; height: number };

// Keep each reference tree together. Siblings occupy separate rows and
// their parent sits halfway down the space reserved for the whole branch.
export function arrangeNodes(board: Board, width: number, height: number): Board {
  if (!board.nodes.length) return board;
  const groups = board.nodes.map((node) => ({
    node,
    columns: 1,
    rows: 1,
    x: 0,
    y: 0,
  }));
  type Group = (typeof groups)[number];
  const children = new Map(groups.map((g) => [g.node.id, [] as Group[]]));
  const roots = groups.filter((g) => {
    const siblings = g.node.source && children.get(g.node.source);
    if (!siblings) return true;
    siblings.push(g);
    return false;
  });
  function measure(group: Group) {
    const branch = children.get(group.node.id)!;
    if (!branch.length) return;
    group.rows = 0;
    for (const child of branch) {
      measure(child);
      group.columns = Math.max(group.columns, child.columns + 1);
      group.rows += child.rows;
    }
  }
  const dx = nodeWidth + 94,
    dy = nodeHeight + 76;
  function place(group: Group, col: number, row: number) {
    group.x = col * dx;
    group.y = (row + (group.rows - 1) / 2) * dy;
    for (const child of children.get(group.node.id)!) {
      place(child, col + 1, row);
      row += child.rows;
    }
  }
  roots.forEach(measure);
  const cells = roots.reduce((sum, g) => sum + g.columns * g.rows, 0);
  const aspect = Math.max(1, width - 100) / Math.max(1, height - 100);
  const ideal = Math.sqrt((cells * aspect * dy) / dx);
  const columns = Math.max(1, aspect > 1 ? Math.ceil(ideal) : Math.round(ideal));
  let col = 0,
    row = 0,
    rowHeight = 0;
  for (const group of roots) {
    if (col && col + group.columns > columns) {
      row += rowHeight;
      col = rowHeight = 0;
    }
    place(group, col, row);
    col += group.columns;
    rowHeight = Math.max(rowHeight, group.rows);
  }
  if (groups.every(({ node, x, y }) => node.x === x && node.y === y)) return board;
  return { ...board, nodes: groups.map(({ node, x, y }) => ({ ...node, x, y })) };
}

// Keep saved positions in the original coordinate system, even as the output
// changes aspect ratio. The image, ports and overlay share this same center.
export function nodeBounds(node: Point, ratio: string): Bounds {
  const [w, h] = (ratio || "1:1").split(":").map(Number);
  const scale = Math.min(nodeWidth / w, nodeHeight / h);
  const width = w * scale;
  const height = h * scale;
  return {
    x: node.x + (nodeWidth - width) / 2,
    y: node.y + (nodeHeight - height) / 2,
    width,
    height,
  };
}

export function frame(
  nodes: (Point & Partial<Bounds>)[],
  width: number,
  height: number,
  editor: number | { dock: number } = 0,
  fixedZoom?: number,
) {
  if (!nodes.length) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...nodes.map((n) => n.x));
  const top = Math.min(...nodes.map((n) => n.y));
  const right = Math.max(...nodes.map((n) => n.x + (n.width ?? nodeWidth)));
  const bottom = Math.max(...nodes.map((n) => n.y + (n.height ?? nodeHeight)));
  const above = editor ? 86 : 40;
  // The stage shifts by half the revealed dock height. Only an explicit fit
  // needs to reserve the full dock height when choosing a zoom level.
  const below = typeof editor === "object" ? 66 : editor ? editor + 72 : 56;
  const available = Math.max(1, height - above - below);
  const fitHeight = typeof editor === "object" ? Math.max(1, available - editor.dock) : available;
  const zoom =
    fixedZoom ??
    Math.min(
      1.8,
      Math.max(1, width - (width < 560 ? 70 : 108)) / (right - left),
      fitHeight / (bottom - top),
    );
  return {
    x: (width - (right + left) * zoom) / 2,
    y: above + (available - (bottom + top) * zoom) / 2,
    zoom,
  };
}

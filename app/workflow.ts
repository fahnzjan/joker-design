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
export type ImageOrigin = { node: number; result?: string };
export type PictureNode = Point & {
  id: number;
  // Older saved boards used the internal ID as their display number.
  number?: number;
  draft: Draft;
  // source is the next draft's input. Each generated version owns its ancestry.
  source?: number;
  origins?: Record<string, ImageOrigin | null>;
  results: string[];
  output: number;
};
// Node IDs start at 1. An empty board has active = 0 and keeps its next ID.
export type Board = { nodes: PictureNode[]; active: number; next: number; timeline?: TimelineData };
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

export function draftOrigin(board: Board, node: PictureNode): ImageOrigin | null {
  const parent = board.nodes.find((item) => item.id === node.source);
  return parent ? { node: parent.id, result: parent.results[parent.output] } : null;
}

export function resultOrigin(node: PictureNode): ImageOrigin | null {
  const id = node.results[node.output];
  if (!id) return null;
  if (node.origins) return node.origins[id] ?? null;
  // Legacy boards stored just one link and no upstream version.
  return node.source ? { node: node.source } : null;
}

function originsOf(node: PictureNode): Record<string, ImageOrigin | null> {
  return (
    node.origins ??
    Object.fromEntries(node.results.map((id) => [id, node.source ? { node: node.source } : null]))
  );
}

function withSource(node: PictureNode, source?: number): PictureNode {
  if (source === node.source) return node;
  return { ...node, source, origins: node.results.length ? originsOf(node) : undefined };
}

export function updateDraft(board: Board, id: number, patch: Partial<Draft>): Board {
  return updateNode(board, id, (node) => ({
    ...(patch.reference === undefined ? node : withSource(node)),
    draft: { ...node.draft, ...patch },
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
  // A version switch can bring an earlier parent back into view.
  const ancestors = new Set([source]);
  for (const id of ancestors) {
    if (id === target) return board;
    const node = byId.get(id);
    if (node?.source) ancestors.add(node.source);
    for (const origin of Object.values(node?.origins ?? {})) {
      if (origin) ancestors.add(origin.node);
    }
  }
  return updateNode({ ...board, active: target }, target, (node) => ({
    ...withSource(node, source),
    draft: { ...node.draft, reference: "" },
  }));
}

export function removeNode(board: Board, id: number): Board {
  const nodes = board.nodes
    .filter((node) => node.id !== id)
    .map((node) => {
      const next = node.source === id ? { ...node, source: undefined } : node;
      if (!node.origins || !Object.values(node.origins).some((origin) => origin?.node === id))
        return next;
      const origins = { ...node.origins };
      for (const key of Object.keys(origins)) {
        if (origins[key]?.node === id) origins[key] = null;
      }
      return { ...next, origins };
    });
  return {
    ...board,
    nodes,
    active: board.active === id ? (nodes.at(-1)?.id ?? 0) : board.active,
  };
}

export function appendResult(
  board: Board,
  id: number,
  imageId: string,
  origin?: ImageOrigin | null,
): Board {
  return updateNode(board, id, (node) => ({
    ...node,
    origins: {
      ...originsOf(node),
      [imageId]: origin === undefined ? draftOrigin(board, node) : origin,
    },
    results: [...node.results, imageId],
    output: node.results.length,
  }));
}

export function removeResult(board: Board, imageId: string): Board {
  return {
    ...board,
    nodes: board.nodes.map((node) => {
      if (!node.results.includes(imageId)) return node;
      const origins = { ...originsOf(node) };
      delete origins[imageId];
      const results = node.results.filter((id) => id !== imageId);
      const chosen = results.indexOf(node.results[node.output]);
      return {
        ...node,
        results,
        origins,
        output: chosen < 0 ? Math.max(0, results.length - 1) : chosen,
      };
    }),
  };
}

export type Bounds = Point & { width: number; height: number };

// The renderer and layout must use the same edges, including a submitted job's
// frozen input and a different historical source for the displayed version.
export function nodeSources(node: PictureNode, input: number | null | undefined) {
  const origin = resultOrigin(node)?.node;
  const ids = origin ? [origin] : [];
  if (input && input !== origin) ids.push(input);
  return ids;
}

// A second input can skip a column. Carry that wire through the nearest
// clear horizontal gap, leaving room for the title above each card.
export function connectionPath(from: Bounds, to: Bounds, obstacles?: Iterable<Bounds>) {
  const x = from.x + from.width;
  const y = from.y + from.height / 2;
  const end = to.y + to.height / 2;
  const bend = Math.max(40, Math.abs(to.x - x) * 0.5);
  const between =
    obstacles && to.x - x > columnGap * 2
      ? Array.from(obstacles).filter((b) => b.x >= x + 24 && b.x + b.width <= to.x - 24)
      : [];
  if (between.some((b) => b.y - 40 < Math.max(y, end) && b.y + b.height + 14 > Math.min(y, end))) {
    const left = Math.min(...between.map((b) => b.x)) - 8;
    const right = Math.max(...between.map((b) => b.x + b.width)) + 8;
    const middle = (y + end) / 2;
    let above = middle,
      below = middle;
    for (const b of between.sort((a, b) => b.y - a.y)) {
      if (b.y - 40 < above && b.y + b.height + 14 > above) above = b.y - 40;
    }
    for (const b of between.reverse()) {
      if (b.y - 40 < below && b.y + b.height + 14 > below) below = b.y + b.height + 14;
    }
    const lane = middle - above < below - middle ? above : below;
    const a = (left + x) / 2,
      b = (right + to.x) / 2;
    return `M${x} ${y} C${a} ${y},${a} ${lane},${left} ${lane} H${right} C${b} ${lane},${b} ${end},${to.x} ${end}`;
  }
  return `M${x} ${y} C${x + bend} ${y},${to.x - bend} ${end},${to.x} ${end}`;
}

const columnGap = 84;
const rowGap = 62; // Includes the title above each image or video.
type LayoutNode = Bounds & {
  node: PictureNode;
  parents: LayoutNode[];
  children: LayoutNode[];
  pending: number;
  depth: number;
};

// Assign each node to the first column after ALL its inputs. Pack columns
// independently so two unequal branches can share the same vertical space.
function layoutGroup(items: LayoutNode[]) {
  const queue = items.filter((item) => !item.parents.length);
  const layers: LayoutNode[][] = [];
  for (const item of queue) {
    (layers[item.depth] ??= []).push(item);
    for (const child of item.children) {
      child.depth = Math.max(child.depth, item.depth + 1);
      if (--child.pending === 0) queue.push(child);
    }
  }
  if (queue.length !== items.length) return; // Invalid cyclic board, keep its positions.
  const height = Math.max(
    ...layers.map((layer) => layer.reduce((sum, n) => sum + n.height + rowGap, -rowGap)),
  );
  let width = 0;
  for (const layer of layers) {
    // Order branches by their upstream centers. Preserve hand-placed sibling order.
    for (const n of layer) {
      n.y = n.parents.length ? n.parents.reduce((sum, p) => sum + p.y, 0) / n.parents.length : 0;
    }
    layer.sort((a, b) => a.y - b.y || a.node.y - b.node.y || a.node.x - b.node.x);
    const widest = Math.max(...layer.map((n) => n.width));
    let top = 0;
    for (const n of layer) {
      n.x = width + widest / 2;
      n.y = top + n.height / 2;
      top += n.height + rowGap;
    }
    for (const n of layer) n.y += (height - top + rowGap) / 2;
    width += widest + columnGap;
  }
  // Center parents over their children. In the forward pass only straighten
  // unbranched chains, so siblings don't all snap to their parent's height.
  function align(layer: LayoutNode[], direction: "parents" | "children") {
    let top = 0;
    for (const n of layer) {
      const neighbors = n[direction]
        .filter((other) => direction === "children" || other.children.length === 1)
        .map((other) => other.y);
      const target = neighbors.length ? (Math.min(...neighbors) + Math.max(...neighbors)) / 2 : n.y;
      n.y = Math.max(top + n.height / 2, target);
      top = n.y + n.height / 2 + rowGap;
    }
    let bottom = height;
    for (let i = layer.length - 1; i >= 0; i--) {
      const n = layer[i];
      n.y = Math.min(n.y, bottom - n.height / 2);
      bottom = n.y - n.height / 2 - rowGap;
    }
  }
  for (const layer of layers) align(layer, "parents");
  for (let i = layers.length - 2; i >= 0; i--) align(layers[i], "children");
  return {
    items,
    width: width - columnGap,
    height,
    left: Math.min(...items.map((n) => n.node.x - n.width / 2)),
    top: Math.min(...items.map((n) => n.node.y - n.height / 2)),
  };
}

export function arrangeNodes(
  board: Board,
  width: number,
  height: number,
  bounds: (node: PictureNode) => Bounds = (node) => nodeBounds(node, node.draft.ratio),
  input: (node: PictureNode) => number | null | undefined = (node) => node.source,
): Board {
  if (!board.nodes.length) return board;
  const nodes = new Map<number, LayoutNode>();
  for (const node of board.nodes) {
    const box = bounds(node);
    nodes.set(node.id, {
      node,
      width: Math.ceil(box.width),
      height: Math.ceil(box.height),
      x: 0,
      y: 0,
      parents: [],
      children: [],
      pending: 0,
      depth: 0,
    });
  }
  for (const item of nodes.values()) {
    for (const id of nodeSources(item.node, input(item.node))) {
      const parent = nodes.get(id);
      if (!parent) continue;
      parent.children.push(item);
      item.parents.push(parent);
      item.pending++;
    }
  }
  const remaining = new Set(nodes.values());
  const groups = [];
  for (const first of remaining) {
    const items = [first];
    remaining.delete(first);
    for (const item of items) {
      for (const other of [...item.parents, ...item.children]) {
        if (remaining.delete(other)) items.push(other);
      }
    }
    const group = layoutGroup(items);
    if (!group) return board;
    groups.push(group);
  }
  // Read the previous layout in rows, tolerating small differences in height.
  groups.sort((a, b) => a.top - b.top);
  const ordered: typeof groups = [];
  for (let i = 0; i < groups.length;) {
    let end = i + 1;
    while (end < groups.length && groups[end].top - groups[i].top < rowGap) end++;
    ordered.push(...groups.slice(i, end).sort((a, b) => a.left - b.left));
    i = end;
  }
  // Try nearby wrap widths and choose the one with the largest fitted preview.
  const area = ordered.reduce((sum, g) => sum + (g.width + columnGap) * (g.height + rowGap), 0);
  const { availableWidth, availableHeight } = frameSpace(width, height);
  const ideal = Math.sqrt((area * availableWidth) / availableHeight);
  const widest = Math.max(...ordered.map((g) => g.width));
  function pack(limit: number) {
    let x = 0,
      y = 0,
      right = 0,
      bottom = 0;
    const offsets = ordered.map((g) => {
      if (x && x + g.width > limit) {
        x = 0;
        y = bottom + rowGap;
      }
      const point = { x, y };
      right = Math.max(right, x + g.width);
      bottom = Math.max(bottom, y + g.height);
      x += g.width + columnGap;
      return point;
    });
    return { offsets, zoom: Math.min(availableWidth / right, availableHeight / bottom) };
  }
  let best = pack(widest);
  for (const factor of [0.8, 1, 1.2, 1.4]) {
    const candidate = pack(Math.max(widest, ideal * factor));
    if (candidate.zoom > best.zoom) best = candidate;
  }
  ordered.forEach((g, i) => {
    for (const n of g.items) {
      n.x = Math.round(n.x + best.offsets[i].x);
      n.y = Math.round(n.y + best.offsets[i].y);
    }
  });
  // Saved positions use a fixed-size box. Anchor the active center in world space.
  const anchor = nodes.get(board.active) ?? nodes.get(board.nodes[0].id)!;
  const dx = anchor.node.x - anchor.x,
    dy = anchor.node.y - anchor.y;
  const arranged = board.nodes.map((node) => {
    const item = nodes.get(node.id)!;
    const x = item.x + dx,
      y = item.y + dy;
    return x === node.x && y === node.y ? node : { ...node, x, y };
  });
  return arranged.every((n, i) => n === board.nodes[i]) ? board : { ...board, nodes: arranged };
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

function frameSpace(width: number, height: number, editor: number | { dock: number } = 0) {
  const above = editor ? 86 : 40;
  // The stage shifts by half the revealed dock height. Only an explicit fit
  // needs to reserve the full dock height when choosing a zoom level.
  const below = typeof editor === "object" ? 66 : editor ? editor + 72 : 56;
  return {
    above,
    availableWidth: Math.max(1, width - (width < 560 ? 70 : 108)),
    availableHeight: Math.max(1, height - above - below),
  };
}

export function frame(
  nodes: (Point & Partial<Bounds>)[],
  width: number,
  height: number,
  editor: number | { dock: number } = 0,
  fixedZoom?: number,
  focus?: Bounds,
) {
  if (!nodes.length) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...nodes.map((n) => n.x));
  const top = Math.min(...nodes.map((n) => n.y));
  const right = Math.max(...nodes.map((n) => n.x + (n.width ?? nodeWidth)));
  const bottom = Math.max(...nodes.map((n) => n.y + (n.height ?? nodeHeight)));
  const { above, availableWidth, availableHeight: available } = frameSpace(width, height, editor);
  const fitHeight = typeof editor === "object" ? Math.max(1, available - editor.dock) : available;
  const zoom =
    fixedZoom ?? Math.min(1.8, availableWidth / (right - left), fitHeight / (bottom - top));
  // On dense boards keep the selection readable without scrolling past either edge.
  if (focus && zoom < 0.6) {
    const scale = Math.min(0.6, availableWidth / focus.width, fitHeight / focus.height);
    const center = (start: number, end: number, target: number, space: number) => {
      const half = Math.min((end - start) / 2, space / (2 * scale));
      return Math.min(end - half, Math.max(start + half, target)) * scale;
    };
    return {
      x: width / 2 - center(left, right, focus.x + focus.width / 2, availableWidth),
      y: above + available / 2 - center(top, bottom, focus.y + focus.height / 2, fitHeight),
      zoom: scale,
    };
  }
  return {
    x: (width - (right + left) * zoom) / 2,
    y: above + (available - (bottom + top) * zoom) / 2,
    zoom,
  };
}

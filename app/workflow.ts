import type { Artwork } from "./gallery";

export type Draft = {
  prompt: string;
  reference: string;
  model: string;
  ratio: string;
  resolution: string;
  count: number;
};

export const initial: Draft = {
  prompt: "",
  reference: "",
  model: "",
  ratio: "1:1",
  resolution: "1K",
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
export type Board = { nodes: PictureNode[]; active: number; next: number };
export type Job = { node: number; completed: number; total: number; preview: boolean };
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
  return "图片 " + String(node.number ?? node.id).padStart(2, "0");
}

export function current(board: Board) {
  return board.nodes.find((node) => node.id === board.active)!;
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

export function insertNode(
  board: Board,
  draft: Draft,
  source?: number,
  result?: string,
  below = false,
): Board {
  const origin = current(board);
  const x = below ? origin.x : origin.x + nodeWidth + 94;
  let y = below ? origin.y + nodeHeight + 50 : origin.y;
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
  return { nodes: [...board.nodes, node], active: node.id, next: node.id + 1 };
}

export function outputSource(node: PictureNode, images: Map<string, Artwork>) {
  return images.get(node.results[node.output])?.src || node.draft.reference;
}

export function resolvedDraft(board: Board, images: Map<string, Artwork>): Draft {
  const node = current(board);
  const parent = board.nodes.find((item) => item.id === node.source);
  return parent ? { ...node.draft, reference: outputSource(parent, images) } : node.draft;
}

export function connect(board: Board, source: number, target: number): Board {
  const byId = new Map(board.nodes.map((node) => [node.id, node]));
  if (!byId.has(source) || !byId.has(target)) return board;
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
  if (board.nodes.length === 1)
    return newBoard({ ...initial, model: current(board).draft.model }, board.next);
  const nodes = board.nodes
    .filter((node) => node.id !== id)
    .map((node) => (node.source === id ? { ...node, source: undefined } : node));
  return {
    ...board,
    nodes,
    active: board.active === id ? nodes[nodes.length - 1].id : board.active,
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

// Keep saved positions in the original coordinate system, even as the output
// changes aspect ratio. The image, ports and overlay share this same center.
export function nodeBounds(node: Point, ratio: string): Bounds {
  const [w, h] = ratio.split(":").map(Number);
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
  editor = 0,
) {
  const left = Math.min(...nodes.map((n) => n.x));
  const top = Math.min(...nodes.map((n) => n.y));
  const right = Math.max(...nodes.map((n) => n.x + (n.width ?? nodeWidth)));
  const bottom = Math.max(...nodes.map((n) => n.y + (n.height ?? nodeHeight)));
  const above = editor ? 86 : 40;
  const below = editor ? editor + 72 : 56;
  const available = Math.max(1, height - above - below);
  const zoom = Math.min(
    1.8,
    Math.max(1, width - (width < 560 ? 70 : 108)) / (right - left),
    available / (bottom - top),
  );
  return {
    x: (width - (right + left) * zoom) / 2,
    y: above + (available - (bottom + top) * zoom) / 2,
    zoom,
  };
}

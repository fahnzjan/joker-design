import Image from "next/image";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Copy,
  Download,
  ImageIcon,
  Scan,
  Expand,
  Film,
  ImagePlus,
  Link2,
  LayoutGrid,
  LoaderCircle,
  Minus,
  Plus,
  Search,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { CanvasImage } from "./canvas-image";
import { PreviewCache, onScreen, pixelZoom, workspaceImage } from "./image-levels";
import type { Artwork } from "./gallery";
import type { TimelineHistory } from "./video/timeline-model";
import { useTimelineCache } from "./video/timeline";
import { VideoNode, VideoReceiptNotice, useTimelineExport } from "./video/frame-editor";
import { videoNodePosters, needsReview } from "./video/video-api";
import { VideoComposer } from "./video/video-composer";
import {
  arrangeNodes,
  connect,
  current,
  frame,
  initial,
  insertNode,
  nodeBounds,
  nodeName,
  outputSource,
  removeNode,
  updateDraft,
  updateNode,
  updateTimeline,
  type Board,
  type Draft,
  type Bounds,
  type Job,
  type PictureNode,
  type Point,
} from "./workflow";

type Props = {
  activeRatio: string;
  board: Board;
  setBoard: Dispatch<SetStateAction<Board>>;
  images: Map<string, Artwork>;
  job: Job | null;
  errors: Record<number, string>;
  run: () => void;
  cancel: () => void;
  open: (node: PictureNode) => void;
  notify: (text: string) => void;
  help: () => void;
  children: ReactNode;
  unsaved: boolean;
};

function animateCanvas(update: (progress: number) => void) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update(1);
    return;
  }
  const start = performance.now();
  let frameId: number;
  function tick(now: number) {
    const t = Math.min(1, Math.max(0, (now - start) / 260));
    update(t * t * (3 - 2 * t));
    if (t < 1) frameId = requestAnimationFrame(tick);
  }
  tick(start);
  return () => cancelAnimationFrame(frameId);
}

// Animate only the displayed size. Dragging and viewport fitting use live coordinates.
function useAnimatedBounds(id: number, ratio: string, target: Bounds): Bounds {
  const { width, height } = target;
  const previous = useRef({ id, ratio, width, height });
  const [size, setSize] = useState<Pick<Bounds, "width" | "height"> | null>(null);

  useLayoutEffect(() => {
    const from = previous.current;
    const to = { id, ratio, width, height };
    if (
      from.id !== id ||
      from.ratio === ratio ||
      (from.width === width && from.height === height)
    ) {
      previous.current = to;
      setSize(null);
      return;
    }

    return animateCanvas((ease) => {
      if (ease === 1) {
        previous.current = to;
        setSize(null);
        return;
      }
      previous.current = {
        id,
        ratio,
        width: from.width + (width - from.width) * ease,
        height: from.height + (height - from.height) * ease,
      };
      setSize(previous.current);
    });
  }, [id, ratio, width, height]);

  if (!size) return target;
  return {
    x: target.x + (width - size.width) / 2,
    y: target.y + (height - size.height) / 2,
    width: size.width,
    height: size.height,
  };
}

function useVideoPosters(board: Board) {
  const [posters, setPosters] = useState(() => new Map<string, string | undefined>());
  // One batch at a time. Focusing, panning and duplicating a node don't change this key.
  const missing = new Set<string>();
  for (const {
    draft: { video },
  } of board.nodes) {
    if (
      video?.status === "completed" &&
      !posters.has(video.id) &&
      /^[a-f0-9]{48}$/.test(video.id)
    ) {
      missing.add(video.id);
    }
    if (missing.size === 24) break;
  }
  const batch = [...missing].sort().join(",");
  useEffect(() => {
    if (!batch) return;
    const ctrl = new AbortController();
    const ids = batch.split(",");
    async function load() {
      const covers = await videoNodePosters(ids, ctrl.signal).catch(() => undefined);
      if (ctrl.signal.aborted) return;
      // Missing files must not keep later batches waiting.
      setPosters((previous) => {
        const next = new Map(previous);
        for (const id of ids) next.set(id, covers?.get(id));
        return next;
      });
    }
    void load();
    return () => ctrl.abort();
  }, [batch]);
  return posters;
}

export function Canvas({
  activeRatio,
  board,
  setBoard,
  images,
  job,
  errors,
  run,
  cancel,
  open,
  notify,
  help,
  children,
  unsaved,
}: Props) {
  const active = current(board);
  const video = active?.draft.video;
  const review = video && needsReview(video) ? video : null;
  const originalVideo = review ?? (video?.status === "failed" ? video : null);
  const useClipPanel = !!video && !originalVideo;
  const posters = useVideoPosters(board);
  const [sharedHistory, setSharedHistory] = useState<TimelineHistory>();
  const timelineCache = useTimelineCache();
  const timelineExport = useTimelineExport();
  const [videoTools, setVideoTools] = useState<HTMLDivElement | null>(null);
  const [videoDock, setVideoDock] = useState<HTMLDivElement | null>(null);
  const [retainDock, setRetainDock] = useState(false);
  const revealedHeight = useRef(0);
  const playbackButton = useRef<HTMLButtonElement>(null);
  const insertDialog = useRef<HTMLDialogElement>(null);
  const [addingVideo, setAddingVideo] = useState(false);
  const inserted = useRef(false);
  const [screen, setScreen] = useState({ width: 0, height: 0, dpr: 1 });
  const [previewCache] = useState(() => new PreviewCache());
  const [view, renderView] = useState({ x: 0, y: 0, zoom: 1 });
  const cancelCenter = useRef<(() => void) | undefined>(undefined);
  const [editing, setEditing] = useState(true);
  const [sizes, setSizes] = useState<
    Record<number, { src: string; width: number; height: number }>
  >({});
  const editor = useRef<HTMLDivElement>(null);
  const [list, setList] = useState(false);
  const [query, setQuery] = useState("");
  const [link, setLink] = useState<number | "reference">();
  const [pan, setPan] = useState(false);
  const [moving, setMoving] = useState<(Point & { id: number }) | null>(null);
  const drag = useRef<{
    start: Point;
    origin: Point;
    id?: number;
    pointer: number;
    blank: boolean;
    dragged: boolean;
  } | null>(null);
  const workspace = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const nodes = board.nodes.map((node) => (moving?.id === node.id ? { ...node, ...moving } : node));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  function bounds(node: PictureNode) {
    const clip = node.draft.video;
    if (clip?.width && clip.height) return nodeBounds(node, `${clip.width}:${clip.height}`);
    const art = images.get(node.results[node.output]);
    const size = sizes[node.id];
    const ratio =
      size && size.src === outputSource(node, images)
        ? size.width + ":" + size.height
        : (art?.ratio ?? (node.id === board.active ? activeRatio : node.draft.ratio));
    return nodeBounds(node, ratio);
  }
  const selected = byId.get(board.active);
  const rect = useAnimatedBounds(
    board.active,
    activeRatio,
    selected ? bounds(selected) : { x: 0, y: 0, width: 0, height: 0 },
  );
  function displayBounds(node: PictureNode) {
    return node.id === board.active ? rect : bounds(node);
  }
  const chosenResult = active && images.get(active.results[active.output]);
  const selectedImage = active && outputSource(active, images);
  const center = view.x + (rect.x + rect.width / 2) * view.zoom;
  const top = view.y + rect.y * view.zoom;
  const bottom = top + rect.height * view.zoom;
  const showing = !!active && editing && !link;
  const dockOpen = showing && useClipPanel;
  const dockMounted = showing || (retainDock && video?.status === "completed");
  const matches = board.nodes.filter(
    (node) =>
      (link !== "reference" || (node.id !== board.active && outputSource(node, images))) &&
      (nodeName(node) + " " + node.draft.prompt + " " + node.draft.model)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );

  function focusStage() {
    stage.current?.focus({ preventScroll: true });
  }
  // Manual navigation and explicit fits take over from a pending focus animation.
  function setView(next: SetStateAction<typeof view>) {
    cancelCenter.current?.();
    renderView(next);
  }
  function panelSpace() {
    const panel = editor.current;
    return panel?.classList.contains("clip-panel")
      ? { dock: panel.offsetHeight }
      : panel?.offsetHeight;
  }
  function centerOn(node: PictureNode) {
    const box = stage.current!;
    const target = frame(
      [bounds(node)],
      box.clientWidth,
      box.clientHeight,
      panelSpace(),
      view.zoom,
    );
    cancelCenter.current?.();
    const dx = target.x - view.x;
    const dy = target.y - view.y;
    if (Math.hypot(dx, dy) < 0.5) return;
    cancelCenter.current = animateCanvas((progress) => {
      renderView({ x: view.x + dx * progress, y: view.y + dy * progress, zoom: view.zoom });
    });
  }
  function showList() {
    setQuery("");
    setList(true);
    search.current?.focus();
  }
  function arrange() {
    const box = stage.current;
    if (!box || !board.nodes.length) return;
    const { clientWidth: width, clientHeight: height } = box;
    const next = arrangeNodes(board, width, height);
    if (next !== board) setBoard(next);
    setList(false);
    setLink(undefined);
    setEditing(false);
    setView(frame(next.nodes, width, height));
    focusStage();
  }
  function fit(items: PictureNode[]) {
    const box = stage.current;
    if (box)
      setView(
        frame(
          items.map(bounds),
          box.clientWidth,
          box.clientHeight,
          editing || items.length === 1 ? panelSpace() : 0,
        ),
      );
  }
  function zoom(factor: number, pointer?: Point) {
    const box = stage.current!;
    const anchor = pointer ?? { x: box.clientWidth / 2, y: box.clientHeight / 2 };
    const { maxZoom } = latest.current;
    setView((prev) => {
      // Switching from a magnified video to an image must not reverse a zoom-in.
      const limit = Math.max(maxZoom, prev.zoom);
      const scale = Math.max(Math.min(0.1, prev.zoom), Math.min(limit, prev.zoom * factor));
      const ratio = scale / prev.zoom;
      return {
        x: anchor.x + (prev.x - anchor.x) * ratio,
        y: anchor.y + (prev.y - anchor.y) * ratio,
        zoom: scale,
      };
    });
  }
  const original =
    active && !video && selectedImage && sizes[active.id]?.src === selectedImage
      ? sizes[active.id]
      : undefined;
  const nativeZoom = original ? pixelZoom(original, rect, screen.dpr) : 0;
  const atNative = Math.abs(view.zoom - nativeZoom) < 0.00001;
  function togglePixels() {
    if (!active || !nativeZoom) return;
    if (atNative) return fit([active]);
    const target = frame([bounds(active)], screen.width, screen.height, 0, nativeZoom);
    setEditing(false);
    setView(target);
    focusStage();
  }
  const maxZoom = video ? 3 : 30;
  const latest = useRef({ board, bounds, maxZoom });
  useLayoutEffect(() => {
    latest.current = { board, bounds, maxZoom };
  });
  // One distance drives the panel, stage and toolbars. Reverse from the last
  // painted position, and keep the portal alive until it is fully off screen.
  useLayoutEffect(() => {
    const surface = workspace.current!;
    const panel = editor.current;
    let cancel: (() => void) | undefined;
    let target = -1;
    function moveTo(height: number) {
      if (target === height) return;
      target = height;
      cancel?.();
      const start = revealedHeight.current;
      function paint(progress: number) {
        const next = start + (height - start) * progress;
        revealedHeight.current = next;
        surface.style.setProperty("--dock-space", next + "px");
        if (progress === 1 && !dockOpen) setRetainDock(false);
      }
      if (start === height) paint(1);
      else cancel = animateCanvas(paint);
    }
    if (!dockOpen || !panel || !videoDock) {
      moveTo(0);
      return () => cancel?.();
    }
    setRetainDock(true);
    const observer = new ResizeObserver(() => moveTo(panel.getBoundingClientRect().height));
    observer.observe(panel);
    return () => {
      observer.disconnect();
      cancel?.();
    };
  }, [dockOpen, videoDock]);
  useLayoutEffect(() => {
    const box = stage.current!;
    const surface = workspace.current!;
    let gestureScale = 0;
    let lastWheel: (Point & { time: number }) | undefined;
    function endScroll() {
      lastWheel = undefined;
    }
    function wheel(event: WheelEvent) {
      if (
        event.target instanceof Element &&
        event.target.closest(".clip-panel, .video-insert, .video-tools, .receipt-notice")
      )
        return;
      // Keep panning even when the moving editor passes under the pointer.
      const continuing =
        lastWheel &&
        event.timeStamp - lastWheel.time < 180 &&
        event.clientX === lastWheel.x &&
        event.clientY === lastWheel.y;
      if (!continuing && !event.ctrlKey && !event.metaKey && event.target instanceof Element) {
        const text = event.target.closest("textarea, .node-error");
        const scrollText =
          text &&
          text.scrollHeight > text.clientHeight &&
          Math.abs(event.deltaY) > Math.abs(event.deltaX);
        if (scrollText || event.target.closest(".menu, .node-list")) {
          endScroll();
          return;
        }
      }
      lastWheel = { x: event.clientX, y: event.clientY, time: event.timeStamp };
      event.preventDefault();
      if (drag.current || gestureScale) return;
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.clientHeight : 1;
      // Chromium reports a trackpad pinch as a Ctrl+wheel event.
      if (!event.ctrlKey && !event.metaKey) {
        const dx = event.deltaX * units;
        const dy = event.deltaY * units;
        setView((prev) => ({ ...prev, x: prev.x - dx, y: prev.y - dy }));
        return;
      }
      const rect = box.getBoundingClientRect();
      const delta = Math.max(-200, Math.min(200, event.deltaY * units));
      zoom(Math.exp(-delta * (event.ctrlKey && event.deltaMode === 0 ? 0.01 : 0.002)), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    }
    // Safari exposes pinch separately, with scale relative to gesturestart.
    function pinch(event: Event) {
      if (event.target instanceof Element && event.target.closest(".clip-panel")) {
        gestureScale = 0;
        return;
      }
      event.preventDefault();
      const { scale, clientX, clientY } = event as MouseEvent & { scale: number };
      if (event.type === "gestureend") {
        gestureScale = 0;
        return;
      }
      if (event.type === "gesturechange" && gestureScale && !drag.current && scale > 0) {
        const rect = box.getBoundingClientRect();
        zoom(scale / gestureScale, { x: clientX - rect.left, y: clientY - rect.top });
      }
      gestureScale = scale || 1;
    }
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    for (const type of gestures)
      surface.addEventListener(type, pinch, { capture: true, passive: false });
    surface.addEventListener("wheel", wheel, { passive: false });
    surface.addEventListener("pointerdown", endScroll, true);
    const observer = new ResizeObserver(() => {
      const width = box.clientWidth,
        height = box.clientHeight;
      setScreen({ width, height, dpr: window.devicePixelRatio || 1 });
      const { board, bounds } = latest.current;
      const selected = current(board);
      const space = panelSpace();
      if (selected && typeof space === "object") {
        setView(frame([bounds(selected)], width, height, space));
        return;
      }
      const all = frame(board.nodes.map(bounds), width, height, space);
      setView(selected && all.zoom < 0.5 ? frame([bounds(selected)], width, height, space) : all);
    });
    // Resizing the dock must not trigger a new fit or cancel a focus gesture.
    observer.observe(surface);
    const density = () => setScreen((prev) => ({ ...prev, dpr: window.devicePixelRatio || 1 }));
    window.addEventListener("resize", density);
    focusStage();
    return () => {
      cancelCenter.current?.();
      observer.disconnect();
      window.removeEventListener("resize", density);
      surface.removeEventListener("wheel", wheel);
      surface.removeEventListener("pointerdown", endScroll, true);
      for (const type of gestures) surface.removeEventListener(type, pinch, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (active && inserted.current) {
      inserted.current = false;
      fit([active]);
    }
  }, [board.active]);
  // Only reveal a fully offscreen job at launch.
  const runningId = job?.node;
  useLayoutEffect(() => {
    const box = stage.current;
    const { board, bounds } = latest.current;
    const selected = current(board);
    if (!box || !selected || runningId !== selected.id) return;
    const item = bounds(selected);
    const width = box.clientWidth,
      height = box.clientHeight;
    const editorHeight = panelSpace();
    setView((prev) => {
      const left = prev.x + item.x * prev.zoom;
      const top = prev.y + item.y * prev.zoom;
      if (
        left + item.width * prev.zoom < 0 ||
        left > width ||
        top + item.height * prev.zoom < 0 ||
        top > height
      )
        return frame([item], width, height, editorHeight);
      return prev;
    });
  }, [runningId]);
  useEffect(() => {
    if (list) search.current?.focus();
  }, [list]);
  function activate(node: PictureNode, locate = false) {
    if (link !== undefined) {
      const source = link === "reference" ? node : byId.get(link);
      const target = link === "reference" ? active : node;
      if (!source || !target || target.id === source.id) {
        setLink(undefined);
        setList(false);
        return;
      }
      if (target.draft.video) return notify("视频节点不接收图片连线，请先抽取图片节点");
      if (!outputSource(source, images)) return notify("该节点还没有可引用的图片");
      if (job?.node === target.id) return notify("生成中的节点暂时不能更换参考图");
      const next = connect(board, source.id, target.id);
      if (next === board) return notify("这条连线会形成循环，请选择其他节点");
      if (
        target.source !== source.id &&
        (target.source || target.draft.reference) &&
        !window.confirm("该节点已有参考图，要替换为上游图片吗？")
      )
        return;
      if (link === "reference") fit([source, target]);
      else if (locate) fit([target]);
      setBoard(next);
      setLink(undefined);
    } else {
      setBoard((prev) => ({ ...prev, active: node.id }));
      if (locate) centerOn(node);
    }
    setEditing(true);
    setList(false);
    focusStage();
  }
  function insertMedia(draft: Draft, origin = board.active) {
    inserted.current = true;
    setBoard((prev) =>
      (origin === 0 ? !prev.nodes.length : prev.nodes.some((n) => n.id === origin))
        ? insertNode({ ...prev, active: origin }, draft)
        : prev,
    );
    setEditing(true);
    setLink(undefined);
    setList(false);
    insertDialog.current?.close();
    focusStage();
  }
  function add(mode: "empty" | "copy" | "child", parent = active) {
    if (!parent) {
      if (mode === "empty") insertMedia(initial);
      return;
    }
    if (mode === "child" && !outputSource(parent, images))
      return notify("请先上传参考图或生成一张图片，再引用它");
    const draft =
      mode === "copy"
        ? { ...parent.draft }
        : mode === "child"
          ? { ...parent.draft, reference: "", prompt: "", count: 1 }
          : { ...initial, model: parent.draft.model, variant: parent.draft.variant };
    const source = mode === "child" ? parent.id : mode === "copy" ? parent.source : undefined;
    const next = insertNode(
      { ...board, active: parent.id },
      draft,
      source,
      undefined,
      mode === "copy",
    );
    setBoard(next);
    setEditing(true);
    setLink(undefined);
    setList(false);
    const added = current(next)!;
    const pair = [parent, added];
    const box = stage.current!;
    const view = frame(pair.map(bounds), box.clientWidth, box.clientHeight, panelSpace());
    if (view.zoom < 0.58) fit([added]);
    else setView(view);
    focusStage();
  }
  function startLink() {
    if (!active) return;
    if (link) {
      setLink(undefined);
      return;
    }
    if (!outputSource(active, images)) return notify("请先上传参考图或生成一张图片，再连线");
    if (nodes.length === 1) return notify("点击节点右侧的 + 可直接创建下游节点");
    setLink(active.id);
    setList(false);
    focusStage();
  }
  function remove() {
    if (!active) return;
    if (job?.node === active.id || nodes.some((n) => n.id === job?.node && n.source === active.id))
      return notify("请先等待生成结束或取消任务");
    const hasChildren = board.nodes.some((n) => n.source === active.id);
    if (
      !window.confirm(
        "删除" +
          nodeName(active) +
          "？" +
          (hasChildren ? "下游引用会断开。" : "") +
          "已生成的作品会保留。",
      )
    )
      return;
    const next = removeNode(board, active.id);
    setBoard(next);
    setEditing(true);
    setLink(undefined);
    fit(next.nodes);
    focusStage();
  }

  useEffect(() => {
    function down(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]") || event.isComposing || event.defaultPrevented)
        return;
      const target = event.target as HTMLElement;
      const editingField = target.matches("input, textarea, select, [contenteditable=true]");
      if (event.key === "Escape") {
        if (document.querySelector(".clip-menu:popover-open")) return;
        if (!list && !link && !editing) return;
        if (!list && !link && !editingField) setEditing(false);
        setLink(undefined);
        setList(false);
        setPan(false);
        return;
      }
      if (
        event.code === "Space" &&
        target.closest(".film-cell") &&
        showing &&
        playbackButton.current
      ) {
        event.preventDefault();
        if (!event.repeat) playbackButton.current.click();
        return;
      }
      if (
        target.closest(".clip-panel, .receipt-notice") ||
        editingField ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (event.metaKey || event.ctrlKey) {
        const action: Record<string, () => void> = {
          f: showList,
          d: () => add("copy"),
          l: startLink,
          enter: () => {
            if (active && !video && !job && !link) {
              setEditing(true);
              run();
            }
          },
        };
        const fn = action[event.key.toLowerCase()];
        if (fn) {
          event.preventDefault();
          if (!event.repeat) fn();
        }
      } else if (event.key === "Tab" && (target === stage.current || target === document.body)) {
        event.preventDefault();
        if (!event.repeat) add("empty");
      } else if (event.code === "Space" && !target.closest("button,a,video")) {
        event.preventDefault();
        if (showing && playbackButton.current) {
          if (!event.repeat) playbackButton.current.click();
        } else setPan(true);
      }
    }
    function up(event: KeyboardEvent) {
      if (event.code === "Space") setPan(false);
    }
    function reset() {
      setPan(false);
      drag.current = null;
      setMoving(null);
    }
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", reset);
    };
  });

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    const element = event.target as HTMLElement;
    if (element.closest(".video-tools, .video-dock, video") || (!pan && element.closest("button")))
      return;
    cancelCenter.current?.();
    let node = pan
      ? undefined
      : board.nodes.find(
          (n) => n.id === Number(element.closest("[data-node]")?.getAttribute("data-node")),
        );
    // Pan an enlarged photo without moving its saved node.
    const oversized =
      rect.width * view.zoom > screen.width || rect.height * view.zoom > screen.height;
    if (
      node &&
      node.id === board.active &&
      !video &&
      !link &&
      selectedImage &&
      (atNative || (view.zoom > 2 && oversized))
    )
      node = undefined;
    if (node && link) {
      activate(node);
      return;
    }
    if (node) activate(node);
    else {
      setList(false);
      focusStage();
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      blank: !node && !pan && !list && !link,
      dragged: false,
      start: { x: event.clientX, y: event.clientY },
      origin: node ?? view,
      id: node?.id,
    };
  }
  function trackGesture(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    // Once a drag starts, returning to the starting point must not trigger focus.
    gesture.dragged ||=
      Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) >= 4;
    return gesture;
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = trackGesture(event);
    if (!gesture?.dragged) return;
    const scale = gesture.id ? view.zoom : 1;
    const x = gesture.origin.x + (event.clientX - gesture.start.x) / scale;
    const y = gesture.origin.y + (event.clientY - gesture.start.y) / scale;
    if (gesture.id) setMoving({ x, y, id: gesture.id });
    else setView({ ...view, x, y });
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const gesture = trackGesture(event);
    if (!gesture) return;
    if (event.type === "pointerup" && !gesture.dragged) {
      if (gesture.blank) setEditing(false);
      const node = gesture.id && byId.get(gesture.id);
      if (node) centerOn(node);
    } else if (gesture.id && event.type === "pointerup") {
      const id = gesture.id;
      const x = gesture.origin.x + (event.clientX - gesture.start.x) / view.zoom;
      const y = gesture.origin.y + (event.clientY - gesture.start.y) / view.zoom;
      if (x !== gesture.origin.x || y !== gesture.origin.y)
        setBoard((prev) => updateNode(prev, id, (node) => ({ ...node, x, y })));
    }
    drag.current = null;
    setMoving(null);
  }
  return (
    <section ref={workspace} className="workspace" aria-label="创作画布">
      {showing && review && <VideoReceiptNotice key={active.id + ":" + review.id} />}
      <dialog className="video-insert" ref={insertDialog} onClose={() => setAddingVideo(false)}>
        <button
          className="close-video"
          aria-label="关闭"
          onClick={() => insertDialog.current?.close()}
        >
          <X size={18} />
        </button>
        <h2>添加视频节点</h2>
        {addingVideo && (
          <VideoComposer loggedIn ready login={() => {}} onVideo={(draft) => insertMedia(draft)} />
        )}
      </dialog>
      <div className="stage-wrap">
        <div className="boardbar">
          <button
            onClick={arrange}
            disabled={!nodes.length}
            aria-label="整理节点"
            title="整理节点并显示全部"
          >
            <LayoutGrid size={17} />
            <span>整理节点</span>
          </button>
          <button onClick={() => add("empty")} aria-label="添加图片" title="添加图片 Tab">
            <Plus size={17} />
            <span>添加图片</span>
          </button>
          <button
            aria-label="添加视频节点"
            title="生成、导入或选择已有视频"
            onClick={() => {
              setAddingVideo(true);
              insertDialog.current?.showModal();
            }}
          >
            <Film size={17} />
            <span>添加视频</span>
          </button>
          <button onClick={help} aria-label="画布帮助" title="画布快捷键">
            <CircleHelp size={17} />
          </button>
        </div>
        <div
          ref={stage}
          role="application"
          aria-label="节点工作区"
          tabIndex={-1}
          className={"stage" + (pan ? " panning" : "") + (link ? " linking" : "")}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={finish}
          onPointerCancel={finish}
          style={{
            backgroundPosition: view.x + "px " + view.y + "px",
            backgroundSize:
              Math.max(12, 16 * view.zoom) + "px " + Math.max(12, 16 * view.zoom) + "px",
          }}
        >
          <div className="world">
            <svg
              className="edges"
              width="1"
              height="1"
              aria-hidden
              style={{
                transformOrigin: "0 0",
                transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})`,
              }}
            >
              {nodes.map((n) => {
                const parent = n.source && byId.get(n.source);
                if (!parent) return null;
                const from = displayBounds(parent),
                  to = displayBounds(n);
                const x = from.x + from.width,
                  y = from.y + from.height / 2,
                  end = to.y + to.height / 2;
                const bend = Math.max(40, Math.abs(to.x - x) * 0.5);
                return (
                  <path
                    key={n.id}
                    d={`M${x} ${y} C${x + bend} ${y},${to.x - bend} ${end},${to.x} ${end}`}
                    stroke={
                      showing && (active.id === n.id || active.id === n.source)
                        ? "#a2bbd1"
                        : "#747881"
                    }
                    vectorEffect="non-scaling-stroke"
                    fill="none"
                    strokeWidth={2}
                  />
                );
              })}
            </svg>
            {nodes.map((n) => {
              const result = images.get(n.results[n.output]);
              const image = outputSource(n, images);
              const area = displayBounds(n);
              const size = sizes[n.id];
              const zoom = view.zoom;
              const snap = (position: number) => Math.round(position * screen.dpr) / screen.dpr;
              const box = {
                x: snap(view.x + area.x * zoom),
                y: snap(view.y + area.y * zoom),
                width: area.width * zoom,
                height: area.height * zoom,
              };
              const running = n.id === job?.node;
              const upstream = n.source ? byId.get(n.source) : undefined;
              const inherited = upstream && outputSource(upstream, images);
              const source = image || inherited;
              return (
                <div
                  className={"node" + (editing && board.active === n.id ? " chosen" : "")}
                  aria-busy={running}
                  key={n.id}
                  data-node={n.id}
                  style={
                    {
                      left: box.x,
                      top: box.y,
                      width: box.width,
                      height: box.height,
                      "--ui-scale": Math.min(1.1, 1.45 * zoom),
                      "--node-radius": Math.min(18, 9 * zoom) + "px",
                    } as CSSProperties
                  }
                >
                  <div
                    className={n.draft.video ? "node-title video-title" : "node-title"}
                    style={{ zoom: Math.min(1.5 * zoom, 1.13) }}
                  >
                    <strong>
                      {n.draft.video ? <Film size={14} /> : <ImageIcon size={14} />}
                      {nodeName(n)}
                    </strong>
                    {!n.draft.video && (
                      <span>
                        {running
                          ? "生成中 " + job.completed + "/" + job.total
                          : errors[n.id]
                            ? "生成失败"
                            : image && size?.src === image
                              ? size.width + " × " + size.height
                              : n.source && !image
                                ? inherited
                                  ? "引用 " + nodeName(byId.get(n.source)!)
                                  : "上游缺少图片"
                                : (n.id === board.active ? activeRatio : n.draft.ratio) ||
                                  "比例未知"}
                      </span>
                    )}
                  </div>
                  <div
                    className={n.draft.video ? "node-body video-body" : "node-body"}
                    data-timeline={(!!board.timeline && n.id === board.active) || undefined}
                  >
                    {n.draft.video ? (
                      <VideoNode
                        clip={n.draft.video}
                        label={nodeName(n)}
                        focused={showing && n.id === active.id}
                        poster={posters.get(n.draft.video.id)}
                        draft={n.draft}
                        shared={n.id === board.active ? board.timeline : undefined}
                        sharedHistory={sharedHistory}
                        sharedCache={timelineCache}
                        timelineExport={timelineExport}
                        onShared={(next) => {
                          setSharedHistory(next);
                          setBoard((prev) =>
                            prev.timeline === board.timeline
                              ? { ...prev, timeline: next.current }
                              : prev,
                          );
                        }}
                        onTimeline={(next) =>
                          setBoard((prev) => updateTimeline(prev, n.id, n.draft.timeline, next))
                        }
                        tools={showing && n.id === active.id ? videoTools : null}
                        dock={dockMounted && n.id === board.active ? videoDock : null}
                        playbackButton={showing && n.id === active.id ? playbackButton : undefined}
                        update={(clip) =>
                          setBoard((prev) =>
                            updateDraft(prev, n.id, {
                              video: clip,
                              ratio:
                                clip.width && clip.height
                                  ? clip.width + ":" + clip.height
                                  : n.draft.ratio,
                            }),
                          )
                        }
                        insert={(draft) => insertMedia(draft, n.id)}
                      />
                    ) : source ? (
                      onScreen(box, screen) && (
                        <CanvasImage
                          key={workspaceImage.test(source) ? source : "direct"}
                          cache={previewCache}
                          box={box}
                          screen={screen}
                          src={source}
                          alt={nodeName(n)}
                          pending={!image}
                          size={size?.src === source ? size : undefined}
                          measure={(width, height) => {
                            if (width && height)
                              setSizes((prev) =>
                                prev[n.id]?.src === source &&
                                prev[n.id].width === width &&
                                prev[n.id].height === height
                                  ? prev
                                  : { ...prev, [n.id]: { src: source, width, height } },
                              );
                          }}
                        />
                      )
                    ) : (
                      <ImagePlus size={26} aria-label="空白图片节点" />
                    )}
                    {!running && image && !result && <small className="node-badge">参考图</small>}
                    {running && (
                      <output className="node-running">
                        <LoaderCircle size={24} className="spin" />
                        {job.completed < job.total
                          ? `正在生成第 ${job.completed + 1} 张`
                          : "正在保存"}
                        <button onClick={cancel} aria-label={"取消" + nodeName(n) + "任务"}>
                          取消
                        </button>
                      </output>
                    )}
                    {!running && inherited && !image && (
                      <span className="node-placeholder">已引用上游，等待创作</span>
                    )}
                    {!running && result && (
                      <button
                        className="node-open"
                        onClick={() => {
                          setLink(undefined);
                          setEditing(true);
                          setBoard((prev) => ({ ...prev, active: n.id }));
                          open(n);
                        }}
                        aria-label={"查看" + nodeName(n)}
                      >
                        <Expand size={15} />
                      </button>
                    )}
                    {!running && n.results.length > 1 && (
                      <div className="versions">
                        {[-1, 1].map((dir) => (
                          <button
                            key={dir}
                            aria-label={dir < 0 ? "上一张结果" : "下一张结果"}
                            onClick={() =>
                              setBoard((prev) =>
                                updateNode(prev, n.id, (item) => ({
                                  ...item,
                                  output:
                                    (item.output + dir + item.results.length) % item.results.length,
                                })),
                              )
                            }
                          >
                            {dir < 0 ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
                          </button>
                        ))}
                        <span>
                          {n.output + 1} / {n.results.length}
                        </span>
                      </div>
                    )}
                  </div>
                  {n.source && <span className="port" />}
                  {!n.draft.video && (
                    <button
                      className="node-add"
                      title="引用这张图片创建下游节点"
                      aria-label={"从" + nodeName(n) + "新建下游节点"}
                      onClick={() => add("child", n)}
                    >
                      <Plus size={17} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {list && (
          <div className="node-list">
            <label>
              <Search size={16} />
              <input
                ref={search}
                placeholder={link === "reference" ? "选择参考图或搜索提示词" : "搜索节点或提示词"}
                aria-label="搜索节点"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && matches[0])
                    activate(matches[0], true);
                }}
              />
            </label>
            {matches.map((n) => {
              const thumbnail = n.draft.video
                ? posters.get(n.draft.video.id)
                : outputSource(n, images);
              return (
                <button
                  key={n.id}
                  aria-current={board.active === n.id}
                  onClick={() => activate(n, true)}
                >
                  {thumbnail ? (
                    <Image
                      src={workspaceImage.test(thumbnail) ? thumbnail + "?preview=128" : thumbnail}
                      unoptimized
                      alt=""
                      width={32}
                      height={32}
                    />
                  ) : n.draft.video ? (
                    <Film size={18} />
                  ) : (
                    <ImageIcon size={18} />
                  )}
                  {nodeName(n)}
                  {job?.node === n.id && (
                    <LoaderCircle className="spin" size={15} aria-label="任务进行中" />
                  )}
                  <span>{n.draft.prompt || "未填写提示词"}</span>
                </button>
              );
            })}
            {!matches.length && (
              <p>
                {link === "reference" && !query
                  ? "其他节点还没有可用图片，请先上传或生成图片。"
                  : "没有匹配的节点"}
              </p>
            )}
          </div>
        )}
        {active && link && (
          <button
            className="link-note"
            onClick={() => {
              setLink(undefined);
              setList(false);
            }}
          >
            {link === "reference"
              ? "为" + nodeName(active) + "选择参考图"
              : "从" + nodeName(byId.get(link)!) + "连线，选择目标节点"}{" "}
            <X size={14} />
          </button>
        )}
        <div className="zoom-bar">
          {original && (
            <button
              className="pixel-zoom"
              aria-pressed={atNative}
              title={atNative ? "适应窗口" : "原始像素，一像素对应一个屏幕像素"}
              aria-label={atNative ? "适应窗口" : "原始像素"}
              onClick={togglePixels}
            >
              {atNative ? "适应" : "1:1"}
            </button>
          )}
          <button aria-label="缩小" onClick={() => zoom(0.8)}>
            <Minus size={15} />
          </button>
          <span>{Math.round(view.zoom * 100)}%</span>
          <button aria-label="放大" onClick={() => zoom(1.25)}>
            <Plus size={15} />
          </button>
        </div>
      </div>
      {showing && (
        <div
          className={"node-actions" + (video ? " with-video" : "")}
          role="toolbar"
          aria-label="节点操作"
          style={{ left: center, top: top - (video ? 80 : 74) }}
        >
          {video ? (
            <div className="video-tools" ref={setVideoTools} />
          ) : (
            <button
              onClick={startLink}
              aria-pressed={!!link}
              aria-label="连线"
              title="从选中节点连线 ⌘L"
            >
              <Link2 size={16} />
              <span>连线</span>
            </button>
          )}
          <button onClick={() => add("copy")} aria-label="复制节点" title="复制节点参数 ⌘D">
            <Copy size={16} />
            <span>复制</span>
          </button>
          <button onClick={remove} aria-label="删除节点" title="删除节点">
            <Trash2 size={16} />
          </button>

          {selectedImage && (
            <a
              href={selectedImage}
              download={"小丑创作-" + (chosenResult?.id ?? active.id)}
              target="_blank"
              rel="noreferrer"
              aria-label="下载节点图片"
              title="下载图片"
            >
              <Download size={16} />
            </a>
          )}
          {chosenResult && (
            <button title="查看大图" aria-label="查看大图" onClick={() => open(active)}>
              <Expand size={16} />
            </button>
          )}
        </div>
      )}
      {active && (
        <div
          className={useClipPanel ? "clip-panel" : "node-editor"}
          ref={editor}
          inert={!showing}
          hidden={useClipPanel && !dockMounted}
          style={
            useClipPanel
              ? undefined
              : {
                  visibility: showing ? "visible" : "hidden",
                  left: center,
                  top: bottom + 12,
                }
          }
        >
          {originalVideo ? (
            <>
              <div className="editing-title">
                <strong>
                  <Film size={15} />
                  {nodeName(active)}
                </strong>
                <span className="video-prompt-model">{originalVideo.name}</span>
                <span>视频任务</span>
                <button aria-label="收起原文" title="收起原文" onClick={() => setEditing(false)}>
                  <X size={16} />
                </button>
              </div>
              <div className="prompt-panel">
                <div className="prompt-body">
                  <textarea
                    key={active.id}
                    aria-label="视频原文"
                    readOnly
                    value={active.draft.prompt === originalVideo.name ? "" : active.draft.prompt}
                  />
                </div>
              </div>
              {unsaved && (
                <p className="node-error" role="alert">
                  无法保存画布
                </p>
              )}
            </>
          ) : video ? (
            <>
              <button
                className="clip-close"
                aria-label="收起剪辑区"
                title="收起剪辑区"
                onClick={() => setEditing(false)}
              >
                <X size={16} />
              </button>
              {unsaved && (
                <p className="node-error" role="alert">
                  无法保存画布
                </p>
              )}
            </>
          ) : (
            <div className="editing-title">
              <strong>
                <ImageIcon size={15} />
                {nodeName(active)}
              </strong>
              <button
                className="canvas-reference"
                disabled={job?.node === active.id}
                onClick={() => {
                  setLink("reference");
                  showList();
                }}
              >
                <Scan size={15} />
                画布参考
              </button>
              {active.source ? (
                <button
                  disabled={job?.node === active.id}
                  onClick={() =>
                    setBoard((prev) => updateDraft(prev, active.id, { reference: "" }))
                  }
                >
                  <Unlink size={14} />
                  断开{nodeName(byId.get(active.source)!)}
                </button>
              ) : (
                <span>{active.draft.reference ? "参考图编辑" : "文字创作"}</span>
              )}
              <span role={unsaved ? "alert" : undefined}>
                {unsaved ? "无法保存画布" : "总字数 " + Array.from(active.draft.prompt).length}
              </span>
              <button
                aria-label="收起生成面板"
                title="收起生成面板"
                onClick={() => setEditing(false)}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {errors[active.id] && (
            <p role="alert" className="node-error">
              {errors[active.id]}
            </p>
          )}
          {video ? !review && <div className="video-dock" ref={setVideoDock} /> : children}
        </div>
      )}
    </section>
  );
}

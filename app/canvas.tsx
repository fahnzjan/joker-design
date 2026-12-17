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
  ImagePlus,
  Link2,
  List,
  LoaderCircle,
  Maximize,
  Minus,
  Plus,
  Search,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import type { Artwork } from "./gallery";
import {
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
  type Board,
  type Job,
  type PictureNode,
  type Point,
} from "./workflow";

type Props = {
  board: Board;
  setBoard: Dispatch<SetStateAction<Board>>;
  images: Map<string, Artwork>;
  job: Job | null;
  errors: Record<number, string>;
  run: () => void;
  cancel: () => void;
  open: (art: Artwork) => void;
  notify: (text: string) => void;
  help: () => void;
  children: ReactNode;
  unsaved: boolean;
};

export function Canvas({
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
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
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
  } | null>(null);
  const workspace = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const nodes = board.nodes.map((node) => (moving?.id === node.id ? { ...node, ...moving } : node));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  function bounds(node: PictureNode) {
    const art = images.get(node.results[node.output]);
    const size = sizes[node.id];
    const ratio =
      size && size.src === outputSource(node, images)
        ? size.width + ":" + size.height
        : (art?.ratio ?? node.draft.ratio);
    return nodeBounds(node, ratio);
  }
  const selected = byId.get(active.id)!;
  const rect = bounds(selected);
  const chosenResult = images.get(active.results[active.output]);
  const selectedImage = outputSource(active, images);
  const center = view.x + (rect.x + rect.width / 2) * view.zoom;
  const top = view.y + rect.y * view.zoom;
  const bottom = top + rect.height * view.zoom;
  const showing = editing && !link;
  const matches = board.nodes.filter(
    (node) =>
      (link !== "reference" || (node.id !== active.id && outputSource(node, images))) &&
      (nodeName(node) + " " + node.draft.prompt + " " + node.draft.model)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );

  function focusStage() {
    stage.current?.focus({ preventScroll: true });
  }
  function showList() {
    setQuery("");
    setList(true);
    search.current?.focus();
  }
  function fit(items: PictureNode[]) {
    const box = stage.current;
    if (box)
      setView(
        frame(
          items.map(bounds),
          box.clientWidth,
          box.clientHeight,
          editing || items.length === 1 ? editor.current?.offsetHeight : 0,
        ),
      );
  }
  function zoom(factor: number, pointer?: Point) {
    const box = stage.current!;
    const anchor = pointer ?? { x: box.clientWidth / 2, y: box.clientHeight / 2 };
    setView((prev) => {
      const scale = Math.max(Math.min(0.1, prev.zoom), Math.min(2, prev.zoom * factor));
      const ratio = scale / prev.zoom;
      return {
        x: anchor.x + (prev.x - anchor.x) * ratio,
        y: anchor.y + (prev.y - anchor.y) * ratio,
        zoom: scale,
      };
    });
  }
  const latest = useRef({ board, bounds });
  useLayoutEffect(() => {
    latest.current = { board, bounds };
  });
  useLayoutEffect(() => {
    const box = stage.current!;
    const surface = workspace.current!;
    let gestureScale = 0;
    let lastWheel: (Point & { time: number }) | undefined;
    function endScroll() {
      lastWheel = undefined;
    }
    function wheel(event: WheelEvent) {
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
    const panel = editor.current!;
    const observer = new ResizeObserver(() => {
      const width = box.clientWidth,
        height = box.clientHeight;
      const { board, bounds } = latest.current;
      const all = frame(board.nodes.map(bounds), width, height, panel.offsetHeight);
      setView(
        all.zoom < 0.5 ? frame([bounds(current(board))], width, height, panel.offsetHeight) : all,
      );
    });
    observer.observe(box);
    focusStage();
    return () => {
      observer.disconnect();
      surface.removeEventListener("wheel", wheel);
      surface.removeEventListener("pointerdown", endScroll, true);
      for (const type of gestures) surface.removeEventListener(type, pinch, true);
    };
  }, []);
  // Only reveal a fully offscreen job at launch. Selection, dragging and
  // panel resizing must leave the user's viewport untouched.
  const runningId = job?.node;
  useLayoutEffect(() => {
    const box = stage.current;
    const { board, bounds } = latest.current;
    if (!box || !runningId || runningId !== board.active) return;
    const item = bounds(current(board));
    const width = box.clientWidth,
      height = box.clientHeight;
    const editorHeight = editor.current?.offsetHeight;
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
      const source = link === "reference" ? node : byId.get(link)!;
      const target = link === "reference" ? active : node;
      if (target.id === source.id) {
        setLink(undefined);
        setList(false);
        return;
      }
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
      if (locate) fit([node]);
    }
    setEditing(true);
    setList(false);
    focusStage();
  }
  function add(mode: "empty" | "copy" | "child", parent = active) {
    if (mode === "child" && !outputSource(parent, images))
      return notify("请先上传参考图或生成一张图片，再引用它");
    const draft =
      mode === "copy"
        ? { ...parent.draft }
        : mode === "child"
          ? { ...parent.draft, reference: "", prompt: "", count: 1 }
          : { ...initial, model: parent.draft.model };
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
    const pair = [parent, current(next)];
    const box = stage.current!;
    const view = frame(
      pair.map(bounds),
      box.clientWidth,
      box.clientHeight,
      editor.current?.offsetHeight,
    );
    if (view.zoom < 0.58) fit([current(next)]);
    else setView(view);
    focusStage();
  }
  function startLink() {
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
        if (!list && !link && !editing) return;
        if (!list && !link && !editingField) setEditing(false);
        setLink(undefined);
        setList(false);
        setPan(false);
        return;
      }
      if (editingField || event.altKey || event.shiftKey) return;
      if (event.metaKey || event.ctrlKey) {
        const action: Record<string, () => void> = {
          f: showList,
          d: () => add("copy"),
          l: startLink,
          "0": () => fit(board.nodes),
          enter: () => {
            if (!job && !link) {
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
      } else if (event.code === "Space" && !target.closest("button,a")) {
        event.preventDefault();
        setPan(true);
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
    if (!pan && element.closest("button")) return;
    const node = pan
      ? undefined
      : board.nodes.find(
          (n) => n.id === Number(element.closest("[data-node]")?.getAttribute("data-node")),
        );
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
      start: { x: event.clientX, y: event.clientY },
      origin: node ?? view,
      id: node?.id,
    };
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    const scale = gesture.id ? view.zoom : 1;
    const x = gesture.origin.x + (event.clientX - gesture.start.x) / scale;
    const y = gesture.origin.y + (event.clientY - gesture.start.y) / scale;
    if (gesture.id) setMoving({ x, y, id: gesture.id });
    else setView({ ...view, x, y });
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    const gesture = drag.current;
    if (
      gesture.blank &&
      event.type === "pointerup" &&
      Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) < 4
    )
      setEditing(false);
    if (gesture.id && event.type === "pointerup") {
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
      <div className="boardbar">
        <button
          onClick={() => (list ? setList(false) : showList())}
          aria-label="节点列表"
          aria-expanded={list}
          title="搜索节点 ⌘F"
        >
          <List size={17} />
          <span>节点</span>
          {nodes.length}
        </button>
        <button onClick={() => add("empty")} aria-label="新建节点" title="新建节点 Tab">
          <Plus size={17} />
          <span>新建节点</span>
        </button>
        <button onClick={help} aria-label="画布帮助" title="画布快捷键">
          <CircleHelp size={17} />
        </button>
      </div>
      <div className="stage-wrap">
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
          <div
            className="world"
            style={{
              transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.zoom + ")",
            }}
          >
            <svg className="edges" width="1" height="1" aria-hidden>
              {nodes.map((n) => {
                const parent = n.source && byId.get(n.source);
                if (!parent) return null;
                const from = bounds(parent),
                  to = bounds(n);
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
              const area = bounds(n);
              const size = sizes[n.id];
              const running = n.id === job?.node;
              const upstream = n.source ? byId.get(n.source) : undefined;
              const inherited = upstream && outputSource(upstream, images);
              return (
                <div
                  className={"node" + (editing && active.id === n.id ? " chosen" : "")}
                  aria-busy={running}
                  key={n.id}
                  data-node={n.id}
                  style={
                    {
                      left: area.x,
                      top: area.y,
                      width: area.width,
                      height: area.height,
                      "--ui-scale": Math.max(0.55, Math.min(1.45, 1 / view.zoom)),
                    } as CSSProperties
                  }
                  title={n.draft.prompt}
                >
                  <div
                    className="node-title"
                    style={{ zoom: Math.max(0.55, Math.min(1.5, 1.13 / view.zoom)) }}
                  >
                    <strong>
                      <ImageIcon size={14} />
                      {nodeName(n)}
                    </strong>
                    <span>
                      {running
                        ? (job.preview ? "预览中" : "生成中") +
                          " " +
                          job.completed +
                          "/" +
                          job.total
                        : errors[n.id]
                          ? "生成失败"
                          : image && size?.src === image
                            ? size.width + " × " + size.height
                            : n.source && !image
                              ? inherited
                                ? "引用 " + nodeName(byId.get(n.source)!)
                                : "上游缺少图片"
                              : n.draft.ratio}
                    </span>
                  </div>
                  <div className="node-body">
                    {image || inherited ? (
                      <Image
                        fill
                        unoptimized
                        draggable={false}
                        src={image || inherited!}
                        alt={nodeName(n)}
                        onLoad={(e) => {
                          const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                          if (image && width && height)
                            setSizes((prev) => ({
                              ...prev,
                              [n.id]: { src: image, width, height },
                            }));
                        }}
                        className={!image ? "pending-image" : ""}
                      />
                    ) : (
                      <div className="empty-node">
                        <ImagePlus size={26} />
                        <span>{n.draft.prompt || "输入提示词或添加参考图"}</span>
                      </div>
                    )}
                    {!running && image && (!result || result.preview) && (
                      <small className="node-badge">{result ? "构图预览" : "参考图"}</small>
                    )}
                    {running && (
                      <output className="node-running">
                        <LoaderCircle size={24} className="spin" />
                        {job.completed < job.total
                          ? `正在${job.preview ? "预览" : "生成"}第 ${job.completed + 1} 张`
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
                          open(result);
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
                  <button
                    className="node-add"
                    title="引用这张图片创建下游节点"
                    aria-label={"从" + nodeName(n) + "新建下游节点"}
                    onClick={() => add("child", n)}
                  >
                    <Plus size={17} />
                  </button>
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
            {matches.map((n) => (
              <button
                key={n.id}
                aria-current={active.id === n.id}
                onClick={() => activate(n, true)}
              >
                {outputSource(n, images) ? (
                  <Image src={outputSource(n, images)} unoptimized alt="" width={32} height={32} />
                ) : (
                  <ImageIcon size={18} />
                )}
                {nodeName(n)}
                {job?.node === n.id && (
                  <LoaderCircle className="spin" size={15} aria-label="任务进行中" />
                )}
                <span>{n.draft.prompt || "未填写提示词"}</span>
              </button>
            ))}
            {!matches.length && (
              <p>
                {link === "reference" && !query
                  ? "其他节点还没有可用图片，请先上传或生成图片。"
                  : "没有匹配的节点"}
              </p>
            )}
          </div>
        )}
        {link && (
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
          <button aria-label="缩小" onClick={() => zoom(0.8)}>
            <Minus size={15} />
          </button>
          <span>{Math.round(view.zoom * 100)}%</span>
          <button aria-label="放大" onClick={() => zoom(1.25)}>
            <Plus size={15} />
          </button>
          <button
            aria-label="适配画布"
            title="适配画布 ⌘0"
            onClick={() => {
              fit(nodes);
              focusStage();
            }}
          >
            <Maximize size={15} />
          </button>
        </div>
      </div>
      {showing && (
        <div
          className="node-actions"
          role="toolbar"
          aria-label="节点操作"
          style={{ left: center, top: top - 74 }}
        >
          <button
            onClick={startLink}
            aria-pressed={!!link}
            aria-label="连线"
            title="从选中节点连线 ⌘L"
          >
            <Link2 size={16} />
            <span>连线</span>
          </button>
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
              download={"mira-" + (chosenResult?.id ?? active.id)}
              target="_blank"
              rel="noreferrer"
              aria-label="下载节点图片"
              title="下载图片"
            >
              <Download size={16} />
            </a>
          )}
          {chosenResult && (
            <button title="查看大图" aria-label="查看大图" onClick={() => open(chosenResult)}>
              <Expand size={16} />
            </button>
          )}
        </div>
      )}
      {!showing && !link && (
        <button className="back-node" onClick={() => activate(active, true)}>
          <Scan size={16} />
          编辑{nodeName(active)}
        </button>
      )}
      <div
        className="node-editor"
        ref={editor}
        inert={!showing}
        style={{
          visibility: showing ? "visible" : "hidden",
          left: center,
          top: bottom + 12,
        }}
      >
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
              onClick={() => setBoard((prev) => updateDraft(prev, active.id, { reference: "" }))}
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
          <button aria-label="收起生成面板" title="收起生成面板" onClick={() => setEditing(false)}>
            <X size={16} />
          </button>
        </div>
        {errors[active.id] && (
          <p role="alert" className="node-error">
            {errors[active.id]}
          </p>
        )}
        {children}
      </div>
    </section>
  );
}

"use client";

import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  createContext,
  useContext,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  CloudCheck,
  CloudOff,
  CloudUpload,
  Compass,
  Copy,
  Download,
  Heart,
  House,
  ImagePlus,
  Images,
  LogOut,
  Settings,
  Sparkles,
  Trash2,
  UserRound,
  Workflow,
  X,
} from "lucide-react";
import { defaultBoardTitle, type SavedBoard } from "./workspace";
import { BrandMark } from "./brand-mark";
import jokerWordmark from "./joker-wordmark.png";
import type { Collection } from "./collection";
import type { Composer } from "./composer";
import type { PresetStyles } from "./preset-styles";
import type { Canvas } from "./canvas";
import { Login, useSession } from "./account";
import { createImageQueue, imageLimit, type RunningJob } from "./image-jobs";
import { useVideoJobs } from "./video/use-video-jobs";
import { useBoards } from "./use-board";
import {
  current,
  generationDraft,
  initial,
  insertNode,
  nodeName,
  updateNode,
  resolvedDraft,
  draftOrigin,
  outputSource,
  updateDraft,
  type Draft,
  type PromptPreset,
  type ImageOrigin,
} from "./workflow";
import { artworks, cover, type Artwork } from "./gallery";

import { framesFor, listModels, modelsForMode, selectDraft, type Model } from "./models";

const ConnectionSettings = dynamic(() =>
  import("./connection-settings").then((m) => m.ConnectionSettings),
);

const navigation = [
  { label: "首页", icon: House, href: "/" },
  { label: "灵感", icon: Compass, href: "/inspiration" },
  { label: "作品", icon: Images, href: "/works" },
  { label: "收藏", icon: Heart, href: "/favorites" },
];
const emptyErrors: Record<number, string> = {};
const canvasSync = {
  ready: { Icon: CloudCheck, label: "画布已保存" },
  saving: { Icon: CloudUpload, label: "正在保存画布" },
  error: { Icon: CloudOff, label: "画布同步失败" },
};
type Panel = "" | "登录" | "注册" | "设置" | "使用帮助" | "作品详情" | "未生成图片";

function selectCanvasTitle(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

function CanvasTitle({ title, save }: { title: string; save: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <button
        type="button"
        className="canvas-title"
        title={`${title} · 点击重命名`}
        aria-label={`重命名画布 ${title}`}
        onClick={() => setEditing(true)}
      >
        {title}
      </button>
    );
  }
  return (
    <input
      className="canvas-title"
      aria-label="画布名称"
      ref={selectCanvasTitle}
      defaultValue={title}
      placeholder={defaultBoardTitle}
      onBlur={(event) => {
        setEditing(false);
        save(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        if (event.key === "Escape") event.currentTarget.value = title;
        event.currentTarget.blur();
      }}
    />
  );
}

function Modal({
  title,
  close,
  onKeyDown,
  children,
}: {
  title: string;
  close: () => void;
  onKeyDown?: ComponentProps<"dialog">["onKeyDown"];
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label={title} onCancel={close} closedby="any" onKeyDown={onKeyDown}>
      <div className="modal-inner">
        <button className="close" aria-label="关闭" onClick={close}>
          <X size={20} />
        </button>
        {children}
      </div>
    </dialog>
  );
}

function CopyPrompt({ prompt }: { prompt: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setFeedback("已复制");
    } catch {
      setFeedback("请手动复制");
    }
  }

  return (
    <button onClick={copy} aria-label="复制提示词">
      {feedback === "已复制" ? <Check size={15} /> : <Copy size={15} />}
      <span aria-live="polite">{feedback || "复制"}</span>
    </button>
  );
}

type StudioViews = {
  ready: boolean;
  login: () => void;
  composer: ComponentProps<typeof Composer>;
  presets: ComponentProps<typeof PresetStyles>;
  home: {
    boardMode: boolean;
    setBoardMode: (value: boolean) => void;
    sortedBoards: SavedBoard[];
    openBoard: (id: string) => void;
    createNewBoard: (patch?: Partial<Draft>, notice?: string) => void;
    openVideo: (draft: Draft) => void;
    deleteBoard: (id: string) => void;
    runningBoards: Set<string>;
  };
  activeBoardId: string;
  canvas: Omit<ComponentProps<typeof Canvas>, "children">;
  collection: Pick<
    ComponentProps<typeof Collection>,
    "favorites" | "open" | "toggleFavorite" | "remix" | "discover"
  >;
  history: Artwork[];
};

const StudioContext = createContext<StudioViews | null>(null);

export function useStudio() {
  const views = useContext(StudioContext);
  if (!views) throw new Error("Missing studio layout");
  return views;
}

// Keep a guest's draft through login, but never carry it out of a signed-in account.
function useHomeDraft(userId?: string) {
  const [owner, setOwner] = useState(userId);
  const [quick, setQuick] = useState(initial);
  const [selection, setSelection] = useState<PromptPreset>();
  const [boardMode, setBoardMode] = useState(false);
  if (userId !== owner) {
    setOwner(userId);
    if (owner) {
      setQuick(initial);
      setSelection(undefined);
      setBoardMode(false);
    }
  }
  return { quick, setQuick, boardMode, setBoardMode, selection, setSelection };
}

export function StudioShell({ children }: { children: ReactNode }) {
  const account = useSession();
  const userId = account.session?.user?.id;
  const home = useHomeDraft(userId);
  return (
    <Studio key={userId ?? "guest"} {...account} {...home}>
      {children}
    </Studio>
  );
}

function Studio({
  children,
  session,
  problem,
  logout,
  quick,
  setQuick,
  boardMode,
  setBoardMode,
  selection,
  setSelection,
}: ReturnType<typeof useSession> & ReturnType<typeof useHomeDraft> & { children: ReactNode }) {
  const user = session?.user;
  const scope = user ? "-" + user.id : "";
  const pathname = usePathname();
  const navIndex = navigation.findIndex(({ href }) => href === pathname);
  const router = useRouter();
  const canvas = pathname === "/canvas";
  const {
    boards,
    activeBoard,
    board,
    renameBoard,
    setBoard,
    createBoard,
    selectBoard,
    deleteBoard,
    addResult,
    updateVideo,
    history,
    favorites,
    saveFavorites,
    flush,
    removeResultFromAll,
    status,
  } = useBoards(scope);
  const videoJobs = useVideoJobs(boards, updateVideo);
  const activeBoardId = activeBoard?.id ?? "";
  const canvasTitle = activeBoard?.title || defaultBoardTitle;
  const sync = activeBoard && status !== "loading" ? canvasSync[status] : null;
  const target = canvas ? board.active : 0;
  const [panel, setPanel] = useState<Panel>("");
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [previousPath, setPreviousPath] = useState(pathname);
  const [editOnEnter, setEditOnEnter] = useState(false);
  const enteredCanvas = useRef(false);
  if (previousPath !== pathname) {
    setPreviousPath(pathname);
    if (!canvas) setEditOnEnter(false);
    setPanel("");
    setAccountMenuOpen(false);
  }
  const accountMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAccountMenuOpen(false);
    };
    const onPointerDown = (event: Event) => {
      if (event.target instanceof Node && !accountMenuRef.current?.contains(event.target)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [accountMenuOpen]);
  const [selected, setSelected] = useState<Artwork[]>([]);
  const [slide, setSlide] = useState(0);
  const [imageRatio, setImageRatio] = useState(1);
  const [models, setModels] = useState<Model[]>([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [modelError, setModelError] = useState("");
  const needModels = !!session && (pathname === "/" || (canvas && !!user) || panel === "设置");
  useEffect(() => {
    if (!needModels || !loadingModels) return;
    const controller = new AbortController();
    async function start() {
      try {
        const items = await listModels(
          AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
        );
        if (!controller.signal.aborted) setModels(items);
      } catch (error) {
        if (!controller.signal.aborted)
          setModelError(error instanceof Error ? error.message : "图片服务暂不可用。");
      } finally {
        if (!controller.signal.aborted) setLoadingModels(false);
      }
    }
    void start();
    return () => controller.abort();
  }, [needModels, loadingModels]);
  const [failure, setFailure] = useState("");
  const [nodeErrors, setNodeErrors] = useState<Record<string, Record<number, string>>>({});
  const [imageQueue] = useState(createImageQueue);
  const [jobs, setJobs] = useState<RunningJob[]>([]);
  const boardJobs = new Map(
    jobs.filter((job) => job.boardId === activeBoardId).map((job) => [job.node, job]),
  );
  const runningBoards = new Set(jobs.map((job) => job.boardId));
  for (const item of boards) {
    if (
      item.board.nodes.some(
        (node) => node.draft.video && videoJobs.submitting.has(node.draft.video.id),
      )
    )
      runningBoards.add(item.id);
  }
  const images = useMemo(
    () => new Map([...artworks, cover, ...history].map((art) => [art.id, art])),
    [history],
  );
  const stored = canvas ? resolvedDraft(board, images) : quick;
  const editMode = Boolean(stored.reference || (canvas && current(board)?.source));
  const available = modelsForMode(models, editMode);
  const draft = stored.video ? stored : selectDraft(available, stored);
  const busy = canvas && boardJobs.has(target);
  const [message, setMessage] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusOnEnter = useRef(false);
  useEffect(() => {
    if (canvas && focusOnEnter.current) input.current?.focus();
    focusOnEnter.current = false;
  }, [canvas]);

  function notify(text: string) {
    setMessage(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setMessage(""), 3200);
  }
  const correctCount = useEffectEvent(() => {
    if (draft.count === stored.count) return;
    change({ count: draft.count });
    notify(`当前模型不支持 ${stored.count} 张，已调整为 ${draft.count} 张`);
  });
  useEffect(() => {
    if (draft.count === stored.count) return;
    // The draft is already valid for display and submission. Cancel stale writes on navigation.
    const timer = setTimeout(() => correctCount(), 0);
    return () => clearTimeout(timer);
  }, [draft.count, stored.count, draft.variant, activeBoardId, target, canvas]);
  useEffect(() => {
    if (!scope) return;
    return () => {
      imageQueue.dispose();
      clearTimeout(toastTimer.current);
    };
  }, [scope, imageQueue]);

  function change(patch: Partial<Draft>) {
    if (canvas) setBoard((prev) => updateDraft(prev, target, patch));
    else setQuick((prev) => ({ ...prev, ...patch }));
  }
  function enterCanvas(mode: "overview" | "edit") {
    setEditOnEnter(mode === "edit");
    setPanel("");
    if (!canvas) enteredCanvas.current = true;
    router.push("/canvas");
  }
  function leaveCanvas() {
    if (status === "saving") void flush();
    // History length also counts other sites and forward entries.
    const nav = (window as Window & { navigation?: { canGoBack: boolean } }).navigation;
    if (nav?.canGoBack ?? enteredCanvas.current) router.back();
    else router.replace("/");
  }
  function open(items: Artwork[], index: number) {
    setFailure("");
    setSelected(items);
    setSlide(index);
    setPanel("作品详情");
  }
  function moveSlide(direction: number) {
    setSlide((index) => (index + direction + selected.length) % selected.length);
  }
  function handleSlideKey(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    // The prompt and its copy button remount when the artwork changes.
    if (event.target instanceof HTMLElement && event.target.closest(".detail-content")) {
      event.currentTarget.focus();
    }
    moveSlide(event.key === "ArrowLeft" ? -1 : 1);
  }
  function openBoard(id: string) {
    if (!user) return setPanel("登录");
    if (status === "loading") return notify("画布加载中，请稍后再试");
    selectBoard(id);
    enterCanvas("overview");
  }
  function addToBoard(art?: Artwork) {
    if (!user) return setPanel("登录");
    if (status === "loading") return notify("画布加载中，请稍后再试");
    if (!activeBoard) {
      const nextDraft = art
        ? {
            ...initial,
            prompt: art.prompt,
            ratio: art.model ? art.ratio : initial.ratio,
            model: art.model || draft.model,
            variant: art.model ? art.variant : draft.variant,
            option: art.option,
          }
        : quick.prompt || quick.reference
          ? draft
          : { ...initial, model: draft.model, variant: draft.variant };
      createBoard(nextDraft, art?.id);
      if (!art && (quick.prompt || quick.reference))
        setQuick((prev) => ({ ...prev, prompt: "", reference: "" }));
      enterCanvas("edit");
      return;
    }
    const existing = board.nodes.find((node) =>
      art
        ? node.results.includes(art.id)
        : node.draft === quick && (quick.prompt || quick.reference),
    );
    if (existing) {
      setBoard({
        ...board,
        active: existing.id,
        nodes: board.nodes.map((n) =>
          art && n === existing ? { ...n, output: n.results.indexOf(art.id) } : n,
        ),
      });
    } else if (art || quick.prompt || quick.reference) {
      const nextDraft = art
        ? {
            ...initial,
            prompt: art.prompt,
            ratio: art.model ? art.ratio : initial.ratio,
            model: art.model || draft.model,
            variant: art.model ? art.variant : draft.variant,
            option: art.option,
          }
        : draft;
      const first = board.nodes[0];
      if (
        board.nodes.length === 1 &&
        !first.results.length &&
        !first.draft.video &&
        !first.draft.reference &&
        !first.draft.prompt &&
        !runningBoards.has(activeBoardId)
      ) {
        setBoard(
          updateNode(board, first.id, (node) => ({
            ...node,
            draft: nextDraft,
            results: art ? [art.id] : [],
          })),
        );
      } else setBoard((prev) => insertNode(prev, nextDraft, undefined, art?.id));
      if (!art) setQuick((prev) => ({ ...prev, prompt: "", reference: "" }));
    }
    enterCanvas("edit");
  }
  function createNewBoard(patch?: Partial<Draft>, notice?: string) {
    if (!user) return setPanel("登录");
    if (status === "loading") return notify("画布加载中，请稍后再试");
    createBoard({ ...initial, model: draft.model, variant: draft.variant, ...patch });
    enterCanvas("edit");
    if (notice) notify(notice);
  }
  function remix(art: Artwork, useReference = false) {
    if (
      canvas &&
      useReference &&
      current(board)?.source &&
      !window.confirm("要替换下次生成使用的参考图吗？已有图片的来源会保留。")
    )
      return;
    if (!canvas) {
      if (!user) return setPanel("登录");
      if (status === "loading") return notify("画布加载中，请稍后再试");
      createBoard({
        ...initial,
        prompt: useReference ? "" : art.prompt,
        reference: useReference ? art.src : "",
        ratio: art.model ? art.ratio : initial.ratio,
        model: art.model || draft.model,
        variant: art.model ? art.variant : draft.variant,
        option: art.option,
      });
      focusOnEnter.current = true;
      enterCanvas("edit");
      return;
    }
    setPanel("");
    if (useReference) change({ reference: art.src });
    else
      change({
        prompt: art.prompt,
        ratio: art.model ? art.ratio : draft.ratio,
        model: art.model || draft.model,
        variant: art.model ? art.variant : draft.variant,
        option: art.option,
      });
    requestAnimationFrame(() => input.current?.focus());
  }
  function toggleFavorite(art: Artwork) {
    if (!user) return setPanel("登录");
    if (status === "loading") return notify("收藏加载中，请稍后再试");
    saveFavorites(
      favorites.includes(art.id) ? favorites.filter((id) => id !== art.id) : [art.id, ...favorites],
    );
  }

  async function runTask(
    taskDraft: Draft,
    destination?: {
      boardId: string;
      nodeId: number;
      label: string;
      preview?: string;
      origin?: ImageOrigin | null;
    },
  ) {
    if (!user) return setPanel("登录");
    if (loadingModels) return notify("正在获取模型，请稍候");
    if (imageQueue.size >= imageLimit) return notify("已有 8 组图片任务，请等待完成或取消一组");
    if (!Number.isInteger(taskDraft.count) || taskDraft.count < 1 || taskDraft.count > imageLimit)
      return notify("请选择 1 至 8 张图片");
    if (Array.from(taskDraft.prompt).length > 4000) {
      return notify("应用预设后超过 4000 字，请先精简描述");
    }
    if (!taskDraft.reference && /^(保留参考图的主体与构图|高清放大参考图)/.test(taskDraft.prompt)) {
      notify("请先上传需要编辑的参考图");
      return;
    }
    if (!taskDraft.prompt.trim()) {
      notify("请先描述想要创作的画面");
      input.current?.focus();
      return;
    }
    const selected = available.find(
      (m) => m.variant === taskDraft.variant && m.id === taskDraft.model,
    );
    const option = selected?.options.find(
      (o) => o.code === taskDraft.option && o.edit === !!taskDraft.reference,
    );
    if (!selected || !option) {
      setPanel("设置");
      return;
    }
    if (!selected.counts.includes(taskDraft.count))
      return notify("请重新选择当前模型支持的生成张数。");
    const frame = framesFor(selected, option).find((f) => f.ratio === taskDraft.ratio);
    if (!frame || frame.option.code !== option.code) {
      return notify("当前质量没有匹配的画幅，请重新选择画幅或模型。");
    }
    // Only create a board once the home prompt has passed the same checks as a node.
    if (!destination) {
      if (status === "loading") return notify("画布加载中，请稍后再试");
      const entry = createBoard(taskDraft);
      const node = entry.board.nodes[0];
      destination = { boardId: entry.id, nodeId: node.id, label: nodeName(node) };
      enterCanvas("edit");
    }
    const {
      boardId: targetBoardId,
      nodeId: targetNodeId,
      label,
      preview,
      origin = null,
    } = destination;
    const batch = imageQueue.start(
      targetBoardId,
      targetNodeId,
      taskDraft.count,
      async (signal, progress) => {
        const { generate } = await import("./studio");
        signal.throwIfAborted();
        return generate(
          { ...taskDraft, variant: selected.variant, option: option.code },
          signal,
          progress,
        );
      },
      (result) => addResult(targetBoardId, targetNodeId, result, origin),
      (job) =>
        setJobs((previous) => {
          const others = previous.filter(
            (item) => item.boardId !== targetBoardId || item.node !== targetNodeId,
          );
          return job
            ? [
                ...others,
                {
                  ...job,
                  preview: taskDraft.reference || preview || "",
                  source: origin?.node ?? null,
                },
              ]
            : others;
        }),
    );
    if (!batch) return notify("该节点已有生成任务");
    setMessage("");
    setFailure("");
    const showError = (message: string) =>
      setNodeErrors((prev) => ({
        ...prev,
        [targetBoardId]: { ...prev[targetBoardId], [targetNodeId]: message },
      }));
    showError("");
    const outcome = await batch;
    if (outcome.disposed) return;
    if (outcome.cancelled) {
      notify(label + " 已停止等待，已提交的请求仍可能计费");
    } else if (outcome.failure) {
      const error = outcome.failure;
      const reason =
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "无法连接图片服务，请稍后重试。";
      showError(
        (outcome.completed ? `已保留 ${outcome.completed} 张，其余图片未完成。` : "生成失败。") +
          reason,
      );
      notify(label + " 任务未完成，可选中节点查看原因");
    }
  }

  function runInCanvas() {
    const node = current(board);
    if (!node || node.draft.video) return;
    if (!user) return setPanel("登录");
    if (!activeBoardId) return;
    if (node.source && !draft.reference) {
      notify("上游节点缺少可用图片，请补充图片或移除参考");
      return;
    }
    void runTask(draft, {
      boardId: activeBoardId,
      nodeId: target,
      label: nodeName(node),
      preview: outputSource(node, images),
      origin: draftOrigin(board, node),
    });
  }

  const art = selected[slide];
  const liked = art && favorites.includes(art.id);
  const sortedBoards = [...boards].sort((a, b) => b.updatedAt - a.updatedAt);
  const creating = !canvas && boardMode;
  const views: StudioViews = {
    ready: !!session && status !== "loading",
    login: () => setPanel("登录"),
    home: {
      boardMode,
      setBoardMode,
      sortedBoards,
      openBoard,
      createNewBoard,
      openVideo: (video) => {
        if (!user) return setPanel("登录");
        const existing = boards.find((b) =>
          b.board.nodes.some((n) => n.draft.video?.id === video.video?.id),
        );
        if (existing) {
          selectBoard(existing.id);
          setBoard((prev) => ({
            ...prev,
            active:
              prev.nodes.find((n) => n.draft.video?.id === video.video?.id)?.id ?? prev.active,
          }));
        } else createBoard(video);
        enterCanvas("edit");
      },
      deleteBoard,
      runningBoards,
    },
    activeBoardId,
    history,
    composer: {
      draft,
      change,
      input,
      notify,
      models: available,
      editMode,
      loggedIn: Boolean(user),
      loadingModels,
      configure: () => setPanel("设置"),
      mode: canvas ? "node" : creating ? "create" : "generate",
      run: canvas
        ? runInCanvas
        : creating
          ? () => createNewBoard(draft)
          : () => void runTask(generationDraft(draft, selection)),
      busy,
      blocked: !creating && jobs.length >= imageLimit && !busy,
      cancel: () => imageQueue.cancel(activeBoardId, target),
    },
    presets: {
      hidden: creating,
      selection,
      onSelect: setSelection,
    },
    canvas: {
      editOnEnter,
      activeRatio: draft.ratio,
      board,
      setBoard,
      images,
      jobs: boardJobs,
      videoJobs,
      errors: nodeErrors[activeBoardId] ?? emptyErrors,
      cancel: (node) => imageQueue.cancel(activeBoardId, node),
      run: runInCanvas,
      open: (node) => {
        const items = node.results.map((id) => images.get(id)).filter((item) => !!item);
        const index = items.findIndex((item) => item.id === node.results[node.output]);
        if (index >= 0) open(items, index);
      },
      notify,
      help: () => setPanel("使用帮助"),
      unsaved: status === "error",
    },
    collection: {
      favorites,
      open,
      toggleFavorite,
      remix,
      discover: () => router.push("/inspiration"),
    },
  };
  return (
    <>
      <main className={canvas ? "board-main" : pathname !== "/" ? "inner-main" : undefined}>
        <header className="topbar">
          <div className="topbar-inner">
            <div className="topbar-left">
              {canvas && (
                <button
                  type="button"
                  className="canvas-back"
                  aria-label="返回上一页"
                  title="返回上一页"
                  onClick={leaveCanvas}
                >
                  <ArrowLeft size={19} aria-hidden="true" />
                </button>
              )}
              <Link
                className="brand"
                aria-label={canvas ? "小丑创作首页" : "小丑设计首页"}
                prefetch={false}
                href="/"
              >
                {canvas ? (
                  <BrandMark size={26} />
                ) : (
                  <Image
                    className="topbar-wordmark"
                    src={jokerWordmark}
                    width={144}
                    height={48}
                    alt="小丑设计"
                    loading="eager"
                    draggable={false}
                  />
                )}
              </Link>
              {canvas ? (
                <>
                  {user && status !== "loading" ? (
                    <CanvasTitle key={activeBoardId} title={canvasTitle} save={renameBoard} />
                  ) : (
                    <strong className="canvas-title">{canvasTitle}</strong>
                  )}
                  {sync && (
                    <span className="canvas-sync" data-status={status} title={sync.label}>
                      <sync.Icon size={16} aria-label={sync.label} />
                    </span>
                  )}
                </>
              ) : (
                <nav className="topnav" aria-label="主导航">
                  {navigation.map(({ label, href }) => (
                    <Link
                      key={label}
                      prefetch={false}
                      href={href}
                      aria-current={pathname === href ? "page" : undefined}
                    >
                      <span>{label}</span>
                    </Link>
                  ))}
                  {navIndex >= 0 && (
                    <span
                      aria-hidden="true"
                      className="topnav-indicator"
                      style={{
                        transform: `translateX(calc(${navIndex} * (100% + var(--nav-gap))))`,
                      }}
                    />
                  )}
                </nav>
              )}
            </div>
            <div className="topbar-right">
              {canvas && (
                <nav className="topnav topnav-canvas" aria-label="主导航">
                  {navigation.map(({ label, href }) => (
                    <Link
                      key={label}
                      prefetch={false}
                      href={href}
                      aria-current={pathname === href ? "page" : undefined}
                    >
                      <span>{label}</span>
                    </Link>
                  ))}
                </nav>
              )}
              <div className="account-menu" ref={accountMenuRef}>
                <button
                  className={user ? "avatar" : "avatar avatar-guest"}
                  aria-label={user ? "账号菜单" : "登录 / 注册"}
                  aria-expanded={user ? accountMenuOpen : undefined}
                  aria-haspopup={user ? "menu" : undefined}
                  title={user ? user.name : "登录 / 注册"}
                  data-tooltip={user ? undefined : "登录 / 注册"}
                  onClick={() => {
                    if (!user) setPanel("登录");
                    else setAccountMenuOpen((open) => !open);
                  }}
                >
                  {user ? (
                    <Image width={36} height={36} alt="" src="/art/sakura.webp" unoptimized />
                  ) : (
                    <UserRound size={17} />
                  )}
                </button>
                {user && accountMenuOpen && (
                  <div className="menu right account-dropdown" role="menu">
                    <div className="account-dropdown-head">
                      <strong>{user.name}</strong>
                      <small>在线生图</small>
                    </div>
                    {problem && <p className="account-dropdown-error">{problem}</p>}
                    <button
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setPanel("设置");
                      }}
                    >
                      <span className="account-dropdown-label">
                        <Settings size={15} />
                        模型设置
                      </span>
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        router.push("/works");
                      }}
                    >
                      <span className="account-dropdown-label">
                        <Images size={15} />
                        我的作品
                      </span>
                      <small>{history.length}</small>
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        router.push("/favorites");
                      }}
                    >
                      <span className="account-dropdown-label">
                        <Heart size={15} />
                        我的收藏
                      </span>
                      <small>{favorites.length}</small>
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setPanel("使用帮助");
                      }}
                    >
                      <span className="account-dropdown-label">
                        <CircleHelp size={15} />
                        使用帮助
                      </span>
                    </button>
                    <div className="account-dropdown-sep" />
                    <button
                      role="menuitem"
                      className="account-dropdown-logout"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        void flush().finally(logout);
                      }}
                    >
                      <span className="account-dropdown-label">
                        <LogOut size={15} />
                        退出登录
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>
        <StudioContext.Provider value={views}>{children}</StudioContext.Provider>
      </main>
      <nav className="mobile-nav" aria-label="移动端主导航">
        {navigation.map(({ label, icon: Icon, href }) => (
          <Link
            key={label}
            prefetch={false}
            href={href}
            aria-current={pathname === href ? "page" : undefined}
          >
            <Icon size={20} aria-hidden="true" />
            {label}
          </Link>
        ))}
      </nav>

      {panel && (
        <Modal
          key={panel}
          title={panel}
          close={() => setPanel("")}
          onKeyDown={panel === "作品详情" && selected.length > 1 ? handleSlideKey : undefined}
        >
          {panel === "作品详情" && art ? (
            <div
              className={imageRatio > 2 ? "detail detail-wide" : "detail"}
              style={{ "--image-ratio": imageRatio } as CSSProperties}
            >
              <div className="display">
                <Image
                  key={art.id}
                  fill
                  unoptimized
                  src={art.src}
                  alt={art.title}
                  onLoad={({ currentTarget: image }) => {
                    setImageRatio(image.naturalWidth / image.naturalHeight);
                  }}
                />
                <div className="actions">
                  <button
                    onClick={() => toggleFavorite(art)}
                    aria-pressed={liked}
                    aria-label={liked ? "取消收藏" : "收藏作品"}
                    title={liked ? "取消收藏" : "收藏作品"}
                  >
                    <Heart fill={liked ? "currentColor" : "none"} size={18} />
                  </button>
                  <a
                    href={art.src}
                    download={"小丑创作-" + art.id}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="下载图片"
                    title="下载图片"
                  >
                    <Download size={18} />
                  </a>
                  {history.some((item) => item.id === art.id) && (
                    <button
                      aria-label="删除作品"
                      title="删除作品"
                      onClick={() => {
                        const inBoard = boards.some((item) =>
                          item.board.nodes.some((n) => n.results.includes(art.id)),
                        );
                        if (
                          !window.confirm(
                            inBoard
                              ? "删除这张作品？画布会同步移除这张结果，引用它的节点可能需要重新选择参考图。"
                              : "确定删除这张作品吗？",
                          )
                        )
                          return;
                        removeResultFromAll(art.id);
                        setPanel("");
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  )}
                </div>
                {selected.length > 1 && (
                  <div className="slides">
                    <button aria-label="上一张" onClick={() => moveSlide(-1)}>
                      <ChevronLeft size={20} />
                    </button>
                    <span aria-live="polite">
                      {slide + 1} / {selected.length}
                    </span>
                    <button aria-label="下一张" onClick={() => moveSlide(1)}>
                      <ChevronRight size={20} />
                    </button>
                  </div>
                )}
              </div>
              <section className="info">
                <div className="detail-content" key={art.id}>
                  <h2>{art.title}</h2>
                  <div className="detail-tags">
                    {art.tags.map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                    {art.model && <span>{art.model}</span>}
                    {art.ratio && <span>{art.ratio}</span>}
                  </div>
                  {failure && <p className="generation-error">部分图片生成失败。{failure}</p>}
                  {art.src.startsWith("https://") && (
                    <p className="notice">当前作品仅保存了临时链接，请及时打开图片并下载。</p>
                  )}
                  <div className="detail-prompt">
                    <h3>
                      提示词
                      <CopyPrompt prompt={art.prompt} />
                    </h3>
                    <p className="description">{art.prompt}</p>
                  </div>
                </div>
                <div className="detail-secondary">
                  <button className="secondary" onClick={() => remix(art, true)}>
                    <ImagePlus size={17} />
                    用作参考
                  </button>
                  <button className="secondary" onClick={() => addToBoard(art)}>
                    <Workflow size={17} />
                    放入画布
                  </button>
                </div>
                <button className="primary" onClick={() => remix(art)}>
                  <Sparkles size={17} />
                  使用提示词
                </button>
              </section>
            </div>
          ) : (
            <div className="dialog-content">
              <h2>{panel}</h2>
              {panel === "未生成图片" && (
                <>
                  <p className="generation-error">{failure}</p>
                  <p>请检查当前模型和接入服务是否支持生图。画面描述和参考图已保留。</p>
                  <button className="primary" onClick={() => setPanel("设置")}>
                    <Settings size={17} />
                    模型设置
                  </button>
                  <button className="secondary" onClick={() => setPanel("")}>
                    返回创作 <ArrowUpRight size={17} />
                  </button>
                </>
              )}
              {(panel === "注册" || panel === "登录") && (
                <>
                  {problem && <p role="alert">{problem}</p>}
                  <p>
                    {panel === "注册"
                      ? "创建账号后即可使用在线模型。"
                      : "登录后即可在首页和画布中使用在线模型。"}
                  </p>
                  <Login mode={panel === "注册" ? "register" : "login"} />
                  <button
                    className="account-switch"
                    onClick={() => setPanel(panel === "注册" ? "登录" : "注册")}
                  >
                    {panel === "注册" ? "已有账号？去登录" : "还没有账号？立即注册"}
                  </button>
                </>
              )}
              {panel === "设置" &&
                (loadingModels ? (
                  <p>正在获取模型…</p>
                ) : (
                  <ConnectionSettings
                    current={models}
                    currentModel={draft.variant || ""}
                    edit={editMode}
                    problem={modelError}
                    apply={(next, selected) => {
                      setModels(next);
                      setModelError("");
                      if (selected) {
                        const patch = { model: selected.id, variant: selected.variant };
                        setQuick((prev) => ({ ...prev, ...patch }));
                        if (canvas) change(patch);
                      }
                      setPanel("");
                      notify(selected ? "已选择图片模型" : "当前模式暂无可用组合");
                    }}
                  />
                ))}
              {panel === "使用帮助" && (
                <>
                  <h3>画布操作</h3>
                  <p>
                    选中节点后，在节点下方编辑。点击空白处收起面板。用「画布参考」选已有图片，或点节点上方的「新建下游」引用当前结果或上传的参考图。实线表示当前图片的生成来源，虚线表示下次生成将使用的其他参考节点。更换或移除参考图会保留已有图片的来源。
                  </p>
                  <p>
                    点击「整理节点」按图片尺寸和连线排列。节点较多时可在「查看全部」和「聚焦当前」之间切换。点击「撤销整理」恢复整理前的位置和视角。
                  </p>
                  <p>
                    在画布空白处按 Tab
                    添加图片。选中视频后按空格播放或暂停。双指滑动或拖动画布空白处可平移，双指捏合或按住
                    ⌘ / Ctrl 滚动可缩放。⌘ / Ctrl 搭配 L 连线、D 复制参数、F 搜索、Enter 生成。按
                    Esc 退出连线。
                  </p>
                  <h3>从描述开始</h3>
                  <p>写下主体、场景和光线。支持拖入或粘贴一张参考图。按 ⌘ / Ctrl + Enter 开始。</p>
                  <h3>如何生成新图片？</h3>
                  <p>可以先选择模型，登录后生成图片。添加参考图后会使用图片编辑接口。</p>
                  <h3>作品保存在何处？</h3>
                  <p>画布、作品和收藏会自动同步到当前账号。请在同步完成后再清除浏览器数据。</p>
                  <button className="secondary" onClick={() => setPanel("设置")}>
                    打开设置 <ArrowUpRight size={16} />
                  </button>
                </>
              )}
            </div>
          )}
        </Modal>
      )}
      {!panel && (message || status === "error") && (
        <output className="toast">{message || "画布和作品同步失败，将自动重试"}</output>
      )}
    </>
  );
}

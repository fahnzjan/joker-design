"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowUpRight,
  Workflow,
  LoaderCircle,
  CircleHelp,
  Compass,
  Copy,
  Download,
  Heart,
  History,
  House,
  ImagePlus,
  Images,
  Settings,
  Sparkles,
  Trash2,
  X,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { Wallpaper } from "./wallpaper";
import { Collection } from "./collection";
import { Composer } from "./composer";
import { Canvas } from "./canvas";
import { Login, useSession } from "./account";
import { useBoard } from "./use-board";
import {
  appendResult,
  current,
  initial,
  insertNode,
  nodeName,
  updateNode,
  removeResult,
  resolvedDraft,
  updateDraft,
  type Job,
  type Draft,
} from "./workflow";
import { artworks, cover, type Artwork } from "./gallery";
import { generate, library, preview } from "./studio";

import { ConnectionSettings } from "./connection-settings";
import { listModels, preferredModel, type Model } from "./models";

const navigation = [
  { label: "首页", icon: House, section: 0 },
  { label: "画布", icon: Workflow, section: 4 },
  { label: "灵感", icon: Compass, section: 1 },
  { label: "作品", icon: Images, section: 2 },
  { label: "收藏", icon: Heart, section: 3 },
];
type Panel =
  | ""
  | "登录"
  | "注册"
  | "设置"
  | "使用帮助"
  | "生成记录"
  | "个人中心"
  | "作品详情"
  | "未生成图片";

function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label={title} onCancel={close} closedby="any">
      <div className="modal-inner">
        <button className="close" aria-label="关闭" onClick={close}>
          <X size={20} />
        </button>
        {children}
      </div>
    </dialog>
  );
}

function watchView(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function savedView(scope: string) {
  try {
    return sessionStorage.getItem("mira-view" + scope) === "canvas" ? 4 : 0;
  } catch {
    return 0;
  }
}

export default function Home() {
  const account = useSession();
  return <Studio key={account.session?.user?.id ?? "guest"} {...account} />;
}

function Studio({ session, problem, logout }: ReturnType<typeof useSession>) {
  const user = session?.user;
  const scope = user ? "-" + user.id : "";
  const restoredSection = useSyncExternalStore(
    watchView,
    () => savedView(scope),
    () => 0,
  );
  const [selectedSection, setSection] = useState<number>();
  const section = selectedSection ?? restoredSection;
  const [quick, setQuick] = useState(initial);
  const { board, setBoard, status } = useBoard(scope);
  const canvas = section === 4;
  const target = canvas ? board.active : 0;
  const visibleSection = useRef(section);
  const [panel, setPanel] = useState<Panel>("");
  const [selected, setSelected] = useState<Artwork[]>([]);
  const [slide, setSlide] = useState(0);
  const [history, setHistory] = useState<Artwork[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [modelError, setModelError] = useState("");
  const online = models.length > 0;
  useEffect(() => {
    const controller = new AbortController();
    async function start() {
      try {
        if (!scope) return;
        try {
          if (localStorage.getItem("mira-local-preview" + scope) === "true") return;
        } catch {
          // The service also works with browser storage disabled.
        }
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
  }, [scope]);
  const [failure, setFailure] = useState("");
  const [nodeErrors, setNodeErrors] = useState<Record<number, string>>({});
  const [job, setJob] = useState<Job | null>(null);
  const images = useMemo(
    () => new Map([...artworks, cover, ...history].map((art) => [art.id, art])),
    [history],
  );
  const stored = canvas ? resolvedDraft(board, images) : quick;
  const draft = online ? { ...stored, model: preferredModel(models, stored.model).id } : stored;
  const busy = job?.node === target;
  const [copied, setCopied] = useState("");
  const [message, setMessage] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const task = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  function notify(text: string) {
    setMessage(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setMessage(""), 3200);
  }
  useEffect(() => {
    let active = true;
    library("read", undefined, scope)
      .then((images) => {
        if (!active) return;
        setHistory(images);
        setFavorites(JSON.parse(localStorage.getItem("mira-favorites" + scope) || "[]"));
      })
      .catch(() => notify("本地存储不可用，无法读取历史作品"));
    return () => {
      active = false;
      task.current?.abort();
      clearTimeout(toastTimer.current);
    };
  }, [scope]);

  function change(patch: Partial<Draft>) {
    if (canvas) setBoard((prev) => updateDraft(prev, target, patch));
    else setQuick((prev) => ({ ...prev, ...patch }));
  }
  function navigate(page: number) {
    setPanel("");
    try {
      if (page === 4) sessionStorage.setItem("mira-view" + scope, "canvas");
      else sessionStorage.removeItem("mira-view" + scope);
    } catch {
      // Navigation still works without session storage.
    }
    visibleSection.current = page;
    setSection(page);
    window.scrollTo(0, 0);
  }
  function open(art: Artwork) {
    setCopied("");
    setFailure("");
    setSelected([art]);
    setSlide(0);
    setPanel("作品详情");
  }
  function addToBoard(art?: Artwork) {
    if (status === "loading") return notify("画布加载中，请稍后再试");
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
            ratio: art.model || art.preview ? art.ratio : initial.ratio,
            model: models.find((item) => item.id === art.model)?.id ?? draft.model,
          }
        : quick;
      const first = board.nodes[0];
      if (
        board.nodes.length === 1 &&
        !first.results.length &&
        !first.draft.reference &&
        !first.draft.prompt &&
        !job?.node
      ) {
        setBoard(
          updateNode(board, first.id, (node) => ({
            ...node,
            draft: nextDraft,
            results: art ? [art.id] : [],
          })),
        );
      } else setBoard((prev) => insertNode(prev, nextDraft, undefined, art?.id));
    }
    navigate(4);
  }
  function remix(art: Artwork, useReference = false) {
    if (
      canvas &&
      useReference &&
      current(board).source &&
      !window.confirm("使用这张参考图将断开当前节点的上游连线，继续吗？")
    )
      return;
    if (!canvas) navigate(0);
    else setPanel("");
    if (useReference) change({ reference: art.src });
    else
      change({
        prompt: art.prompt,
        ...(!canvas && { reference: "" }),
        model: models.some((item) => item.id === art.model) ? art.model : draft.model,
      });
    requestAnimationFrame(() => input.current?.focus());
  }
  function saveFavorites(ids: string[]) {
    setFavorites(ids);
    try {
      localStorage.setItem("mira-favorites" + scope, JSON.stringify(ids));
    } catch {
      notify("当前浏览器无法保存收藏");
    }
  }
  function toggleFavorite(art: Artwork) {
    saveFavorites(
      favorites.includes(art.id) ? favorites.filter((id) => id !== art.id) : [art.id, ...favorites],
    );
  }

  async function run() {
    if (loadingModels) return notify("正在获取模型，请稍候");
    if (task.current) return notify("已有任务进行中，请等待完成或取消");
    if (canvas && current(board).source && !draft.reference) {
      notify("上游节点缺少可用图片，请补充图片或断开连线");
      return;
    }
    if (!draft.reference && /^(保留参考图的主体与构图|高清放大参考图)/.test(draft.prompt)) {
      notify("请先上传需要编辑的参考图");
      return;
    }
    if (!draft.prompt.trim()) {
      notify("请先描述想要创作的画面");
      input.current?.focus();
      return;
    }
    if (online && !models.some((item) => item.id === draft.model)) {
      setPanel("设置");
      return;
    }
    if (
      online &&
      draft.reference &&
      models.find((item) => item.id === draft.model)?.edits === false
    ) {
      notify("当前模型未提供图片编辑接口，请更换模型或移除参考图");
      return;
    }
    const controller = new AbortController();
    task.current = controller;
    setMessage("");
    setFailure("");
    if (target) setNodeErrors((prev) => ({ ...prev, [target]: "" }));
    setJob({ node: target, completed: 0, total: draft.count, preview: !online });
    const results: Artwork[] = [];
    try {
      for (let i = 0; i < draft.count; i++) {
        controller.signal.throwIfAborted();
        const result = online ? await generate(draft, controller.signal) : await preview(draft, i);
        controller.signal.throwIfAborted();
        results.push(result);
        setHistory((prev) => [result, ...prev]);
        if (target) setBoard((prev) => appendResult(prev, target, result.id));
        setJob((previous) => previous && { ...previous, completed: i + 1 });
        await library("add", result, scope).catch(() => notify("本地空间不足，请及时下载图片"));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const reason =
          error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : "无法连接图片服务，请稍后重试。";
        if (target) {
          const prefix = results.length
            ? `已保留 ${results.length} 张，后续生成失败。`
            : "生成失败。";
          setNodeErrors((prev) => ({ ...prev, [target]: prefix + reason }));
          notify(`${nodeName(current(board))} 任务未完成，可选中节点查看原因`);
        } else if (visibleSection.current === 0) {
          setFailure(reason);
          if (!results.length) setPanel("未生成图片");
        } else notify("首页任务未完成。" + reason);
      }
    } finally {
      if (controller.signal.aborted)
        notify("已停止等待并取消后续图片" + (online ? "，已提交的请求仍可能计费" : ""));
      else if (results.length && !canvas && visibleSection.current === 0) {
        setCopied("");
        setSelected(results);
        setSlide(0);
        setPanel("作品详情");
      }
      task.current = null;
      setJob(null);
    }
  }

  const art = selected[slide];
  const liked = art && favorites.includes(art.id);
  const collection =
    section === 3
      ? [...artworks, cover, ...history].filter((item) => favorites.includes(item.id))
      : section === 2
        ? history
        : artworks;
  const title = section === 3 ? "我的收藏" : section === 2 ? "我的作品" : "灵感广场";

  const composer = (
    <Composer
      key={target}
      draft={draft}
      change={change}
      input={input}
      notify={notify}
      models={models}
      loadingModels={loadingModels}
      configure={() => setPanel("设置")}
      run={run}
      busy={busy}
      blocked={!!job && !busy}
      cancel={() => task.current?.abort()}
    />
  );
  return (
    <>
      <aside className="rail" aria-label="创作导航">
        <button className="brand" aria-label="Mira AI 首页" onClick={() => navigate(0)}>
          <Image src="/icon.svg" width={40} height={38} alt="" />
        </button>
        <div className="rail-dock">
          <nav aria-label="主导航">
            {navigation.map(({ label, icon: Icon, section: index }) => (
              <button
                key={label}
                onClick={() => navigate(index)}
                aria-current={section === index ? "page" : undefined}
              >
                <Icon size={21} aria-hidden="true" />
                {label}
              </button>
            ))}
          </nav>
          <div className="rail-bottom">
            <button aria-label="使用帮助" title="使用帮助" onClick={() => setPanel("使用帮助")}>
              <CircleHelp size={21} />
            </button>
            <button aria-label="设置" title="设置" onClick={() => setPanel("设置")}>
              <Settings size={21} />
            </button>
          </div>
        </div>
      </aside>
      <main className={canvas ? "board-main" : undefined}>
        <header>
          {canvas && <h2>创作画布</h2>}
          <button className="mobile-brand" onClick={() => navigate(0)} aria-label="首页">
            <Image src="/icon.svg" width={33} height={31} alt="" />
          </button>
          {section === 0 && (
            <button className="history board-entry" onClick={() => addToBoard()}>
              <Workflow size={17} />
              画布创作
            </button>
          )}
          <button className="history" onClick={() => setPanel("生成记录")}>
            <History size={17} />
            生成记录
          </button>
          {!user && (
            <div className="enter-account">
              <button onClick={() => setPanel("登录")}>登录</button>
              <button onClick={() => setPanel("注册")}>注册</button>
            </div>
          )}
          <button className="avatar" aria-label="个人中心" onClick={() => setPanel("个人中心")}>
            <Image width={36} height={36} alt="" src="/art/sakura.webp" unoptimized />
          </button>
        </header>
        {section === 0 && (
          <section className="hero" aria-label="图像创作">
            <Wallpaper open={() => open(cover)} />
            <h1 aria-label="Mira AI">
              Mira<span>AI</span>
            </h1>
            {composer}
          </section>
        )}
        {canvas ? (
          status === "loading" ? (
            <p>正在加载画布…</p>
          ) : (
            <Canvas
              board={board}
              setBoard={setBoard}
              images={images}
              job={job}
              errors={nodeErrors}
              cancel={() => task.current?.abort()}
              run={run}
              open={open}
              notify={notify}
              help={() => setPanel("使用帮助")}
              unsaved={status === "error"}
            >
              {composer}
            </Canvas>
          )
        ) : (
          <Collection
            key={section}
            title={title}
            items={collection}
            favorites={favorites}
            explore={section < 2}
            open={open}
            toggleFavorite={toggleFavorite}
            remix={remix}
            discover={() => navigate(1)}
          />
        )}
      </main>

      {job && (
        <div className="job">
          <LoaderCircle className="spin" size={16} />
          <output>
            {job.node ? nodeName(board.nodes.find((n) => n.id === job.node)!) + " · " : ""}
            {job.preview ? "预览中" : "生成中"} · 已完成 {job.completed}/{job.total} 张
          </output>
          <button onClick={() => task.current?.abort()}>取消任务</button>
        </div>
      )}
      {panel && (
        <Modal key={panel} title={panel} close={() => setPanel("")}>
          {panel === "作品详情" && art ? (
            <div className="detail">
              <div className="display">
                <Image fill unoptimized src={art.src} alt={art.title} />
                {selected.length > 1 && (
                  <div className="slides">
                    <button
                      aria-label="上一张"
                      onClick={() => setSlide((slide + selected.length - 1) % selected.length)}
                    >
                      <ChevronLeft />
                    </button>
                    {slide + 1} / {selected.length}
                    <button
                      aria-label="下一张"
                      onClick={() => setSlide((slide + 1) % selected.length)}
                    >
                      <ChevronRight />
                    </button>
                  </div>
                )}
              </div>
              <section className="info">
                <h2>{art.title}</h2>
                {failure && <p className="generation-error">部分图片生成失败。{failure}</p>}
                {art.src.startsWith("https://") && (
                  <p className="notice">本地仅保存了临时链接，请及时打开图片并下载。</p>
                )}
                {art.preview && (
                  <p className="notice">
                    本地预览仅裁切参考图或示例图。
                    <button onClick={() => setPanel("设置")}>选择模型</button>{" "}
                    后可按提示词生成新图。
                  </p>
                )}
                {art.model && (
                  <p>
                    {art.model} · {art.ratio}
                  </p>
                )}
                <h3>
                  提示词{" "}
                  <button
                    aria-label="复制提示词"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(art.prompt);
                        setCopied(art.id);
                      } catch {
                        setCopied("error");
                      }
                    }}
                  >
                    {copied === art.id ? (
                      "已复制"
                    ) : copied === "error" ? (
                      "请手动复制"
                    ) : (
                      <Copy size={16} />
                    )}
                  </button>
                </h3>
                <p className="description">{art.prompt}</p>
                <div className="actions">
                  <button
                    onClick={() => toggleFavorite(art)}
                    aria-pressed={liked}
                    aria-label={liked ? "取消收藏" : "收藏作品"}
                  >
                    <Heart fill={liked ? "currentColor" : "none"} size={18} />
                  </button>
                  <a
                    href={art.src}
                    download={"mira-" + art.id}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="下载图片"
                  >
                    <Download size={18} />
                  </a>
                  <button onClick={() => remix(art, true)}>
                    <ImagePlus size={17} />
                    用作参考
                  </button>
                  {history.some((item) => item.id === art.id) && (
                    <button
                      aria-label="删除作品"
                      onClick={async () => {
                        const inBoard = board.nodes.some((n) => n.results.includes(art.id));
                        if (
                          !window.confirm(
                            inBoard
                              ? "删除这张本地作品？画布会同步移除这张结果，引用它的节点可能需要重新选择参考图。"
                              : "确定删除这张本地作品吗？",
                          )
                        )
                          return;
                        try {
                          await library("remove", art, scope);
                          setBoard((prev) => removeResult(prev, art.id));
                          setHistory((prev) => prev.filter((item) => item.id !== art.id));
                          saveFavorites(favorites.filter((id) => id !== art.id));
                          setPanel("");
                        } catch {
                          setPanel("");
                          notify("删除失败，请稍后再试");
                        }
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  )}
                </div>
                {!canvas && (
                  <button className="secondary" onClick={() => addToBoard(art)}>
                    <Workflow size={17} />
                    放入画布
                  </button>
                )}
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
              {(panel === "注册" || panel === "登录" || (panel === "设置" && !user)) && (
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
                  <button className="secondary" onClick={() => setPanel("")}>
                    继续本地预览
                  </button>
                </>
              )}
              {panel === "设置" &&
                user &&
                (loadingModels ? (
                  <p>正在获取模型…</p>
                ) : (
                  <ConnectionSettings
                    current={models}
                    currentModel={draft.model}
                    problem={modelError}
                    apply={(next, model) => {
                      setModels(next);
                      setModelError("");
                      if (model) {
                        setQuick((prev) => ({ ...prev, model }));
                        if (canvas) change({ model });
                      }
                      setPanel("");
                      try {
                        if (model) localStorage.removeItem("mira-local-preview" + scope);
                        else localStorage.setItem("mira-local-preview" + scope, "true");
                        notify(model ? "已选择图片模型" : "已切换至本地预览");
                      } catch {
                        notify("设置已生效，浏览器无法保存偏好");
                      }
                    }}
                  />
                ))}
              {panel === "使用帮助" && (
                <>
                  <h3>画布操作</h3>
                  <p>
                    选中节点后，在节点下方编辑。点击空白处收起面板。用「画布参考」选已有图片，或点节点右侧
                    +
                    引用当前结果或上传的参考图。连线后，下游将使用上游当前展示的图片。点击节点列表可搜索并定位。
                  </p>
                  <p>
                    在画布空白处按 Tab 新建。双指滑动或按住空格拖动可平移，双指捏合或按住 ⌘ / Ctrl
                    滚动可缩放。⌘ / Ctrl 搭配 L 连线、D 复制参数、F 搜索、0 适配画布、Enter 生成。按
                    Esc 退出连线。
                  </p>
                  <h3>从描述开始</h3>
                  <p>
                    写下主体、场景和光线，也可以点骰子获取灵感。支持拖入或粘贴一张参考图。按 ⌘ /
                    Ctrl + Enter 开始。
                  </p>
                  <h3>如何生成新图片？</h3>
                  <p>
                    登录后自动获取可用模型。选择模型后即可生成，上传参考图后会使用图片编辑接口。服务未就绪时可先预览本地素材。
                  </p>
                  <h3>作品保存在何处？</h3>
                  <p>作品和收藏仅保存在当前浏览器，清除网站数据后将丢失，请及时下载。</p>
                  <button className="secondary" onClick={() => setPanel("设置")}>
                    打开设置 <ArrowUpRight size={16} />
                  </button>
                </>
              )}
              {panel === "个人中心" && (
                <>
                  {problem && <p role="alert">{problem}</p>}
                  <p>
                    {user?.name ?? "游客"} · {online ? "在线生图模式" : "本地预览模式"} · 当前浏览器
                  </p>
                  {!user && (
                    <button className="primary" onClick={() => setPanel("登录")}>
                      登录 / 注册
                    </button>
                  )}
                  <button className="secondary" onClick={() => navigate(2)}>
                    我的作品 ({history.length}) <Images size={17} />
                  </button>
                  <button className="secondary" onClick={() => navigate(3)}>
                    我的收藏 ({favorites.length}) <Heart size={17} />
                  </button>
                  <button className="secondary" onClick={() => setPanel("设置")}>
                    模型设置 <Settings size={17} />
                  </button>
                  <button className="secondary" onClick={() => setPanel("使用帮助")}>
                    使用帮助 <CircleHelp size={17} />
                  </button>
                  {user && (
                    <button className="secondary" onClick={logout}>
                      退出登录
                    </button>
                  )}
                </>
              )}
              {panel === "生成记录" && (
                <>
                  {!history.length && <p>暂无生成记录，试着从一张灵感图开始吧。</p>}
                  {history.map((item) => (
                    <button className="record" key={item.id} onClick={() => open(item)}>
                      <Image src={item.src} width={60} height={60} unoptimized alt="" />
                      <span>
                        {item.preview ? "本地预览" : item.model} · {item.ratio}
                        <small>{item.prompt}</small>
                      </span>
                    </button>
                  ))}
                  <button className="secondary" onClick={() => navigate(history.length ? 2 : 1)}>
                    {history.length ? "全部作品" : "探索灵感"} <ArrowUpRight size={17} />
                  </button>
                </>
              )}
            </div>
          )}
        </Modal>
      )}
      {message && !panel && <output className="toast">{message}</output>}
    </>
  );
}

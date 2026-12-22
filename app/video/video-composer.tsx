import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { ChevronDown, Film, RefreshCw, Upload } from "lucide-react";
import { videoDraft, type Draft } from "../workflow";
import {
  needsReview,
  problem,
  videoConfirmation,
  videoIntent,
  videoRequest,
  type Clip,
  type VideoChoice,
} from "./video-api";
import "./video.css";

type Props = {
  loggedIn: boolean;
  ready: boolean;
  login: () => void;
  onVideo: (draft: Draft) => void;
  showLibraryTools?: boolean;
};

export function VideoComposer({ loggedIn, ready, login, onVideo, showLibraryTools = true }: Props) {
  const [routes, setRoutes] = useState<VideoChoice[]>([]);
  const [variant, setVariant] = useState("");
  const route = routes.find((r) => r.variant === variant) ?? routes[0];
  const [clips, setClips] = useState<Clip[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const upload = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const blocked = !!busy || loading || !ready;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setError("");
      setLoading(true);
      try {
        const choices: VideoChoice[] = await (await videoRequest("video-models", signal)).json();
        if (!signal.aborted) setRoutes(choices);
        if (loggedIn) {
          const list: Clip[] = await (await videoRequest("videos", signal)).json();
          if (!signal.aborted) setClips(list);
        }
      } catch (err) {
        if (!signal.aborted) setError(problem(err));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => {
      controller.abort();
      submitting.current = false;
    };
  }, [loggedIn, refresh]);

  async function add(path: string, body: BodyInit, prompt = "", ratio = "16:9") {
    if (blocked || submitting.current) return;
    submitting.current = true;
    setBusy(path === "videos" ? "正在提交…" : "正在导入…");
    setError("");
    try {
      const clip: Clip = await (await videoRequest(path, undefined, body)).json();
      if (submitting.current) {
        setClips((previous) => [clip, ...previous.filter((c) => c.id !== clip.id)]);
        onVideo(videoDraft(clip, prompt, ratio));
      }
    } catch (err) {
      setError(problem(err) + (path === "videos" ? " 请先核对视频记录，避免重复计费。" : ""));
    } finally {
      setBusy("");
      submitting.current = false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loggedIn) return login();
    if (!route || blocked) return;
    const input = videoIntent(route, new FormData(event.currentTarget));
    if (!input.prompt) return setError("请输入视频描述。");
    if (window.confirm(videoConfirmation(route, input.seconds, clips)))
      void add("videos", JSON.stringify(input), input.prompt, String(input.ratio));
  }

  function field(label: string | null, control: ReactElement) {
    if (!showLibraryTools) return control;
    return (
      <label className="video-field">
        {label}
        {control}
        <ChevronDown size={15} aria-hidden="true" />
      </label>
    );
  }

  return (
    <form className="composer video-composer" onSubmit={submit}>
      <div className="prompt-panel">
        <div className="prompt-body">
          <textarea
            name="prompt"
            aria-label="视频描述"
            maxLength={4000}
            required={loggedIn}
            placeholder="描述想生成的视频、主体动作与镜头运动…"
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                !e.repeat
              )
                e.currentTarget.form?.requestSubmit();
            }}
          />
        </div>
        <div className="video-settings">
          {field(
            "模型",
            <select
              aria-label="视频商家与模型"
              disabled={!route || blocked}
              value={route?.variant || ""}
              title={showLibraryTools && route ? `${route.provider} · ${route.model}` : undefined}
              onChange={(e) => setVariant(e.target.value)}
            >
              {!route && <option value="">{loading ? "加载中…" : "暂无已启用的视频通道"}</option>}
              {routes.map((r, i) => (
                <option value={r.variant} key={r.variant}>
                  {!showLibraryTools && `${i + 1}. `}
                  {r.provider} · {r.model}
                </option>
              ))}
            </select>,
          )}
          {route && (
            <div key={route.variant} className="video-options">
              {field(
                "分辨率",
                <select name="resolution" aria-label="视频分辨率">
                  {route.resolutions.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>,
              )}
              {field(
                "画幅",
                <select name="ratio" aria-label="视频画幅">
                  {route.ratios.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>,
              )}
              {field(
                "时长",
                <select
                  name="seconds"
                  aria-label="视频时长"
                  defaultValue={Math.min(route.max, Math.max(route.min, 5))}
                >
                  {Array.from({ length: route.max - route.min + 1 }, (_, i) => (
                    <option value={i + route.min} key={i}>
                      {i + route.min} 秒
                    </option>
                  ))}
                </select>,
              )}
              {route.audio && (
                <label className="video-audio">
                  <input name="audio" type="checkbox" defaultChecked /> 音频
                </label>
              )}
              {route.fixed_audio && <small>含音轨</small>}
            </div>
          )}
          <button className="primary" disabled={blocked || (loggedIn && !route)}>
            <Film size={17} />
            {busy || (loggedIn ? "生成视频" : "登录后创作")}
          </button>
        </div>
        {(showLibraryTools || clips.length > 0) && (
          <div className="video-library">
            {showLibraryTools && (
              <>
                <button
                  type="button"
                  disabled={blocked}
                  onClick={() => (loggedIn ? upload.current?.click() : login())}
                >
                  <Upload size={15} />
                  导入 MP4
                </button>
                <input
                  hidden
                  type="file"
                  accept="video/mp4,.mp4"
                  ref={upload}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    if (file.size > 128 * 1024 * 1024) return setError("文件超过 128 MiB。");
                    void add("videos/import", file);
                  }}
                />
              </>
            )}
            {!!clips.length &&
              field(
                null,
                <select
                  aria-label="打开已有视频"
                  disabled={blocked}
                  value=""
                  onChange={(e) => {
                    const selected = clips.find((c) => c.id === e.target.value);
                    if (selected) onVideo(videoDraft(selected, "", selected.ratio));
                  }}
                >
                  <option disabled value="">
                    已有视频 · {clips.length}
                  </option>
                  {clips.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {new Date(c.created).toLocaleString("zh-CN")}
                      {c.status === "completed"
                        ? ""
                        : c.status === "failed"
                          ? " · 失败"
                          : needsReview(c)
                            ? " · 待核对"
                            : " · 查看任务"}
                    </option>
                  ))}
                </select>,
              )}
            {showLibraryTools && (
              <>
                <button
                  aria-label="刷新视频列表"
                  title="刷新视频列表"
                  type="button"
                  disabled={blocked}
                  onClick={() => setRefresh((n) => n + 1)}
                >
                  <RefreshCw size={15} />
                </button>
                <small>MP4 导入上限为 60 秒、128 MiB、3600 帧</small>
              </>
            )}
          </div>
        )}
        {!route && !loading && (
          <p>
            后台令牌管理中可配置视频商家协议。{showLibraryTools && "导入本地视频无需启用通道。"}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </form>
  );
}

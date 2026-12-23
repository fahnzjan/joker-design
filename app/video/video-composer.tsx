import { useEffect, useRef, useState, type FormEvent } from "react";
import { Select } from "../kelo/select";
import { Box, ChevronDown, ChevronUp, Film, RefreshCw, Upload } from "lucide-react";
import { ParameterPanel, ParameterOptions, RatioOptions } from "../generation-parameters";
import { nearestOption } from "../models";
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

import type { VideoJobs } from "./use-video-jobs";
import { useVideoChoice } from "./use-video-choice";

type Props = {
  videoJobs: VideoJobs;
  loggedIn: boolean;
  ready: boolean;
  login: () => void;
  onVideo: (draft: Draft) => void;
  showLibraryTools?: boolean;
};

function DurationControl({ choice }: { choice: ReturnType<typeof useVideoChoice> }) {
  const {
    route: { durations, range },
    seconds,
    change,
  } = choice;
  const [entry, setEntry] = useState<string | null>(null);
  if (durations.length === 1 || (!range && durations.length <= 4)) {
    return (
      <ParameterOptions
        label="生成时长"
        maxSegments={4}
        value={seconds}
        options={durations.map((value) => ({ value, label: value + " 秒" }))}
        onChange={(seconds) => change({ seconds })}
      />
    );
  }

  const last = durations.length - 1;
  const index = durations.indexOf(seconds);
  // Label only supported values. Prefer round seconds for long, continuous scales.
  const stride = range?.step === 1 && last > 12 ? (last > 30 ? 10 : 5) : Math.ceil(last / 6);
  const ticks = durations.flatMap((seconds, i) => {
    if (i === 0 || i === last) return [i];
    const tick = range?.step === 1 ? seconds : i;
    return tick % stride === 0 && Math.min(i, last - i) >= stride / 2 ? [i] : [];
  });
  const position = (i: number) => (i * 100) / last + "%";
  const select = (seconds: number) => {
    setEntry(null);
    change({ seconds });
  };
  return (
    <div className="parameter-group" data-near-start={index / last < 0.36}>
      <span>生成时长</span>
      <div className="duration-control">
        <div className="duration-slider">
          <input
            type="range"
            aria-label="生成时长"
            aria-valuetext={seconds + " 秒"}
            min={range?.min ?? 0}
            max={range ? durations[last] : last}
            step={range?.step ?? 1}
            value={range ? seconds : index}
            onChange={(event) => {
              const n = event.currentTarget.valueAsNumber;
              select(range ? n : durations[n]);
            }}
          />
          <div className="duration-track" aria-hidden="true">
            <div className="duration-fill" style={{ width: position(index) }} />
            {ticks.map((i) => (
              <span
                key={i}
                className="duration-mark"
                data-current={i === index}
                style={{ left: position(i) }}
              >
                {durations[i]}
              </span>
            ))}
            <span className="duration-thumb" style={{ left: position(index) }}>
              <span>{seconds}</span>
            </span>
          </div>
        </div>
        <div className="duration-number">
          <input
            type="number"
            inputMode="numeric"
            aria-label="时长秒数"
            min={durations[0]}
            max={durations[last]}
            step={range?.step ?? 1}
            value={entry ?? seconds}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setEntry(e.currentTarget.value);
              const n = e.currentTarget.valueAsNumber;
              if (durations.includes(n)) change({ seconds: n });
            }}
            onBlur={() => {
              if (entry) select(nearestOption(durations, Number(entry)));
              else setEntry(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                select(durations[index + (e.key === "ArrowUp" ? 1 : -1)] ?? seconds);
              }
            }}
          />
          <span>秒</span>
          <button
            type="button"
            aria-label="增加时长"
            disabled={index === last}
            onClick={() => select(durations[index + 1])}
          >
            <ChevronUp size={12} />
          </button>
          <button
            type="button"
            aria-label="缩短时长"
            disabled={!index}
            onClick={() => select(durations[index - 1])}
          >
            <ChevronDown size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

function VideoSettings({
  choice,
  disabled,
}: {
  choice: ReturnType<typeof useVideoChoice>;
  disabled: boolean;
}) {
  const { route, seconds, resolution, ratio, change } = choice;
  return (
    <>
      <input type="hidden" name="resolution" value={resolution} />
      <input type="hidden" name="ratio" value={ratio} />
      <input type="hidden" name="seconds" value={seconds} />
      <ParameterPanel
        className="video-summary"
        label="视频参数"
        summary={`${resolution} · ${ratio} · ${seconds} 秒`}
        disabled={disabled}
      >
        <ParameterOptions
          label="清晰度"
          maxSegments={4}
          value={resolution}
          options={route.resolutions.map((value) => ({ value, label: value }))}
          onChange={(resolution) => change({ resolution })}
        />
        <DurationControl key={route.variant} choice={choice} />
        <RatioOptions
          ratios={route.ratios}
          maxSegments={4}
          value={ratio}
          onChange={(ratio) => change({ ratio })}
        />
      </ParameterPanel>
    </>
  );
}

export function VideoComposer({
  videoJobs,
  loggedIn,
  ready,
  login,
  onVideo,
  showLibraryTools = true,
}: Props) {
  const [catalog, setCatalog] = useState<VideoChoice[]>([]);
  const choice = useVideoChoice(catalog);
  const { route, routes, selectModel, notice } = choice;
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
        if (!signal.aborted) setCatalog(choices);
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

  async function importVideo(body: File) {
    if (blocked || submitting.current) return;
    submitting.current = true;
    setBusy("正在导入…");
    setError("");
    try {
      const clip: Clip = await (await videoRequest("videos/import", undefined, body)).json();
      if (submitting.current) {
        setClips((previous) => [clip, ...previous.filter((c) => c.id !== clip.id)]);
        onVideo(videoDraft(clip));
      }
    } catch (err) {
      setError(problem(err));
    } finally {
      setBusy("");
      submitting.current = false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loggedIn) return login();
    if (!route || blocked || videoJobs.full || submitting.current) return;
    const input = videoIntent(route, new FormData(event.currentTarget));
    if (!input.prompt) return setError("请输入视频描述。");
    if (!window.confirm(videoConfirmation(route, input.seconds, clips))) return;
    submitting.current = true;
    const reason = videoJobs.submit(route, input, onVideo);
    if (reason) {
      submitting.current = false;
      setError(reason);
    }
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
          <Select
            className="kelo-select video-model"
            icon={<Box size={16} />}
            aria-label="视频模型"
            title={route?.model}
            disabled={blocked || !route}
            value={route?.variant ?? null}
            placeholder={loading ? "加载中…" : "暂无已启用的视频通道"}
            options={routes.map((r) => ({ value: r.variant, label: r.model }))}
            onChange={selectModel}
          />
          {route && <VideoSettings choice={choice} disabled={blocked} />}
          {notice && <output className="video-adjustment">{notice}</output>}
          {route?.audio && (
            <label key={route.variant} className="video-audio">
              <input name="audio" type="checkbox" defaultChecked /> 音频
            </label>
          )}
          {route?.fixed_audio && <small>含音轨</small>}
          <button
            className="primary"
            disabled={blocked || (loggedIn && (!route || videoJobs.full))}
          >
            <Film size={17} />
            {busy || (!loggedIn ? "登录后创作" : videoJobs.full ? "已有 8 个视频任务" : "生成视频")}
            {!busy && loggedIn && !videoJobs.full && !!route?.estimatedCredits && (
              <span>预计 {route.estimatedCredits} 积分</span>
            )}
          </button>
        </div>
        {showLibraryTools && (
          <div className="video-library">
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
                void importVideo(file);
              }}
            />
            {!!clips.length && (
              <Select
                aria-label="打开已有视频"
                disabled={blocked}
                value={null}
                placeholder={"已有视频 · " + clips.length}
                onChange={(id) => {
                  const selected = clips.find((c) => c.id === id);
                  if (selected) onVideo(videoDraft(selected, "", selected.ratio));
                }}
                options={clips.map((c) => ({
                  value: c.id,
                  label:
                    c.name +
                    " · " +
                    new Date(c.created).toLocaleString("zh-CN") +
                    (c.status === "completed"
                      ? ""
                      : c.status === "failed"
                        ? " · 失败"
                        : needsReview(c)
                          ? " · 待核对"
                          : " · 查看任务"),
                }))}
              />
            )}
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

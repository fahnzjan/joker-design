import { useRef, useState, type ReactNode, type RefObject } from "react";
import Image from "next/image";
import {
  Send,
  CircleStop,
  Box,
  ChevronDown,
  Dice5,
  ImagePlus,
  LoaderCircle,
  Maximize,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  X,
  ZoomIn,
  Palette,
} from "lucide-react";
import { ParameterOptions, ParameterPanel, RatioOptions } from "./generation-parameters";
import { artworks, styles } from "./gallery";
import { choice, framesFor, qualities, optionLabel, type Model } from "./models";
import { readImage } from "./studio";

import { Select } from "./kelo/select";
import type { Draft } from "./workflow";

type Props = {
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  run: () => void;
  cancel: () => void;
  busy: boolean;
  blocked: boolean;
  loggedIn: boolean;
  models: Model[];
  editMode: boolean;
  loadingModels: boolean;
  configure: () => void;
  notify: (text: string) => void;
  mode: "create" | "generate" | "node";
  footer?: ReactNode;
};

export function Composer({
  draft,
  change,
  input,
  run,
  cancel,
  busy,
  blocked,
  loggedIn,
  notify,
  models,
  editMode,
  loadingModels,
  configure,
  mode,
  footer,
}: Props) {
  const connected = models.length > 0;
  const creating = mode === "create";
  const actionLabel = mode === "node" ? "生成图片" : "开始生成";
  const selectedModel = models.find((item) => item.variant === draft.variant);
  const selectedOption = selectedModel?.options.find((o) => o.code === draft.option);
  const modeName = editMode ? "图生图" : "文生图";
  const frames = selectedModel && selectedOption ? framesFor(selectedModel, selectedOption) : [];
  const activeFrame = frames.find((f) => f.ratio === draft.ratio);
  const { reference, prompt, count } = draft;
  const quality = selectedOption ? optionLabel(selectedOption) : "请选择质量";
  const framing = draft.ratio || "自动";
  const summary = `${quality} · ${selectedOption && !activeFrame ? "请确认画幅" : framing} · ${count} 张`;
  const [readingImage, setReadingImage] = useState(false);
  const [menu, setMenu] = useState("");
  const qualityOptions = selectedModel ? qualities(selectedModel) : [];
  const tiersOnly = qualityOptions.every((o) => o.tier && !o.quality_label && !o.use_default);
  const activeQuality = qualityOptions.find(
    (option) =>
      selectedModel && framesFor(selectedModel, option).some((f) => f.option === selectedOption),
  );
  function control(name: string) {
    return {
      open: menu === name,
      onOpenChange: (open: boolean) => setMenu((prev) => (open ? name : prev === name ? "" : prev)),
    };
  }
  const pending = useRef<"expand" | "zoom" | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  function choose(patch: Partial<Draft>) {
    change(patch);
    setMenu("");
  }
  async function upload(file?: File, action?: "expand" | "zoom" | null) {
    if (!file || readingImage) return;
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
      file.size > 10 * 1024 * 1024
    ) {
      return notify("请选择 10 MB 以内的 JPG、PNG 或 WebP 图片");
    }
    setReadingImage(true);
    try {
      const src = await readImage(file);
      const img = new window.Image();
      img.src = src;
      await img.decode();
      change({ reference: src });
      if (action) assist(action, true);
    } catch {
      notify("图片无法读取，请更换文件");
    } finally {
      setReadingImage(false);
    }
  }

  function assist(type: "expand" | "zoom" | "improve", uploaded = false) {
    setMenu("");
    if (type === "improve") {
      if (!prompt.trim()) {
        notify("先写下画面描述，再补充构图、光线和细节");
        input.current?.focus();
        return;
      }
      const additions = [
        "突出主体，采用三分构图，前后景层次分明",
        "柔和的侧逆光，细腻的材质纹理，和谐的色彩",
        "保留自然细节，浅景深，画面干净无杂物",
      ];
      const addition = additions.find((line) => !prompt.includes(line));
      if (!addition) return notify("已补充构图、光线与质感描述");
      choose({ prompt: prompt.trim() + "，" + addition });
      input.current?.focus();
      return;
    }
    if (!reference && !uploaded) {
      pending.current = type;
      picker.current?.click();
      return;
    }
    const expand = type === "expand";
    const instruction = expand
      ? "保留参考图的主体与构图，向两侧自然延展背景，保持光影和透视一致。"
      : "高清放大参考图，保留原有构图和色彩，增强细节与纹理，消除噪点。";
    choose({
      prompt: prompt.startsWith(instruction) ? prompt : instruction + prompt,
    });

    notify(expand ? "已添加扩图提示词，请确认可用画幅" : "已添加高清重绘提示词，请确认可用分辨率");
  }

  return (
    <div className="composer">
      <div
        className="prompt-panel"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void upload(e.dataTransfer.files[0]);
        }}
      >
        <div className="prompt-body">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            ref={picker}
            onChange={(e) => {
              void upload(e.target.files?.[0], pending.current);
              pending.current = null;
              e.target.value = "";
            }}
          />
          {(mode === "node" || reference) && (
            <div className="upload-wrap">
              <button
                className="upload"
                aria-label={reference ? "替换参考图" : "上传参考图"}
                title="选择或拖入参考图"
                onClick={() => {
                  setMenu("");
                  pending.current = null;
                  picker.current?.click();
                }}
              >
                {reference ? (
                  <Image unoptimized fill src={reference} alt="参考图" />
                ) : (
                  <>
                    <ImagePlus size={22} />
                    参考图
                  </>
                )}
              </button>
              {reference && (
                <button
                  className="remove"
                  aria-label="移除参考图"
                  onClick={() => change({ reference: "" })}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )}
          <textarea
            spellCheck={false}
            ref={input}
            maxLength={4000}
            aria-label="画面描述"
            value={prompt}
            onFocus={() => setMenu("")}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                void upload(e.clipboardData.files[0]);
              }
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!busy && !blocked && !readingImage && !e.repeat) run();
              }
            }}
            onChange={(e) => change({ prompt: e.target.value })}
            placeholder={
              creating
                ? "写下你的想法…"
                : mode === "node"
                  ? "描述你想创作的画面，或上传参考图…"
                  : reference
                    ? "描述你希望如何修改这张图片…"
                    : "描述画面，或粘贴参考图…"
            }
          />
          {mode === "node" && (
            <button
              className="dice"
              aria-label="随机灵感"
              title="随机灵感"
              onClick={() => {
                const pool = artworks.filter((art) => art.prompt !== prompt);
                choose({ prompt: pool[Math.floor(Math.random() * pool.length)].prompt });
              }}
            >
              <Dice5 size={20} />
            </button>
          )}
        </div>
        <div className="toolbar">
          <div className="option model" inert={creating}>
            {connected ? (
              <Select
                {...control("model")}
                className="picker"
                icon={<Box size={16} />}
                title={selectedModel?.label ?? "请重新选择模型"}
                aria-label={modeName + "模型"}
                value={selectedModel?.variant ?? null}
                placeholder="请重新选择模型"
                displayValue={loadingModels ? "正在获取模型…" : undefined}
                options={models.map((item) => ({ value: item.variant, label: item.label }))}
                onChange={(variant) => {
                  const item = models.find((m) => m.variant === variant);
                  if (item)
                    choose(
                      choice(
                        item,
                        item.options.find((o) => o.tier === draft.resolution) ?? item.options[0],
                        draft.ratio,
                      ),
                    );
                }}
              />
            ) : (
              <button className="picker" onClick={configure} title="模型设置">
                <Box size={16} />
                <span>{loadingModels ? "正在获取模型…" : modeName + "未开放"}</span>
                <ChevronDown size={14} />
              </button>
            )}
          </div>
          <div className="option combination" inert={creating}>
            {selectedModel ? (
              <ParameterPanel
                {...control("combination")}
                className="picker"
                label={modeName + "质量、画幅与生成张数"}
                summary={summary}
                trigger={loadingModels ? "加载中…" : summary}
              >
                <ParameterOptions
                  label={tiersOnly ? "清晰度" : "生图质量"}
                  maxSegments={tiersOnly ? 4 : 2}
                  value={activeQuality?.code}
                  options={qualityOptions.map((option) => ({
                    value: option.code,
                    label: optionLabel(option),
                  }))}
                  onChange={(code) => {
                    const option = qualityOptions.find((o) => o.code === code);
                    if (option) change(choice(selectedModel, option, draft.ratio));
                  }}
                />
                <RatioOptions
                  ratios={frames.map((frame) => frame.ratio)}
                  maxSegments={12}
                  value={activeFrame?.ratio}
                  onChange={(ratio) => {
                    const frame = frames.find((f) => f.ratio === ratio);
                    if (frame) change(choice(selectedModel, frame.option, ratio));
                  }}
                />
                <ParameterOptions
                  label="生成张数"
                  maxSegments={8}
                  value={count}
                  unit="张"
                  options={selectedModel.counts.map((value) => ({ value, label: String(value) }))}
                  onChange={(count) => change({ count })}
                />
                {!activeFrame && <span role="alert">当前档位无法传递 {framing}，请重新选择。</span>}
              </ParameterPanel>
            ) : (
              <button
                className="picker"
                onClick={() => (connected ? setMenu("model") : configure())}
                title={summary}
              >
                <SlidersHorizontal size={16} />
                <span>{loadingModels ? "加载中…" : summary}</span>
                <ChevronDown size={14} />
              </button>
            )}
          </div>
          <button
            className="primary generate"
            disabled={
              blocked ||
              (!busy &&
                (readingImage || (!creating && loggedIn && (loadingModels || !selectedOption))))
            }
            aria-label={
              busy
                ? "取消生成"
                : !creating && loggedIn && loadingModels
                  ? "正在获取模型"
                  : actionLabel
            }
            title={
              busy
                ? undefined
                : creating
                  ? "用当前内容新建画板"
                  : loggedIn
                    ? "通过图片接口生成图片"
                    : "登录后生成图片"
            }
            onClick={() => {
              setMenu("");
              if (busy) cancel();
              else run();
            }}
          >
            {busy && mode === "node" ? (
              <CircleStop size={21} />
            ) : (!busy && readingImage) || (!creating && loggedIn && loadingModels) ? (
              <LoaderCircle className="spin" size={18} />
            ) : busy ? (
              <>
                <LoaderCircle className="spin" size={18} />
                取消
              </>
            ) : (
              <>
                {mode === "node" ? <Sparkles size={19} fill="currentColor" /> : <Send size={18} />}
                {actionLabel}
              </>
            )}
          </button>
        </div>
      </div>
      {mode === "node" && (
        <div className="quick">
          <div className="option">
            <Select
              {...control("styles")}
              className="style-select"
              icon={<Palette size={17} />}
              hideChevron
              displayValue="风格库"
              value={null}
              options={styles.map(([name, id]) => ({
                value: name,
                label: (
                  <>
                    <Image width={44} height={35} src={"/art/" + id + ".webp"} alt="" unoptimized />
                    {name}
                  </>
                ),
              }))}
              onChange={(name) => {
                choose({ prompt: prompt.replace(/（风格：.+?）$/, "") + "（风格：" + name + "）" });
                input.current?.focus();
              }}
            />
          </div>
          <button onClick={() => assist("improve")}>
            <WandSparkles size={16} />
            提示词优化
          </button>
          <button onClick={() => assist("expand")}>
            <Maximize size={16} />
            智能扩图
          </button>
          <button onClick={() => assist("zoom")}>
            <ZoomIn size={17} />
            高清放大
          </button>
        </div>
      )}
      {footer}
    </div>
  );
}

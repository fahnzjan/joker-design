import { useEffect, useRef, useState, type RefObject } from "react";
import Image from "next/image";
import {
  Check,
  Box,
  Settings,
  ChevronDown,
  Dice5,
  ImagePlus,
  Layers,
  LoaderCircle,
  Maximize,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  X,
  ZoomIn,
  Palette,
} from "lucide-react";
import { artworks, styles } from "./gallery";
import type { Model } from "./models";
import { readImage } from "./studio";
import { imageSize } from "./image-response";

import type { Draft } from "./workflow";

type Props = {
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  run: () => void;
  cancel: () => void;
  busy: boolean;
  blocked: boolean;
  models: Model[];
  loadingModels: boolean;
  configure: () => void;
  notify: (text: string) => void;
};

export function Composer({
  draft,
  change,
  input,
  run,
  cancel,
  busy,
  blocked,
  notify,
  models,
  loadingModels,
  configure,
}: Props) {
  const connected = models.length > 0;
  const selectedModel = models.find((item) => item.id === draft.model);
  const [menu, setMenu] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu("");
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMenu("");
    };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [menu]);
  const pending = useRef<"expand" | "zoom" | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { reference, prompt, model, ratio, count, resolution } = draft;
  const [w, h] = ratio.split(":").map(Number);

  function toggle(name: string) {
    setMenu(menu === name ? "" : name);
  }
  function choose(patch: Partial<Draft>) {
    change(patch);
    setMenu("");
  }
  async function upload(file?: File, action?: "expand" | "zoom" | null) {
    if (!file) return;
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
      file.size > 10 * 1024 * 1024
    ) {
      return notify("请选择 10 MB 以内的 JPG、PNG 或 WebP 图片");
    }
    try {
      const src = await readImage(file);
      const img = new window.Image();
      img.src = src;
      await img.decode();
      change({ reference: src });
      if (action) assist(action, true);
    } catch {
      notify("图片无法读取，请更换文件");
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
      ...(expand ? { ratio: "16:9" } : { resolution: "2K" }),
    });

    notify(
      expand ? "已设为宽幅扩图，请确认参考图和比例" : "已设为 2K 高清重绘，请确认参考图和比例",
    );
  }

  return (
    <div className="composer" ref={root}>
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
          <div className="upload-wrap">
            <button
              className="upload"
              aria-label="上传参考图"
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
                if (!busy && !blocked && !e.repeat) run();
              }
            }}
            onChange={(e) => change({ prompt: e.target.value })}
            placeholder="描述你想创作的画面，或上传参考图…"
          />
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
        </div>
        <div className="toolbar">
          <div className="option model">
            <button
              className="picker"
              onClick={() => (connected ? toggle("model") : configure())}
              title={selectedModel?.id ?? "模型设置"}
              aria-expanded={menu === "model"}
            >
              <Box size={16} />
              <span>
                {loadingModels ? "正在获取模型…" : (selectedModel?.label ?? "本地预览 · 模型设置")}
              </span>
              <ChevronDown size={14} />
            </button>
            {menu === "model" && (
              <div className="menu model-list">
                <button
                  onClick={() => {
                    setMenu("");
                    configure();
                  }}
                >
                  <Settings size={15} />
                  模型设置
                </button>
                {models.map((item, index) => (
                  <div key={item.id}>
                    {!item.image && (index === 0 || models[index - 1].image) && (
                      <small>以下模型未确认支持生图</small>
                    )}
                    <button onClick={() => choose({ model: item.id })} title={item.id}>
                      <span>
                        {item.label}
                        {item.label !== item.id && <small>{item.id}</small>}
                      </span>
                      {model === item.id && <Check size={15} />}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="option">
            <button
              className="picker"
              onClick={() => toggle("ratio")}
              aria-expanded={menu === "ratio"}
              aria-label={"画幅比例 " + ratio}
            >
              <i
                className="ratio"
                style={{ width: (16 * w) / Math.max(w, h), height: (16 * h) / Math.max(w, h) }}
              />
              {ratio} <ChevronDown size={14} />
            </button>
            {menu === "ratio" && (
              <div className="menu">
                {["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"].map((name) => (
                  <button key={name} onClick={() => choose({ ratio: name })}>
                    {name}
                    {name === ratio && <Check size={15} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="option">
            <button
              className="picker"
              onClick={() => toggle("count")}
              aria-expanded={menu === "count"}
              aria-label={"生成数量 " + count}
            >
              <Layers size={16} />
              {count} 张<ChevronDown size={14} />
            </button>
            {menu === "count" && (
              <div className="menu">
                {[1, 2, 3, 4].map((n) => (
                  <button key={n} onClick={() => choose({ count: n })}>
                    {n} 张{n === count && <Check size={15} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="option">
            <button
              className="picker settings"
              title={"分辨率 " + imageSize(ratio, resolution)}
              aria-label={"分辨率 " + resolution}
              onClick={() => toggle("settings")}
              aria-expanded={menu === "settings"}
            >
              <SlidersHorizontal size={17} />
              {resolution !== "1K" && <span>{resolution}</span>}
            </button>
            {menu === "settings" && (
              <div className="menu">
                <small>分辨率</small>
                {["1K", "2K", "4K"].map((name) => (
                  <button key={name} onClick={() => choose({ resolution: name })}>
                    {name} · {imageSize(ratio, name)}
                    {resolution === name && <Check size={15} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            className="primary generate"
            disabled={blocked || loadingModels}
            aria-label={
              busy
                ? "取消生成"
                : loadingModels
                  ? "正在获取模型"
                  : connected
                    ? "生成图片"
                    : "预览构图"
            }
            title={connected ? "通过图片接口生成图片" : "本地构图预览，选择在线模型后可生成新图"}
            onClick={() => {
              setMenu("");
              if (busy) cancel();
              else run();
            }}
          >
            {loadingModels ? (
              <LoaderCircle className="spin" size={18} />
            ) : busy ? (
              <>
                <LoaderCircle className="spin" size={18} />
                取消
              </>
            ) : (
              <>
                <Sparkles size={19} fill="currentColor" />
                {connected ? (
                  <>
                    生成<span>图片</span>
                  </>
                ) : (
                  <>
                    预览<span>构图</span>
                  </>
                )}
              </>
            )}
          </button>
        </div>
      </div>
      <div className="quick">
        <div className="option">
          <button onClick={() => toggle("styles")} aria-expanded={menu === "styles"}>
            <Palette size={17} />
            风格库
          </button>
          {menu === "styles" && (
            <div className="menu style-menu">
              {styles.map(([name, id]) => (
                <button
                  key={id}
                  onClick={() => {
                    choose({
                      prompt: prompt.replace(/（风格：.+?）$/, "") + "（风格：" + name + "）",
                    });
                    input.current?.focus();
                  }}
                >
                  <Image width={80} height={70} src={"/art/" + id + ".webp"} alt="" unoptimized />
                  {name}
                </button>
              ))}
            </div>
          )}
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
    </div>
  );
}

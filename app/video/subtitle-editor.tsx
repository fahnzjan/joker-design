import { useEffect, useState } from "react";
import { Pencil, X } from "lucide-react";
import { defaultSubtitleStyle } from "./timeline-model";
import { problem, videoRequest, type Subtitle, type SubtitleStyle } from "./video-api";

export function SubtitleLayer({
  cue,
  resolution,
  visible,
}: {
  cue: Subtitle;
  resolution: string;
  visible: boolean;
}) {
  const body = JSON.stringify({
    resolution,
    text: cue.text,
    style: cue.style ?? defaultSubtitleStyle,
  });
  const [image, setImage] = useState<{ body: string; url?: string; error?: string }>();
  useEffect(() => {
    const ctrl = new AbortController();
    let url: string | undefined;
    videoRequest("subtitle-preview", ctrl.signal, body)
      .then((response) => response.blob())
      .then((blob) => {
        if (ctrl.signal.aborted) return;
        if (blob.type !== "image/png") throw new Error("字幕预览不可用，请检查视频服务版本。");
        url = URL.createObjectURL(blob);
        setImage({ body, url });
      })
      .catch((error) => {
        if (!ctrl.signal.aborted) setImage({ body, error: problem(error) });
      });
    return () => {
      ctrl.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [body]);
  if (image?.body !== body) return null;
  if (image.error)
    return visible ? (
      <span className="subtitle-error" role="alert">
        {image.error}
      </span>
    ) : null;
  return (
    <img
      className="video-subtitle"
      hidden={!visible}
      src={image.url}
      alt={cue.text}
      draggable={false}
    />
  );
}

export function SubtitlePanel({
  cue,
  disabled,
  edit,
  update,
  close,
}: {
  cue: Subtitle;
  disabled: boolean;
  edit: () => void;
  update: (style: SubtitleStyle, all?: boolean) => void;
  close: () => void;
}) {
  const style = cue.style ?? defaultSubtitleStyle;
  const change = (patch: Partial<SubtitleStyle>) => update({ ...style, ...patch });
  return (
    <fieldset className="subtitle-panel" aria-label="字幕样式" disabled={disabled}>
      <button type="button" title={cue.text} onClick={edit}>
        <Pencil size={14} />
        编辑文字
      </button>
      <label>
        字体
        <select
          aria-label="字体"
          value={style.font}
          onChange={(e) => change({ font: e.target.value as SubtitleStyle["font"] })}
        >
          <option value="sans">黑体</option>
          <option value="bold">粗黑体</option>
          <option value="serif">宋体</option>
        </select>
      </label>
      <label>
        字号
        <select
          aria-label="字号"
          value={style.fontSize}
          onChange={(e) => change({ fontSize: Number(e.target.value) })}
        >
          {[16, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 64, 72, 80, 96, 108, 120].map((size) => (
            <option key={size}>{size}</option>
          ))}
        </select>
      </label>
      <label>
        颜色
        <input
          type="color"
          value={style.color}
          onChange={(e) => change({ color: e.target.value })}
        />
      </label>
      <label>
        描边
        <select
          aria-label="描边"
          value={style.strokeWidth}
          onChange={(e) => change({ strokeWidth: Number(e.target.value) })}
        >
          {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((width) => (
            <option key={width} value={width}>
              {width ? width + " px" : "无"}
            </option>
          ))}
        </select>
      </label>
      <input
        aria-label="描边颜色"
        type="color"
        value={style.strokeColor}
        onChange={(e) =>
          change({ strokeColor: e.target.value, strokeWidth: style.strokeWidth || 2 })
        }
      />
      <label>
        背景
        <input
          type="color"
          value={style.backgroundColor}
          onChange={(e) =>
            change({
              backgroundColor: e.target.value,
              backgroundOpacity: style.backgroundOpacity || 60,
            })
          }
        />
      </label>
      <select
        aria-label="背景不透明度"
        value={style.backgroundOpacity}
        onChange={(e) => change({ backgroundOpacity: Number(e.target.value) })}
      >
        {[0, 20, 40, 60, 80, 100].map((n) => (
          <option key={n} value={n}>
            {n ? n + "%" : "透明"}
          </option>
        ))}
      </select>
      <label>
        位置
        <select
          aria-label="位置"
          value={style.position}
          onChange={(e) => change({ position: e.target.value as SubtitleStyle["position"] })}
        >
          <option value="top">上</option>
          <option value="middle">中</option>
          <option value="bottom">下</option>
        </select>
      </label>
      <button type="button" className="apply-subtitles" onClick={() => update(style, true)}>
        应用到全部字幕
      </button>
      <button type="button" aria-label="关闭字幕样式" onClick={close}>
        <X size={15} />
      </button>
    </fieldset>
  );
}

import { Select } from "../kelo/select";
import { useEffect, useId, useState } from "react";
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
  const controlsId = useId();
  const style = cue.style ?? defaultSubtitleStyle;
  const change = (patch: Partial<SubtitleStyle>) => update({ ...style, ...patch });
  return (
    <fieldset className="subtitle-panel" aria-label="字幕样式" disabled={disabled}>
      <button type="button" title={cue.text} onClick={edit}>
        <Pencil size={14} />
        编辑文字
      </button>
      <label htmlFor={controlsId + "-font"}>
        字体
        <Select<SubtitleStyle["font"]>
          id={controlsId + "-font"}
          aria-label="字体"
          disabled={disabled}
          value={style.font}
          onChange={(font) => change({ font })}
          options={[
            { value: "sans", label: "黑体" },
            { value: "bold", label: "粗黑体" },
            { value: "serif", label: "宋体" },
          ]}
        />
      </label>
      <label htmlFor={controlsId + "-fontSize"}>
        字号
        <Select<SubtitleStyle["fontSize"]>
          id={controlsId + "-fontSize"}
          aria-label="字号"
          disabled={disabled}
          value={style.fontSize}
          onChange={(fontSize) => change({ fontSize })}
          options={[16, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 64, 72, 80, 96, 108, 120].map(
            (value) => ({ value, label: value }),
          )}
        />
      </label>
      <label>
        颜色
        <input
          type="color"
          value={style.color}
          onChange={(e) => change({ color: e.target.value })}
        />
      </label>
      <label htmlFor={controlsId + "-strokeWidth"}>
        描边
        <Select<SubtitleStyle["strokeWidth"]>
          id={controlsId + "-strokeWidth"}
          aria-label="描边"
          disabled={disabled}
          value={style.strokeWidth}
          onChange={(strokeWidth) => change({ strokeWidth })}
          options={[0, 1, 2, 3, 4, 5, 6, 7, 8].map((value) => ({
            value,
            label: value ? value + " px" : "无",
          }))}
        />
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
      <Select<SubtitleStyle["backgroundOpacity"]>
        aria-label="背景不透明度"
        disabled={disabled}
        value={style.backgroundOpacity}
        onChange={(backgroundOpacity) => change({ backgroundOpacity })}
        options={[0, 20, 40, 60, 80, 100].map((value) => ({
          value,
          label: value ? value + "%" : "透明",
        }))}
      />
      <label htmlFor={controlsId + "-position"}>
        位置
        <Select<SubtitleStyle["position"]>
          id={controlsId + "-position"}
          aria-label="位置"
          disabled={disabled}
          value={style.position}
          onChange={(position) => change({ position })}
          options={[
            { value: "top", label: "上" },
            { value: "middle", label: "中" },
            { value: "bottom", label: "下" },
          ]}
        />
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

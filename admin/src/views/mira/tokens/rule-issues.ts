import type { MiraModel, NumberOptions, VideoRoute } from "@/api/mira/index.ts";

export function supports(model: MiraModel, edit: boolean) {
  const routes = model.supported_endpoint_types;
  return (
    !routes?.length ||
    routes.includes(edit ? "image-edit" : "image-generation") ||
    routes.includes("openai-image")
  );
}

function sizeRatio(size = "") {
  const match = size.match(/^([1-9]\d{0,4})([x:])([1-9]\d{0,4})$/);
  if (!match) return "";
  if (match[2] === ":") return size;
  const width = Number(match[1]),
    height = Number(match[3]);
  let a = width,
    b = height;
  while (b) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

export function ruleIssues(model: MiraModel) {
  const seen = new Set<string>();
  return (
    model.profile?.rules.map((r) => {
      if (!supports(model, r.kind !== "generation"))
        return "当前接口列表不支持此模式，请移除组合或核对模型。";
      if (!r.kind) return "请选择上游接收参考图的格式。";
      const dimension = sizeRatio(r.size);
      if (!r.use_default) {
        if (!r.tier && !r.quality_label && !dimension) return "请填写质量名称或分辨率档位。";
        if (model.profile?.size_mode === "ratios" && r.size) return "按画幅传递时请留空图片尺寸。";
        if (!r.size && !r.quality && !r.resolution && model.profile?.size_mode !== "ratios")
          return "请填写至少一项上游参数。";
        const param = /^[a-zA-Z0-9_.-]{1,40}$/;
        if ((r.quality && !param.test(r.quality)) || (r.resolution && !param.test(r.resolution)))
          return "上游画质和上游分辨率只能使用英文字母、数字、点、短横线和下划线。";
        if (r.size && !dimension && !param.test(r.size)) return "请检查图片尺寸的格式。";
        if (dimension && r.size?.includes("x") && r.resolution)
          return "图片尺寸已指定精确像素，请将上游分辨率留空。";
      }
      const key = JSON.stringify([
        r.kind === "generation",
        r.quality_label || "",
        r.tier || "",
        dimension,
      ]);
      if (seen.has(key)) return "同一模式的质量和尺寸映射重复。";
      seen.add(key);
      return "";
    }) ?? []
  );
}

function validList(values: string[] | undefined, pattern: RegExp) {
  return (
    !!values?.length &&
    values.length <= 64 &&
    new Set(values).size === values.length &&
    values.every((value) => pattern.test(value))
  );
}

function validNumbers(config: NumberOptions, limit: number) {
  const valid = (value: number) => Number.isInteger(value) && value > 0 && value <= limit;
  if (Array.isArray(config))
    return config.length > 0 && config.every(valid) && new Set(config).size === config.length;
  return valid(config.min) && valid(config.max) && valid(config.step) && config.min <= config.max;
}

export function supportedSeconds(video: VideoRoute) {
  const config = video.durations ?? { min: video.min, max: video.max, step: 1 };
  if (!validNumbers(config, 60)) return [];
  if (Array.isArray(config)) return [...config].sort((a, b) => a - b);
  const { min, max, step } = config;
  return Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step);
}

export function protocolIssue(model: MiraModel) {
  const ratio = /^[1-9]\d{0,4}:[1-9]\d{0,4}$/;
  if (model.profile?.counts && !validNumbers(model.profile.counts, 8))
    return "请检查生成张数，当前支持 1 到 8 张。";
  if (model.profile?.size_mode === "ratios" && !validList(model.profile.ratios, ratio))
    return "请按回车添加画幅，检查是否有重复或无效的画幅。";
  const video = model.video_profile;
  if (!video) return "";
  if (
    !video.provider ||
    !/^[1-9]\d{0,14}$/.test(video.listing) ||
    video.listing !== model.video_route
  )
    return "请填写商家和有效的 SubRouter 线路编号。";
  const seconds = supportedSeconds(video);
  if (!seconds.length) return "请检查视频时长选项，当前支持 1 到 60 秒。";
  if (!validList(video.resolutions, /^[a-zA-Z0-9_.-]{1,40}$/))
    return "请按回车添加分辨率，检查是否有重复或无效的值。";
  if (!validList(video.ratios, ratio)) return "请按回车添加视频画幅，检查是否有重复或无效的画幅。";
  if (video.defaultSeconds != null && !seconds.includes(video.defaultSeconds))
    return "请选择支持的默认时长。";
  if (video.defaultResolution && !video.resolutions.includes(video.defaultResolution))
    return "请选择支持的默认分辨率。";
  if (video.defaultRatio && !video.ratios.includes(video.defaultRatio))
    return "请选择支持的默认画幅。";
  return "";
}

import type { DiscoveredModel, MiraModel, ModelPreset, VideoRoute } from "@/api/mira/index.ts";

const fieldLabels = new Map(
  Object.entries({
    seconds: "时长",
    duration: "时长",
    resolution: "分辨率",
    quality: "画质",
    size: "尺寸与画幅",
    ratio: "画幅",
    aspect_ratio: "画幅",
    generate_audio: "生成音频",
    audio: "音频",
    image_urls: "参考图",
    image: "参考图",
    first_frame_image: "首帧",
    last_frame_image: "尾帧",
    reference_audios: "参考音频",
    reference_videos: "参考视频",
    video_urls: "参考视频",
    seed: "随机种子",
    fps: "帧率",
    n: "数量",
    background: "背景",
    output_format: "输出格式",
    response_format: "返回格式",
    prompt: "提示词",
    negative_prompt: "反向提示词",
    model: "模型",
    watermark: "水印",
  }),
);

export function modelModes(m: DiscoveredModel) {
  const types = new Set(m.info?.types ?? m.supported_endpoint_types ?? []);
  const modes: string[] = [];
  const saved = m.info ? [] : (m.profile?.rules ?? []);
  if (
    types.has("image-generation") ||
    types.has("openai-image") ||
    saved.some((r) => r.kind === "generation")
  )
    modes.push("文生图");
  if (
    types.has("image-edit") ||
    types.has("openai-image") ||
    saved.some((r) => r.kind.startsWith("edit-"))
  )
    modes.push("图生图");
  if (types.has("image")) modes.push("图片生成");
  if (
    types.has("openai-video") ||
    types.has("video") ||
    (!m.info && m.video_route && m.video_route !== "off")
  )
    modes.push("视频生成");
  return modes.length ? modes : [types.has("other") ? "其他模型" : "用途待确认"];
}

export function durationLabel(video: VideoRoute) {
  const durations = video.durations ?? { min: video.min, max: video.max, step: 1 };
  if (Array.isArray(durations))
    return durations.length ? durations.join("、") + " 秒" : "未选择时长";
  const { min, max, step } = durations;
  if (min === max) return min + " 秒";
  return min + "–" + max + " 秒" + (step > 1 ? "（步长 " + step + " 秒）" : "");
}

export function modelDetails(item: DiscoveredModel, routes: VideoRoute[], saved?: MiraModel) {
  const fields = item.info?.parameters ?? [];
  const parameters = fields.map(({ name, detail }) => ({
    name,
    label: fieldLabels.get(name) ?? name,
    detail,
  }));
  const main = [
    "seconds",
    "duration",
    "resolution",
    "quality",
    "ratio",
    "aspect_ratio",
    "size",
    "generate_audio",
    "audio",
  ];
  const primary = parameters.filter((p) => main.includes(p.name));
  const more = parameters.filter((p) => !main.includes(p.name));
  const local = saved ?? item;
  const video =
    local.video_profile ??
    routes.find((v) => v.model === local.id && v.listing === local.video_route);
  const rules = local.profile?.rules ?? [];
  const tiers = [...new Set(rules.flatMap((r) => [r.tier, r.quality_label].filter(Boolean)))];
  const summary = video
    ? [
        video.provider,
        durationLabel(video),
        video.resolutions.join(" / "),
        video.ratios.join("、"),
        ...(video.audio ? ["可选音频"] : video.fixed_audio ? ["含音轨"] : []),
      ]
    : [
        local.profile?.provider,
        ...tiers,
        ...(rules.some((r) => r.use_default) ? ["上游默认"] : []),
      ].filter(Boolean);
  let note = "";
  if (item.info?.ambiguous) note = "同名模型有多个商家，请在生成配置中核对绑定的线路";
  else if (!fields.length)
    note = item.info?.listing ? "商家未提供结构化参数" : "暂无可核实的上游参数";
  return {
    id: item.id,
    modes: modelModes(item),
    primary,
    more,
    note,
    summary,
    listing: item.info?.listing,
  };
}

// Remote documentation is display-only. Keep existing order, manual profiles,
// disabled routes and models missing from partial or temporarily stale results.
export function modelsForSave(saved: MiraModel[], incoming: DiscoveredModel[]) {
  const models = new Map(saved.map((m) => [m.id, m]));
  for (const item of incoming) {
    const old = models.get(item.id);
    if (old?.profile || old?.video_route) continue;
    const { id, profile, video_route, video_profile, supported_endpoint_types } = item;
    const allowed = old?.supported_endpoint_types;
    if (
      allowed?.length &&
      (!supported_endpoint_types?.length ||
        supported_endpoint_types.some((t) => !allowed.includes(t)))
    )
      continue;
    models.set(id, {
      id,
      profile,
      video_route,
      ...(video_profile && { video_profile }),
      supported_endpoint_types,
    });
  }
  return [...models.values()];
}

export interface InventoryRow extends DiscoveredModel {
  missing?: boolean;
  previousInfo?: boolean;
}

// A token name is a local label. Use it only to prefill the editor, never
// to bind or publish a model during discovery or an unrelated token save.
export function videoPrefill(current: MiraModel, candidates: ModelPreset[], tokenName: string) {
  if (current.video_route || current.video_profile || current.profile) return;
  const endpoints = current.supported_endpoint_types;
  if (endpoints?.length && !endpoints.includes("openai-video")) return;
  const name = tokenName.trim().toLowerCase();
  if (!name) return;
  const matches = candidates.filter(
    (p) => p.model.id === current.id && p.provider.trim().toLowerCase() === name,
  );
  if (matches.length !== 1) return;
  const { listing, model } = matches[0];
  const video = model.video_profile;
  if (
    video?.protocol &&
    video.model === current.id &&
    video.listing === listing &&
    model.video_route === listing
  )
    return JSON.parse(JSON.stringify(video)) as VideoRoute;
}

// Keep the last row visible during a partial refresh, but never treat it as a
// current authorization. Only display metadata may fall back to a prior lookup.
export function refreshInventory(
  previous: InventoryRow[],
  current: DiscoveredModel[],
): InventoryRow[] {
  const rows = new Map<string, InventoryRow>(previous.map((m) => [m.id, { ...m, missing: true }]));
  for (const item of current) {
    const old = rows.get(item.id);
    if (
      item.info?.incomplete &&
      old?.info &&
      !old.info.incomplete &&
      !item.info.ambiguous &&
      (!item.info.types?.length ||
        JSON.stringify(item.info.types) === JSON.stringify(old.info.types))
    ) {
      rows.set(item.id, { ...item, info: old.info, previousInfo: true });
    } else {
      rows.set(item.id, item);
    }
  }
  return [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function hasProtocol(model: MiraModel, routes: VideoRoute[]) {
  if (model.profile?.rules.length) return true;
  const video = model.video_profile;
  if (video)
    return video.model === model.id && video.listing === model.video_route && !!video.protocol;
  return routes.some((v) => v.model === model.id && v.listing === model.video_route);
}

// Preserve the open state of working legacy models. A newly discovered
// capability, including one added to an existing placeholder, starts closed.
export function publicationModels(
  saved: MiraModel[],
  current: InventoryRow[],
  routes: VideoRoute[],
  choices: ReadonlyMap<string, boolean>,
  edits: ReadonlyMap<string, MiraModel> = new Map(),
): MiraModel[] {
  const original = new Map(saved.map((m) => [m.id, m]));
  const missing = new Set(current.filter((m) => m.missing).map((m) => m.id));
  return modelsForSave(
    saved,
    current.filter((m) => !m.missing),
  ).map((base) => {
    const m = missing.has(base.id) ? base : (edits.get(base.id) ?? base);
    const old = original.get(m.id);
    const wasOpen = !!old && !old.disabled && hasProtocol(old, routes);
    const active = (choices.get(m.id) ?? wasOpen) && (!missing.has(m.id) || wasOpen);
    if (!hasProtocol(m, routes)) return m;
    if (active && old?.disabled) return { ...m, disabled: false };
    if (active === !m.disabled) return m;
    return { ...m, disabled: !active };
  });
}

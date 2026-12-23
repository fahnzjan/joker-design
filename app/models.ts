import type { Draft } from "./workflow";

export const imageAPI = "/api/mira";

export type NumberOptions = number[] | { min: number; max: number; step: number };

export function numberOptions(config: NumberOptions, limit: number): number[] {
  const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= limit;
  if (Array.isArray(config)) {
    if (config.length > limit || !config.every(valid) || new Set(config).size !== config.length)
      return [];
    return [...config].sort((a, b) => a - b);
  }
  if (!config) return [];
  const { min, max, step } = config;
  if (!valid(min) || !valid(max) || min > max || !valid(step)) return [];
  return Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step);
}

// Options are sorted, so a tie keeps the smaller batch or shorter duration.
export function nearestOption(options: number[], current: number) {
  return options.reduce((best, n) => (Math.abs(n - current) < Math.abs(best - current) ? n : best));
}

export type Frame = { ratio: string; pixels?: string; custom?: boolean };
export type ModelOption = {
  frames?: Frame[];
  code: string;
  edit: boolean;
  use_default?: boolean;
  quality_label?: string;
  tier?: string;
  ratio?: string;
  pixels?: string;
};
export type Model = {
  id: string;
  variant: string;
  label: string;
  options: ModelOption[];
  counts: number[];
};

const code = /^[a-f0-9]{32}$/;
export function parseModels(payload: { data?: unknown }): Model[] {
  if (!Array.isArray(payload?.data)) throw new Error("模型列表格式有误。");
  const models: Model[] = [];
  const seen = new Set<string>();
  for (const item of payload.data) {
    if (
      typeof item?.id !== "string" ||
      !item.id.trim() ||
      !code.test(item.variant) ||
      seen.has(item.variant) ||
      !Array.isArray(item.options)
    )
      continue;
    const options = item.options.filter(
      (o: ModelOption) =>
        o &&
        code.test(o.code) &&
        typeof o.edit === "boolean" &&
        (o.use_default === true || o.tier || o.quality_label || o.ratio) &&
        (o.frames === undefined ||
          (Array.isArray(o.frames) &&
            o.frames.every(
              (f) =>
                f &&
                typeof f.ratio === "string" &&
                /^[1-9]\d{0,4}:[1-9]\d{0,4}$/.test(f.ratio) &&
                (f.pixels === undefined || /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(f.pixels)),
            ))),
    );
    const counts = numberOptions(
      item.counts === undefined ? { min: 1, max: 8, step: 1 } : item.counts,
      8,
    );
    if (!options.length || !counts.length) continue;
    seen.add(item.variant);
    const label = [item.id, item.provider].filter(Boolean).join(" · ");
    models.push({ id: item.id, variant: item.variant, label, options, counts });
  }
  const labels = models.map((m) => m.label);
  for (const model of models) {
    if (labels.indexOf(model.label) !== labels.lastIndexOf(model.label))
      model.label += " · " + model.variant.slice(0, 6);
  }
  return models;
}

export function modelsForMode(models: Model[], edit: boolean): Model[] {
  return models
    .map((m) => ({ ...m, options: m.options.filter((o) => o.edit === edit) }))
    .filter((m) => m.options.length);
}

export function optionLabel(option: ModelOption) {
  if (option.use_default) return "上游默认";
  return [option.quality_label, option.tier].filter(Boolean).join(" · ") || "按尺寸";
}

// Older catalogs have a single fixed size per option. Keep each wire mapping
// and its code, but show one quality button for equivalent legacy rows.
function sameQuality(a: ModelOption, b: ModelOption) {
  return (
    a.edit === b.edit &&
    !!a.use_default === !!b.use_default &&
    (a.quality_label || "") === (b.quality_label || "") &&
    (a.tier || "") === (b.tier || "")
  );
}

export function qualities(model: Model) {
  return model.options.filter((item, i, all) => all.findIndex((o) => sameQuality(o, item)) === i);
}

export function framesFor(model: Model, option: ModelOption) {
  const frames = new Map<string, Frame & { option: ModelOption }>();
  for (const o of model.options) {
    if (!sameQuality(o, option)) continue;
    const items: Frame[] = o.frames ?? (o.ratio ? [{ ratio: o.ratio, pixels: o.pixels }] : []);
    if (!o.ratio && !items.some((f) => f.pixels)) frames.set("", { ratio: "", option: o });
    for (const f of items) {
      const previous = frames.get(f.ratio);
      if (!previous || (previous.custom && !f.custom)) frames.set(f.ratio, { ...f, option: o });
    }
  }
  return [...frames.values()];
}

export function choice(model: Model, option: ModelOption, requested?: string) {
  const ratio =
    requested || option.ratio || option.frames?.find((f) => f.pixels && !f.custom)?.ratio || "";
  const frame = framesFor(model, option).find((f) => f.ratio === ratio);
  return {
    model: model.id,
    variant: model.variant,
    option: (frame?.option ?? option).code,
    ratio,
    resolution: option.tier || "",
  };
}

// Preserve an explicit frame even if a newly selected channel cannot encode it.
// The composer then asks the user to choose instead of submitting a square.
export function selectDraft(models: Model[], draft: Draft): Draft {
  const candidates = draft.model ? models.filter((m) => m.id === draft.model) : models;
  const model = draft.variant
    ? candidates.find((m) => m.variant === draft.variant)
    : draft.model && candidates.length > 1
      ? undefined
      : candidates[0];
  if (!model) return { ...draft, option: "" };
  const option =
    model.options.find((o) => o.code === draft.option) ??
    model.options.find((o) => o.tier && o.tier === draft.resolution) ??
    model.options[0];
  return {
    ...draft,
    ...choice(model, option, draft.ratio),
    count: nearestOption(model.counts, draft.count),
  };
}

export async function listModels(signal: AbortSignal): Promise<Model[]> {
  const response = await fetch(imageAPI + "/models", {
    signal,
    redirect: "error",
    cache: "no-store",
  });
  if (response.status === 401 && typeof window !== "undefined")
    window.dispatchEvent(new Event("mira-session"));
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.message || "获取模型失败，请稍后重试。");
  return parseModels(data);
}

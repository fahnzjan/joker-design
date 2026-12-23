import { useEffect, useMemo, useState } from "react";
import { nearestOption, numberOptions } from "../models";
import type { VideoChoice } from "./video-api";

function videoRoutes(catalog: VideoChoice[]) {
  return catalog.flatMap((route) => {
    // Older catalogs publish bounds and ratios without explicit defaults.
    const config = route.durations ?? { min: route.min ?? 0, max: route.max ?? 0, step: 1 };
    const durations = numberOptions(config, 60);
    const ratios = route.aspectRatios ?? route.ratios;
    if (!durations.length || !ratios?.length || !route.resolutions?.length) return [];
    return [
      {
        ...route,
        ratios,
        durations,
        range: Array.isArray(config) ? null : config,
        defaultSeconds: route.defaultSeconds ?? nearestOption(durations, 5),
        defaultResolution: route.defaultResolution ?? route.resolutions[0],
        defaultRatio: route.defaultRatio ?? ratios[0],
      },
    ];
  });
}

type Parameters = { seconds: number; resolution: string; ratio: string };

function resolve(route: ReturnType<typeof videoRoutes>[number], current: Partial<Parameters>) {
  return {
    seconds: nearestOption(route.durations, current.seconds ?? route.defaultSeconds),
    resolution:
      current.resolution && route.resolutions.includes(current.resolution)
        ? current.resolution
        : route.defaultResolution,
    ratio:
      current.ratio && route.ratios.includes(current.ratio) ? current.ratio : route.defaultRatio,
  };
}

export function useVideoChoice(
  catalog: VideoChoice[] | undefined,
  preferredSeconds?: number,
  sourceRatio?: number,
) {
  const routes = useMemo(() => videoRoutes(catalog ?? []), [catalog]);
  const [variant, setVariant] = useState("");
  const [requested, setRequested] = useState<Partial<Parameters>>({});
  const [notice, setNotice] = useState("");
  const route = routes.find((item) => item.variant === variant) ?? routes[0];
  const initialRatio =
    sourceRatio && route
      ? route.ratios.reduce((best, candidate) => {
          const distance = (value: string) => {
            const [w, h] = value.split(":").map(Number);
            return Math.abs(w / h - sourceRatio);
          };
          return distance(candidate) < distance(best) ? candidate : best;
        })
      : undefined;
  const current =
    route && resolve(route, { seconds: preferredSeconds, ratio: initialRatio, ...requested });

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2800);
    return () => clearTimeout(timer);
  }, [notice]);

  function selectModel(value: string) {
    const next = routes.find((item) => item.variant === value);
    if (!next || !current) return;
    const adjusted = resolve(next, current);
    const changes = [];
    if (adjusted.seconds !== current.seconds) changes.push(`时长 ${adjusted.seconds} 秒`);
    if (adjusted.resolution !== current.resolution) changes.push(`分辨率 ${adjusted.resolution}`);
    if (adjusted.ratio !== current.ratio) changes.push(`画幅 ${adjusted.ratio}`);
    setVariant(value);
    setRequested(adjusted);
    setNotice(changes.length ? "已调整为" + changes.join("、") : "");
  }

  function change(patch: Partial<Parameters>) {
    setNotice("");
    setRequested({ ...current, ...patch });
  }

  return { routes, route, selectModel, ...current, change, notice };
}

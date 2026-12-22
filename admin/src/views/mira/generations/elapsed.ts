import type { MiraGenerationRecord } from "@/api/mira/index.ts";

type Timing = Pick<
  MiraGenerationRecord,
  "kind" | "status" | "created_at" | "updated_at" | "provider_elapsed_seconds"
>;

const running = (row: Timing) => row.status === "pending" || row.status === "processing";
const hasTiming = (row: Timing): row is Timing & { provider_elapsed_seconds: number } =>
  row.provider_elapsed_seconds != null &&
  Number.isSafeInteger(row.provider_elapsed_seconds) &&
  row.provider_elapsed_seconds >= 0;

export function elapsedHint(row: Timing) {
  if (running(row)) return "从提交到本次刷新已用的时间";
  if (row.status !== "completed" && row.status !== "failed") return "未确认任务结束时间";
  if (hasTiming(row))
    return `SubRouter 任务耗时 ${row.provider_elapsed_seconds} 秒，含排队，不含本地下载`;
  return row.kind === "video" ? "未获取到平台任务耗时" : "平台未提供耗时，显示本地记录的耗时";
}

export function generationElapsed(row: Timing, refreshedAt: number) {
  const active = running(row);
  if (!active && row.status !== "completed" && row.status !== "failed") return "—";
  if (!active && hasTiming(row)) return formatSeconds(row.provider_elapsed_seconds);
  if (!active && row.kind === "video") return "—";
  const start = Date.parse(row.created_at);
  const ms = (active ? refreshedAt : Date.parse(row.updated_at)) - start;
  if (!Number.isFinite(ms) || start <= 0 || ms < 0) return "—";
  if (ms < 1000) return "<1 秒";
  return formatSeconds(Math.floor(ms / 1000));
}

function formatSeconds(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  return (hours ? `${hours}小时` : "") + `${minutes % 60}分${seconds % 60}秒`;
}

export interface MiraUser {
  id: string;
  name: string;
  admin: boolean;
  disabled: boolean;
}

export interface MiraSession {
  user: MiraUser | null;
  setup: boolean;
}

export interface ImageRule {
  kind: "generation" | "edit-multipart" | "edit-json" | "";
  use_default?: boolean;
  quality_label?: string;
  tier?: string;
  /** Legacy records only. New quality rows use size directly. */
  ratio?: string;
  size?: string;
  quality?: string;
  resolution?: string;
}

export type NumberOptions = number[] | { min: number; max: number; step: number };

export interface MiraProfile {
  counts?: NumberOptions;
  ratios?: string[];
  count?: "one" | "omit";
  size_mode?:
    | "ratios"
    | ""
    | "configured"
    | "custom-pixels"
    | "pixstudio-seedream"
    | "pixstudio-quality";
  provider: string;
  rules: ImageRule[];
}

export interface VideoRoute {
  durations?: NumberOptions;
  defaultSeconds?: number;
  defaultResolution?: string;
  defaultRatio?: string;
  listing: string;
  provider: string;
  model: string;
  min: number;
  max: number;
  resolutions: string[];
  ratios: string[];
  audio: boolean;
  fixed_audio?: boolean;
  protocol: {
    format: "json" | "multipart";
    reference?: "reference_videos" | "reference_video" | "input_reference";
    duration: "seconds" | "duration";
    string_duration?: boolean;
    ratio: "size" | "ratio" | "aspect_ratio";
    audio?: "generate_audio" | "audio";
    result: "video_url" | "task_result.videos[0].url" | "content";
    task_id?: boolean;
    content?: boolean;
  };
}

export interface MiraModel {
  disabled?: boolean;
  video_route?: string;
  video_profile?: VideoRoute;
  profile?: MiraProfile;
  id: string;
  supported_endpoint_types?: string[];
}

export interface ModelPreset {
  listing: string;
  provider: string;
  model: MiraModel;
}

export interface DiscoveredModel extends MiraModel {
  suggestions?: ModelPreset[];
  info?: {
    types: string[] | null;
    listing?: number;
    provider?: string;
    ambiguous?: boolean;
    incomplete?: boolean;
    parameters?: { name: string; detail?: string }[];
  };
}

export interface MiraToken {
  needs_key?: boolean;
  id: string;
  name: string;
  disabled: boolean;
  models: MiraModel[];
}

export interface MiraTokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

export interface VideoReceipt {
  stage: "submit" | "poll" | "download";
  code: string;
  http?: number;
  elapsed_ms: number;
  has_id: boolean;
  has_task_id: boolean;
  message?: string;
}

export interface MiraGenerationRecord {
  provider_elapsed_seconds?: number;
  receipt?: VideoReceipt;
  last_query?: VideoReceipt;
  seconds?: number;
  id: string;
  task_id?: string;
  user_id: string;
  user_name: string;
  kind: "generation" | "edit" | string;
  model: string;
  token_name?: string;
  provider?: string;
  prompt: string;
  size: string;
  quality?: string;
  quality_label?: string;
  tier?: string;
  ratio?: string;
  provider_default?: boolean;
  request_quality?: string;
  request_resolution?: string;
  status: "pending" | "processing" | "completed" | "failed" | "unknown";
  error?: string;
  reference_asset?: string;
  assets?: string[];
  usage?: MiraTokenUsage;
  created_at: string;
  updated_at: string;
}

export interface MiraGenerationStats {
  total: number;
  completed: number;
  failed: number;
  processing: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface MiraPromptPreset {
  id: string;
  name: string;
  category?: string;
  mode: "replace" | "append";
  prompt: string;
  description?: string;
  ratio?: string;
  model?: string;
  sort: number;
  disabled: boolean;
  created_at: string;
  updated_at: string;
}

export type PresetContent = Pick<MiraPromptPreset, "name" | "prompt" | "description">;

export type SavePresetPayload =
  | (PresetContent & { id?: never })
  | Omit<MiraPromptPreset, "created_at" | "updated_at">;

export interface MiraListQuery {
  page: number;
  page_size: number;
  role?: "" | "admin" | "member";
  q: string;
  status: "" | "enabled" | "disabled";
  sort: string;
}

export interface MiraPresetsResponse {
  page: number;
  page_size: number;
  presets: MiraPromptPreset[];
  total: number;
  enabled: number;
  disabled: number;
}

export interface MiraOverview {
  tokens: MiraToken[];
  models: string[];
  user_count: number;
  admin_count: number;
  disabled_users: number;
  token_count: number;
  enabled_tokens: number;
  stats?: MiraGenerationStats;
  recent_generations?: MiraGenerationRecord[];
  presets_summary?: {
    total: number;
    enabled: number;
  };
}

export interface MiraGenerationsQuery {
  page: number;
  page_size: number;
  sort: string;
  user_id?: string;
  status?: string;
  model?: string;
  kind?: string;
  q?: string;
  from?: string;
  to?: string;
}

export interface MiraGenerationsResponse {
  records: MiraGenerationRecord[];
  total: number;
  models: string[];
  stats: MiraGenerationStats;
  overall: MiraGenerationStats;
}

export interface SaveTokenPayload {
  id?: string;
  name: string;
  key?: string;
  disabled: boolean;
  models: MiraModel[];
}

export interface SaveUserPayload {
  id?: string;
  name: string;
  password: string;
  disabled: boolean;
}

const API_BASE = "/api/mira";

export class MiraApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "MiraApiError";
    this.status = status;
  }
}

export async function miraRequest<T>(
  path: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(API_BASE + path, {
    signal,
    method: body ? "POST" : "GET",
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    headers: body ? { "Content-Type": "application/json", "X-Mira-Request": "image" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  if (response.ok && !text.trim()) {
    throw new MiraApiError(
      `后台返回了空响应（HTTP ${response.status}），请检查 Go 服务版本和代理连接。`,
      response.status,
    );
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (response.ok)
      throw new MiraApiError(
        `后台响应不是有效的 JSON（HTTP ${response.status}）。`,
        response.status,
      );
  }

  if (!response.ok) {
    if (response.status === 401 && !path.endsWith("/login")) {
      window.dispatchEvent(new Event("mira-admin-unauthorized"));
    }
    const message =
      data?.error?.message ||
      (response.status >= 500
        ? "图片服务未启动或连接中断，请检查 Go 后台。"
        : "请求失败，请重试。");
    throw new MiraApiError(message, response.status);
  }

  return data as T;
}

export const getAdminSession = () => miraRequest<MiraSession>("/admin/session");

export const loginAdmin = (payload: { name: string; password: string; code?: string }) =>
  miraRequest<MiraUser>("/admin/login", payload);

export const logoutAdmin = () => miraRequest<boolean>("/admin/logout", {});

export const getAdminOverview = () => miraRequest<MiraOverview>("/admin?summary=1");

export const saveAdminToken = (payload: SaveTokenPayload) =>
  miraRequest<MiraToken>("/admin/tokens", payload);

export const moveAdminToken = (id: string, priority: number, delta: -1 | 1) =>
  miraRequest<boolean>("/admin/tokens/reorder", { id, priority, delta });

export const removeAdminToken = (id: string) => miraRequest<boolean>("/admin/remove", { id });

export async function discoverAdminModels(
  payload: { id?: string; key?: string },
  signal?: AbortSignal,
) {
  const list = await miraRequest<unknown>(
    "/admin/discover?inventory=1&configure=1",
    payload,
    signal,
  );
  if (
    !Array.isArray(list) ||
    list.some((item) => typeof item?.id !== "string" || !item.id.trim())
  ) {
    throw new Error("模型清单格式异常，请检查后台接口。");
  }
  if (list.some((item) => !item.info)) {
    throw new Error("后台未返回新版模型清单，请检查 Go 服务是否已更新并重启。");
  }
  return list as DiscoveredModel[];
}

export const saveAdminUser = (payload: SaveUserPayload) =>
  miraRequest<MiraUser>("/admin/users", payload);

function listPage<T>(
  path: string,
  query: MiraGenerationsQuery | MiraListQuery,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || (key === "sort" && value === "default")) continue;
    const text = String(value).trim();
    if (text) params.set(key, text);
  }
  return miraRequest<T>(`${path}?${params}`, undefined, signal);
}

export interface GenerationExchange {
  method: string;
  path: string;
  content_type?: string;
  request?: string;
  http?: number;
  response?: string;
  error?: string;
}

export interface GenerationParameters {
  submit?: GenerationExchange;
  query?: GenerationExchange;
}

export const getGenerationParameters = (row: MiraGenerationRecord, signal: AbortSignal) => {
  const params = new URLSearchParams({ detail: row.id, kind: row.kind, user_id: row.user_id });
  return miraRequest<GenerationParameters>(`/admin/generations?${params}`, undefined, signal);
};

export const getAdminGenerations = (query: MiraGenerationsQuery, signal?: AbortSignal) =>
  listPage<MiraGenerationsResponse>("/admin/generations", query, signal);

export const getAdminUsers = (query: MiraListQuery, signal?: AbortSignal) =>
  listPage<{ users: MiraUser[]; total: number }>("/admin/users", query, signal);

export type RankedToken = MiraToken & { priority: number };
export const getAdminTokens = (query: MiraListQuery, signal?: AbortSignal) =>
  listPage<{
    tokens: RankedToken[];
    total: number;
    online_models: number;
    video_routes?: VideoRoute[];
    model_access?: boolean;
  }>("/admin/tokens", query, signal);

export const miraAssetUrl = (asset: string) => {
  if (!asset) return "";
  if (asset.startsWith("https://") || asset.startsWith("http://") || asset.startsWith("data:")) {
    return asset;
  }
  return `${API_BASE}/admin/assets/${encodeURIComponent(asset)}`;
};

export const getAdminPresets = (query: MiraListQuery, signal?: AbortSignal) =>
  listPage<MiraPresetsResponse>("/admin/presets", query, signal);

export const saveAdminPreset = (payload: SavePresetPayload) =>
  miraRequest<MiraPromptPreset>("/admin/presets", payload);

export const removeAdminPreset = (id: string) =>
  miraRequest<boolean>("/admin/presets/remove", { id });

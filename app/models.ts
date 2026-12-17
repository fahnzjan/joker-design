export const imageAPI = "/api/mira";

export type Model = { id: string; label: string; image: boolean; edits?: boolean };

export function parseModels(payload: { data?: unknown }): Model[] {
  if (!Array.isArray(payload?.data))
    throw new Error("未找到 data 模型列表，请检查服务是否兼容 OpenAI /models 接口。");
  const models = new Map<string, Model>();
  for (const item of payload.data) {
    if (typeof item?.id !== "string" || !item.id.trim()) continue;
    const id = item.id.trim();
    const label = [item.display_name, item.name, id].find(
      (value) => typeof value === "string" && value.trim(),
    );
    const routes = item.supported_endpoint_types;
    const knownRoutes = Array.isArray(routes) && routes.length > 0;
    const generates =
      knownRoutes && (routes.includes("image-generation") || routes.includes("openai-image"));
    if (knownRoutes && !generates) continue;
    const image = generates || /image|dall-e|flux|绘图|生图/i.test(id + " " + label);
    models.set(id, {
      id,
      label,
      image,
      edits: knownRoutes
        ? routes.includes("image-edit") || routes.includes("openai-image")
        : undefined,
    });
  }
  if (!models.size) throw new Error("没有可用的图片模型，请联系管理员。");
  return [...models.values()].sort((a, b) => Number(b.image) - Number(a.image));
}

export function preferredModel(models: Model[], id = "") {
  return (
    models.find((item) => item.id === id) ??
    models.find((item) => item.id === "gpt-image-2") ??
    models[0]
  );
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

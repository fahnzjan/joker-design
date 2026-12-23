type Output = { b64_json?: string; url?: string };
type ImageResponse = {
  id?: string;
  status?: string;
  progress?: number;
  estimated_progress?: number;
  data?: Output[];
  result?: { images?: Output[] };
  error?: { message?: string } | string;
  message?: string;
};

export async function imageResult(response: Response): Promise<ImageResponse> {
  if (response.status === 401 && typeof window !== "undefined")
    window.dispatchEvent(new Event("mira-session"));
  const result: ImageResponse | null = await response.json().catch(() => null);
  if (!response.ok || result?.error || result?.status === "failed") {
    const error = result?.error;
    const message = typeof error === "string" ? error : (error?.message ?? result?.message);
    if (typeof message === "string" && message.trim()) throw new Error(message.slice(0, 1200));
    if (response.status === 404) throw new Error("未找到图片接口，请联系管理员。");
    if (response.status === 429) throw new Error("请求受限，请检查额度或稍后再试。");
    throw new Error("图片请求失败（" + response.status + "），请稍后重试或联系管理员。");
  }
  if (!result) throw new Error("服务未返回有效的图片 JSON，请确认线路支持 OpenAI Images 接口。");
  return result;
}

export function imageSource(result: ImageResponse): string {
  const output = result.data?.[0] ?? result.result?.images?.[0];
  const data = output?.b64_json;
  if (typeof data === "string" && data) {
    const type = data.startsWith("/9j/") ? "jpeg" : data.startsWith("UklGR") ? "webp" : "png";
    return "data:image/" + type + ";base64," + data;
  }
  if (typeof output?.url === "string") {
    if (/^\/api\/mira\/workspace\/assets\/[a-f0-9]{64}$/.test(output.url)) return output.url;
    if (/^data:image\/(png|jpe?g|webp);base64,/i.test(output.url)) return output.url;
    if (/^https:\/\//i.test(output.url)) return output.url;
  }
  throw new Error("服务未返回图片，请确认当前模型和供应商支持图片生成或编辑。");
}

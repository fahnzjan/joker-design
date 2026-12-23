import type { Artwork } from "./gallery";
import { imageResult, imageSource } from "./image-response";

import { imageBody } from "./image-request";
import { imageAPI } from "./models";

type Options = {
  prompt: string;
  reference: string;
  ratio: string;
  option: string;
  variant: string;
  model: string;
};

export function readImage(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("图片读取失败"));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

function waitForTask(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 3000);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function generate(
  options: Options,
  signal: AbortSignal,
  onProgress: (percent: number, estimated?: boolean) => void,
): Promise<Artwork> {
  const { reference, prompt, ratio, model, option, variant } = options;
  const headers = { "X-Mira-Request": "image" };
  const common = {
    signal,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
  } as const;
  let image: Blob | undefined;
  if (reference) {
    const file = await fetch(reference, {
      signal,
      credentials: reference.startsWith(imageAPI + "/workspace/assets/") ? "same-origin" : "omit",
      referrerPolicy: "no-referrer",
    });
    if (!file.ok) throw new Error("参考图读取失败，请重新上传。");
    image = await file.blob();
  }
  const body = imageBody(options, image);
  const response = await fetch(imageAPI + (reference ? "/images/edits" : "/images/generations"), {
    ...common,
    method: "POST",
    headers: reference ? headers : { ...headers, "Content-Type": "application/json" },
    body,
  });
  let result = await imageResult(response);
  // Some SubRouter providers return a queued media task. Never repeat a paid POST.
  const taskId = result.id;
  if (
    taskId &&
    (response.status === 202 ||
      ["pending", "processing", "queued", "in_progress"].includes(result.status ?? ""))
  ) {
    if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error("服务返回的任务 ID 无效。");
    const deadline = Date.now() + 600000;
    while (
      result.status !== "completed" &&
      !result.data?.length &&
      !result.result?.images?.length
    ) {
      if (Date.now() > deadline)
        throw new Error("等待超时，请联系管理员确认任务状态，避免重复提交。");
      if (typeof result.progress === "number") onProgress(result.progress);
      else if (typeof result.estimated_progress === "number")
        onProgress(result.estimated_progress, true);
      await waitForTask(signal);
      result = await imageResult(await fetch(imageAPI + "/tasks/" + taskId, common));
    }
  }
  let src = imageSource(result);
  if (src.startsWith("https://")) {
    // Save expiring media locally when the image host permits it. Never forward the API key.
    try {
      const file = await fetch(src, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
      if (file.ok && /^image\/(png|jpeg|webp)$/i.test(file.headers.get("content-type") ?? "")) {
        src = await readImage(await file.blob());
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return {
    id: taskId && /^mira_[a-f0-9]{48}$/.test(taskId) ? taskId : crypto.randomUUID(),
    title: prompt.slice(0, 22),
    prompt,
    ratio,
    model,
    variant,
    option,
    tags: [],
    src,
  };
}

import { artworks, cover, type Artwork } from "./gallery";
import { imageResult, imageSize, imageSource } from "./image-response";

import { imageAPI } from "./models";

type Options = {
  prompt: string;
  reference: string;
  ratio: string;
  resolution: string;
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

export async function generate(options: Options, signal: AbortSignal): Promise<Artwork> {
  const { reference, prompt, ratio, model, resolution } = options;
  const headers = { "X-Mira-Request": "image" };
  const common = {
    signal,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
  } as const;
  const size = imageSize(ratio, resolution);
  const fields = { model, prompt, size, n: 1 };
  let body: FormData | string;
  if (reference) {
    const file = await fetch(reference, {
      signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!file.ok) throw new Error("参考图读取失败，请重新上传。");
    const blob = await file.blob();
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
    form.set("image", blob, "reference." + blob.type.split("/")[1]);
    body = form;
  } else {
    body = JSON.stringify(fields);
  }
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
    (response.status === 202 || ["pending", "processing"].includes(result.status ?? ""))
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
    id: crypto.randomUUID(),
    title: prompt.slice(0, 22),
    prompt,
    ratio,
    model,
    tags: [],
    src,
  };
}

// Offline previews use existing artwork or the selected reference, never a paid request.
export async function preview(options: Options, index: number): Promise<Artwork> {
  const { ratio, prompt, reference } = options;
  const samples = [...artworks, cover];
  const keywords = Array.from(
    prompt.toLowerCase().matchAll(/(?=([\u4e00-\u9fa5]{1,2}|[a-z0-9]+))/g),
    (match) => match[1],
  );
  function score(art: Artwork) {
    const content = (art.prompt + art.title + art.id).toLowerCase();
    return keywords.reduce((sum, word) => sum + (content.includes(word) ? word.length : 0), 0);
  }
  const sample = samples.sort((a, b) => score(b) - score(a))[0];
  const image = new Image();
  image.src = reference || sample.src;
  await image.decode();
  const [w, h] = ratio.split(":").map(Number);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((1024 * w) / Math.max(w, h));
  canvas.height = Math.round((1024 * h) / Math.max(w, h));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建预览");
  const scale =
    Math.max(canvas.width / image.width, canvas.height / image.height) * (1 + index * 0.12);
  const width = image.width * scale;
  const height = image.height * scale;
  context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  return {
    id: crypto.randomUUID(),
    src: canvas.toDataURL("image/webp", 0.92),
    prompt,
    title: "构图预览",
    ratio,
    preview: true,
    tags: [],
  };
}

export async function library(
  action: "read" | "add" | "remove",
  item?: Artwork,
  scope = "",
): Promise<Artwork[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("mira" + scope, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("images", { autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("images", action === "read" ? "readonly" : "readwrite");
    const store = transaction.objectStore("images");
    if (action === "add" && item) store.add(item);
    if (action === "remove" && item) {
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row?.value.id === item.id) row.delete();
        else row?.continue();
      };
    }
    const items = action === "read" ? store.getAll() : null;
    transaction.oncomplete = () => resolve(items?.result.reverse() ?? []);
    transaction.onabort = () => reject(transaction.error);
    db.close();
  });
}

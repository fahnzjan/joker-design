import type { Bounds } from "./workflow";

export type Size = { width: number; height: number };
export type Screen = Size & { dpr: number };
export const workspaceImage = /^\/api\/mira\/workspace\/assets\/[a-f0-9]{64}$/;

export function pixelZoom(original: Size, bounds: Size, dpr: number) {
  return Math.max(original.width / bounds.width, original.height / bounds.height) / dpr;
}

export function onScreen(box: Bounds, screen: Screen) {
  return (
    box.x < screen.width && box.y < screen.height && box.x + box.width > 0 && box.y + box.height > 0
  );
}

// Select the next level slightly early. Quantize the window to keep small
// pans within the same request and limit the size of a single decoded layer.
export function imageLevels(box: Bounds, screen: Screen, original?: Size) {
  const pixels = Math.max(box.width, box.height) * screen.dpr;
  const longest = original ? Math.max(original.width, original.height) : Infinity;
  const needed = Math.min(pixels * 1.08, longest);
  const base = needed <= 512 ? 512 : needed <= 1024 ? 1024 : 2048;
  if (!original || needed <= 2048 || !onScreen(box, screen)) return { base };

  let edge = needed <= 4096 ? 4096 : needed <= 8192 ? 8192 : needed <= 16384 ? 16384 : 32768;
  while (edge > 2048) {
    const scale = Math.min(1, edge / longest);
    const w = Math.max(1, Math.round(original.width * scale));
    const h = Math.max(1, Math.round(original.height * scale));
    const firstX = Math.max(0, Math.floor((-box.x * w) / box.width));
    const firstY = Math.max(0, Math.floor((-box.y * h) / box.height));
    const endX = Math.min(w, Math.ceil(((screen.width - box.x) * w) / box.width));
    const endY = Math.min(h, Math.ceil(((screen.height - box.y) * h) / box.height));
    // On large displays drop overscan before considering a lower level.
    for (const pad of [128, 0]) {
      const x = pad ? Math.max(0, Math.floor(firstX / 256) * 256 - pad) : firstX;
      const y = pad ? Math.max(0, Math.floor(firstY / 256) * 256 - pad) : firstY;
      const right = pad ? Math.min(w, Math.ceil(endX / 256) * 256 + pad) : endX;
      const bottom = pad ? Math.min(h, Math.ceil(endY / 256) * 256 + pad) : endY;
      if ((right - x) * (bottom - y) > 4096 ** 2) continue;
      const region = [x, y, right - x, bottom - y].join(",");
      return {
        base,
        detail: {
          query: "?preview=" + edge + "&region=" + region,
          left: x / w,
          top: y / h,
          width: (right - x) / w,
          height: (bottom - y) / h,
        },
      };
    }
    edge /= 2;
  }
  return { base: 2048 };
}

type Preview = Size & { blob: Blob };

// Per board, not global. Only compressed previews survive unmounting a node.
export class PreviewCache {
  private items = new Map<string, Preview>();
  private bytes = 0;
  private active = 0;
  private waiting: (() => void)[] = [];

  async load(url: string, signal: AbortSignal) {
    if (this.active >= 3) await new Promise<void>((resume) => this.waiting.push(resume));
    this.active++;
    try {
      signal.throwIfAborted();
      const hit = this.items.get(url);
      if (hit) {
        this.items.delete(url);
        this.items.set(url, hit);
        return hit;
      }
      const res = await fetch(url, {
        signal,
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
      });
      const width = Number(res.headers.get("X-Image-Width"));
      const height = Number(res.headers.get("X-Image-Height"));
      if (!res.ok || !width || !height) {
        await res.body?.cancel();
        throw new Error("预览不可用");
      }
      const item = { width, height, blob: await res.blob() };
      signal.throwIfAborted();
      if (!this.items.has(url)) {
        this.items.set(url, item);
        this.bytes += item.blob.size;
        while (this.bytes > 40 * 1024 * 1024 || this.items.size > 80) {
          const [key, oldest] = this.items.entries().next().value!;
          this.items.delete(key);
          this.bytes -= oldest.blob.size;
        }
      }
      return item;
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

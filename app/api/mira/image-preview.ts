import sharp from "sharp";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

// Called only after the workspace service has authorized the original asset.
// Coordinates are in pixels of the requested level, with EXIF rotation applied.
export async function imagePreview(source: Response, query: URLSearchParams) {
  const edge = Number(query.get("preview"));
  const region = query.get("region");
  if (
    ![128, 512, 1024, 2048, 4096, 8192, 16384, 32768].includes(edge) ||
    (region !== null && !/^\d{1,5}(,\d{1,5}){3}$/.test(region)) ||
    Number(source.headers.get("content-length")) > 32 * 1024 * 1024
  ) {
    await source.body?.cancel();
    return new Response(null, { status: 400, headers });
  }
  try {
    const input = sharp(await source.arrayBuffer(), { limitInputPixels: 128 * 1024 * 1024 });
    const metadata = await input.metadata();
    if (!["jpeg", "png", "webp"].includes(metadata.format) || (metadata.pages ?? 1) > 1)
      return new Response(null, { status: 415, headers });
    const { width, height } = metadata.autoOrient;
    const scale = Math.min(1, edge / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const [left, top, rw, rh] = region ? region.split(",").map(Number) : [0, 0, w, h];
    if (!rw || !rh || left + rw > w || top + rh > h || rw * rh > 4096 ** 2)
      return new Response(null, { status: 400, headers });
    const image = input.autoOrient();
    if (scale < 1) image.resize(w, h, { fit: "fill", fastShrinkOnLoad: false });
    if (region) image.extract({ left, top, width: rw, height: rh });
    const lossless = scale === 1 || metadata.hasAlpha || metadata.format === "png";
    const bytes = await (
      lossless
        ? image.png({ compressionLevel: 2 })
        : image.jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
    ).toBuffer();
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...headers,
        "Content-Type": lossless ? "image/png" : "image/jpeg",
        "X-Image-Width": String(width),
        "X-Image-Height": String(height),
      },
    });
  } catch {
    return new Response(null, { status: 422, headers });
  }
}

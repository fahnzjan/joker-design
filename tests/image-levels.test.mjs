import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { imageLevels, onScreen, pixelZoom, PreviewCache } from "../app/image-levels.ts";
import { imagePreview } from "../app/api/mira/image-preview.ts";

const source = { width: 6120, height: 10880 };
const screen = { width: 1470, height: 900, dpr: 2 };
const bounds = { x: 0, y: 0, width: 142.875, height: 254 };

void test("retina previews choose levels by physical pixels and include the viewport at 1:1", () => {
  assert.equal(imageLevels(bounds, { ...screen, dpr: 1 }, source).base, 512);
  assert.equal(imageLevels(bounds, screen, source).base, 1024);
  assert.equal(imageLevels({ ...bounds, height: 560 }, screen, source).base, 2048);
  const zoom = pixelZoom(source, bounds, screen.dpr);
  assert.equal(bounds.width * zoom * screen.dpr, source.width);
  assert.equal(bounds.height * zoom * screen.dpr, source.height);
  for (const x of [0, -235, 409, -2600]) {
    for (const y of [0, -2511, -5130, 14]) {
      const box = { x, y, width: source.width / 2, height: source.height / 2 };
      const { detail } = imageLevels(box, screen, source);
      assert.ok(detail.query.startsWith("?preview=16384&region="));
      const [left, top, width, height] = detail.query.split("region=")[1].split(",").map(Number);
      assert.ok(width * height < source.width * source.height);
      assert.ok(left <= Math.max(0, -x * 2) && top <= Math.max(0, -y * 2));
      assert.ok(left + width >= Math.min(source.width, (screen.width - x) * 2));
      assert.ok(top + height >= Math.min(source.height, (screen.height - y) * 2));
    }
  }
  assert.equal(onScreen({ ...bounds, x: -200 }, screen), false);
  assert.equal(onScreen({ ...bounds, y: screen.height }, screen), false);
});

void test("workspace previews preserve original dimensions, orientation and exact native crop pixels", async () => {
  const raw = Buffer.from(Array.from({ length: 60 * 100 * 3 }, (_, i) => i % 247));
  const picture = await sharp(raw, { raw: { width: 60, height: 100, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const request = (q) => imagePreview(new Response(picture), new URLSearchParams(q));
  const res = await request("preview=512&region=15,10,17,25");
  assert.equal(res.headers.get("X-Image-Width"), "100");
  assert.equal(res.headers.get("X-Image-Height"), "60");
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  const actual = await sharp(await res.arrayBuffer())
    .raw()
    .toBuffer();
  const oriented = await sharp(picture).autoOrient().png().toBuffer();
  const expected = await sharp(oriented)
    .extract({ left: 15, top: 10, width: 17, height: 25 })
    .raw()
    .toBuffer();
  assert.deepEqual(actual, expected);
  for (const q of ["preview=13", "preview=512&region=0,-1,10,10", "preview=512&region=90,10,20,25"])
    assert.equal((await request(q)).status, 400);
});

void test("level cache reuses a response and respects cancellation", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("test", { headers: { "X-Image-Width": "64", "X-Image-Height": "64" } }),
  );
  const cache = new PreviewCache();
  const { signal } = new AbortController();
  const url = "/example?preview=512";
  assert.equal(await cache.load(url, signal), await cache.load(url, signal));
  await assert.rejects(cache.load(url, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 1);
});

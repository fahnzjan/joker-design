import assert from "node:assert/strict";
import test from "node:test";
import { imageSize, imageResult, imageSource } from "../app/image-response.ts";
import { parseModels, preferredModel } from "../app/models.ts";

test("uses API model IDs including provider prefixes and respects declared routes", () => {
  const list = parseModels({
    data: [
      { id: "foo/chat", supported_endpoint_types: ["openai"] },
      { id: "gpt-image-2", supported_endpoint_types: ["image-generation", "image-edit", "openai"] },
      { id: "vendor/custom", supported_endpoint_types: ["image-generation"] },
      { id: "other-image" },
      { id: "other-image" },
    ],
  });
  assert.deepEqual(
    list.map((item) => item.id),
    ["gpt-image-2", "vendor/custom", "other-image"],
  );
  assert.equal(list[0].edits, true);
  assert.equal(list[1].edits, false);
  assert.throws(() => parseModels({ data: [] }), /没有可用/);
});

test("presets use pixel dimensions with exact ratios", () => {
  for (const ratio of ["1:1", "3:2", "2:3", "3:4", "4:3", "9:16", "16:9"]) {
    const [a, b] = ratio.split(":").map(Number);
    for (const resolution of ["1K", "2K", "4K"]) {
      const [w, h] = imageSize(ratio, resolution).split("x").map(Number);
      assert.equal(w * b, h * a);
      assert(
        w % 16 === 0 &&
          h % 16 === 0 &&
          Math.max(w, h) <= 3840 &&
          w * h >= 655360 &&
          w * h <= 8294400,
      );
    }
  }
  assert.equal(imageSize("1:1", "1K"), "1024x1024");
});

test("reads generated images and completed task results", async () => {
  const direct = await imageResult(Response.json({ data: [{ b64_json: "iVBORw==" }] }));
  assert.equal(imageSource(direct), "data:image/png;base64,iVBORw==");
  assert.equal(imageSource({ data: [{ b64_json: "/9j/" }] }), "data:image/jpeg;base64,/9j/");
  const url = "https://example.org/image.png";
  assert.equal(imageSource({ result: { images: [{ url }] } }), url);
  assert.throws(() => imageSource({ data: [{ url: "javascript:alert(1)" }] }), /未返回图片/);
});

test("surfaces error messages and rejects chat output", async () => {
  await assert.rejects(
    imageResult(Response.json({ error: { message: "供应商暂不可用" } }, { status: 400 })),
    /供应商暂不可用/,
  );
  await assert.rejects(imageResult(new Response("data: {}")), /有效的图片 JSON/);
  assert.throws(() => imageSource({ choices: [] }), /未返回图片/);
});

test("default model prefers gpt-image-2 while retaining a valid node selection", () => {
  const models = parseModels({ data: [{ id: "other-image" }, { id: "gpt-image-2" }] });
  assert.equal(preferredModel(models).id, "gpt-image-2");
  assert.equal(preferredModel(models, "other-image").id, "other-image");
  assert.equal(preferredModel(models, "removed").id, "gpt-image-2");
  assert.equal(preferredModel(models.slice(0, 1)).id, "other-image");
});

import assert from "node:assert/strict";
import test from "node:test";
import { imageResult, imageSource } from "../app/image-response.ts";
import {
  parseModels,
  modelsForMode,
  optionLabel,
  selectDraft,
  choice,
  framesFor,
  qualities,
} from "../app/models.ts";
import { initial, nodeBounds } from "../app/workflow.ts";

const a = "a".repeat(32);
const b = "b".repeat(32);
const exact = {
  code: "1".repeat(32),
  edit: false,
  tier: "小",
  quality_label: "清晰",
  ratio: "5:4",
  pixels: "1500x1200",
};
const wide = { code: "2".repeat(32), edit: false, tier: "大", ratio: "2:1" };
const edit = { code: "3".repeat(32), edit: true, use_default: true };
const catalog = parseModels({
  data: [
    { id: "old", supported_endpoint_types: ["image-generation"] },
    { id: "shared", variant: a, options: [exact, wide, edit] },
    { id: "shared", variant: b, options: [wide] },
    { id: "empty", variant: "c".repeat(32), options: [] },
  ],
});

test("catalog keeps token variants distinct and never infers unconfigured capabilities", () => {
  assert.deepEqual(
    catalog.map((m) => m.variant),
    [a, b],
  );
  assert.notEqual(catalog[0].label, catalog[1].label);
  assert.deepEqual(parseModels({ data: [] }), []);
  assert.throws(() => parseModels({}));
  assert.deepEqual(modelsForMode(catalog, false)[0].options, [exact, wide]);
  assert.deepEqual(
    modelsForMode(catalog, true).map((m) => m.options),
    [[edit]],
  );
  assert.equal(optionLabel(exact), "清晰 · 小");
  assert.equal(framesFor(catalog[0], exact)[0].pixels, "1500x1200");
});

test("changing modes and channels never replaces an explicit frame with a fixed size", () => {
  const generation = modelsForMode(catalog, false);
  const old = { ...initial, model: "shared", ratio: "5:4", resolution: "大" };
  assert.equal(selectDraft(generation, old).option, "", "ambiguous legacy model needs selection");
  assert.equal(
    selectDraft(generation.slice(1), { ...old, variant: a }).option,
    "",
    "disabled provider must not fall back",
  );
  const first = selectDraft(generation.slice(0, 1), old);
  assert.equal(first.option, wide.code);
  assert.equal(first.resolution, "大");
  assert.equal(first.ratio, "5:4");
  const second = selectDraft(generation, { ...first, variant: b });
  assert.equal(second.option, wide.code);
  assert.equal(second.ratio, "5:4");
  assert.ok(!framesFor(generation[1], wide).some((f) => f.ratio === second.ratio));
  const chosen = { ...first, ...choice(generation[0], wide) };
  assert.deepEqual(selectDraft(generation, chosen), chosen);
  const editing = selectDraft(modelsForMode(catalog, true), { ...chosen, reference: "mock" });
  assert.equal(editing.option, edit.code);
  assert.equal(editing.ratio, "2:1");
  assert.equal(editing.resolution, "");
  assert.equal(optionLabel(edit), "上游默认");
  assert.ok(Number.isFinite(nodeBounds({ x: 0, y: 0 }, editing.ratio).width));
  assert.equal(selectDraft([], chosen).option, "");
  assert.equal(selectDraft(generation, { ...editing, reference: "" }).option, exact.code);
  assert.deepEqual(catalog[0].options, [exact, wide, edit]);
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

test("quality and frame are independent across generation, editing and saved choices", () => {
  const frames = [
    { ratio: "1:1", pixels: "1024x1024" },
    { ratio: "16:9", pixels: "1024x576", custom: true },
  ];
  const small = { code: a, tier: "1K", edit: false, frames };
  const large = {
    code: b,
    tier: "2K",
    edit: false,
    frames: frames.map((f) => ({ ...f, pixels: f.custom ? "2048x1152" : "2048x2048" })),
  };
  const edited = { ...large, code: "c".repeat(32), edit: true };
  const all = parseModels({ data: [{ id: "m", variant: a, options: [small, large, edited] }] });
  const models = modelsForMode(all, false);
  const draft = selectDraft(models, { ...initial, ratio: "16:9" });
  assert.equal(draft.ratio, "16:9");
  assert.equal(draft.option, a);
  const switched = { ...draft, ...choice(models[0], large, draft.ratio) };
  assert.equal(switched.ratio, "16:9");
  assert.equal(switched.resolution, "2K");
  assert.deepEqual(selectDraft(models, switched), switched);
  const editDraft = selectDraft(modelsForMode(all, true), { ...switched, reference: "photo" });
  assert.equal(editDraft.option, edited.code);
  assert.equal(editDraft.ratio, "16:9");
  assert.equal(selectDraft([], switched).ratio, "16:9");
  assert.equal(framesFor(models[0], large)[1].pixels, "2048x1152");
});

test("legacy rows share one quality control and keep distinct mappings", () => {
  const alt = { ...exact, code: b, ratio: "3:4", pixels: "900x1200" };
  const m = { ...catalog[0], options: [exact, alt] };
  assert.equal(qualities(m).length, 1);
  assert.equal(choice(m, exact, "3:4").option, b);
  assert.equal(selectDraft([m], { ...initial, option: exact.code, ratio: "3:4" }).option, b);
  const auto = { code: a, tier: "1K", edit: false, frames: [{ ratio: "1:1" }, { ratio: "2:1" }] };
  assert.deepEqual(
    framesFor({ ...m, options: [auto] }, auto).map((f) => f.ratio),
    ["", "1:1", "2:1"],
  );
});

test("queued images accept only private workspace image paths", () => {
  const url = "/api/mira/workspace/assets/" + "f".repeat(64);
  assert.equal(imageSource({ data: [{ url }] }), url);
  for (const path of [url + "/extra", url + "?id=1", "/api/mira/admin", "//other.invalid/"]) {
    assert.throws(() => imageSource({ data: [{ url: path }] }), /未返回图片/);
  }
});

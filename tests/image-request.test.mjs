import assert from "node:assert/strict";
import test from "node:test";
import { imageBody } from "../app/image-request.ts";
import { ruleIssues } from "../admin/src/views/mira/tokens/rule-issues.ts";

test("browser submits the frame for both generation and editing, without wire overrides", () => {
  const input = {
    model: "demo",
    option: "choice",
    prompt: "p",
    ratio: "16:9",
    size: "1024x1024",
    resolution: "2K",
    quality: "high",
  };
  const fields = { model: "demo", option: "choice", prompt: "p", ratio: "16:9", n: 1 };
  assert.deepEqual(JSON.parse(imageBody(input)), fields);
  const form = imageBody(input, new Blob(["test"], { type: "image/png" }));
  assert.equal(form.get("image").type, "image/png");
  form.delete("image");
  assert.deepEqual(Object.fromEntries(form), { ...fields, n: "1" });
  assert.ok(!("ratio" in JSON.parse(imageBody({ ...input, ratio: "" }))));
});

test("admin accepts tier parameters without a ratio and preserves existing fixed mappings", () => {
  const rules = [
    { kind: "generation", tier: "1K", size: "1024x1024" },
    { kind: "generation", tier: "2K", resolution: "2K" },
    { kind: "edit-json", tier: "1K", size: "1024x1024", ratio: "1:1" },
    { kind: "edit-json", tier: "1K", size: "900x600", ratio: "3:2" },
    { kind: "edit-multipart", tier: "2K", size: "2K" },
  ];
  const model = { id: "test", profile: { provider: "", rules } };
  const copy = structuredClone(model);
  assert.deepEqual(ruleIssues(model), ["", "", "", "", ""]);
  assert.deepEqual(model, copy);
  rules.push({ ...rules[0], ratio: "1:1" });
  assert.match(ruleIssues(model).at(-1), /重复/);
});

test("generic ratio mapping supports a default quality, rejects fixed dimensions and duplicate ratios", async () => {
  const { protocolIssue } = await import("../admin/src/views/mira/tokens/rule-issues.ts");
  const model = {
    id: "new",
    profile: {
      size_mode: "ratios",
      ratios: ["1:1", "16:9"],
      rules: [{ kind: "generation", tier: "默认画质" }],
    },
  };
  assert.equal(protocolIssue(model), "");
  assert.deepEqual(ruleIssues(model), [""]);
  model.profile.rules[0].size = "1024x1024";
  assert.match(ruleIssues(model)[0], /留空/);
  model.profile.ratios.push("1:1");
  assert.match(protocolIssue(model), /画幅/);
});

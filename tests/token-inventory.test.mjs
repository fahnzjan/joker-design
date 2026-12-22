import assert from "node:assert/strict";
import test from "node:test";
import {
  modelDetails,
  modelModes,
  modelsForSave,
  refreshInventory,
  publicationModels,
  videoPrefill,
} from "../admin/src/views/mira/tokens/inventory.ts";

test("inventory separates public video parameters from local generation routes", () => {
  const video = {
    id: "minimax-h3-lite",
    info: {
      types: ["openai-video"],
      listing: 17657,
      parameters: [
        { name: "seconds", detail: "4–30 秒" },
        { name: "resolution", detail: "480p、768p" },
        { name: "prompt" },
      ],
    },
  };
  const row = modelDetails(video, []);
  assert.deepEqual(row.modes, ["视频生成"]);
  assert.deepEqual(
    row.primary.map((p) => p.label),
    ["时长", "分辨率"],
  );
  assert.equal(row.more[0].label, "提示词");
  assert.deepEqual(row.summary, []);
  assert.deepEqual(JSON.parse(JSON.stringify(modelsForSave([], [video]))), [{ id: video.id }]);
});

test("undeclared settings and ambiguous merchants do not become selectable quality tiers", () => {
  const image = {
    id: "gpt-image-2.6-flare",
    info: { types: ["image-generation"], ambiguous: true },
  };
  const row = modelDetails(image, []);
  assert.deepEqual(row.modes, ["文生图"]);
  assert.deepEqual(row.primary, []);
  assert.match(row.note, /多个商家/);
  assert.deepEqual(modelModes({ id: "unknown" }), ["用途待确认"]);
  assert.deepEqual(modelModes({ id: "chat", info: { types: ["other"] } }), ["其他模型"]);
});

test("saving all discovered models preserves manual profiles, disabled video, unrelated models and endpoint limits", () => {
  const original = [
    { id: "old", profile: { provider: "", rules: [] } },
    { id: "retired", video_route: "off" },
    { id: "unrelated" },
    { id: "limited", supported_endpoint_types: ["image-edit"] },
  ];
  const list = [
    { id: "old", profile: { rules: [{ kind: "generation", use_default: true }] } },
    { id: "retired", video_route: "6225" },
    { id: "limited", supported_endpoint_types: ["image-generation"] },
    {
      id: "new",
      supported_endpoint_types: ["openai-image"],
      info: { types: ["image-generation", "image-edit"] },
      suggestions: [],
    },
  ];
  const saved = modelsForSave(original, list);
  assert.deepEqual(saved.slice(0, original.length), original);
  assert.equal(saved.length, 5);
  assert.deepEqual(modelModes(saved[4]), ["文生图", "图生图"]);
  assert.equal("info" in saved[4], false);
  assert.equal("suggestions" in saved[4], false);
});

test("refresh keeps sorted rows, flags missing models and ignores stale documentation for saving", () => {
  const a = {
    id: "a",
    info: {
      types: ["image-generation"],
      listing: 1,
      parameters: [{ name: "quality", detail: "high" }],
    },
    profile: { provider: "A", rules: [{ kind: "generation", quality: "high", tier: "4K" }] },
  };
  const b = { id: "b", video_route: "6225" };
  const first = refreshInventory([], [b, a]);
  assert.deepEqual(first, [a, b]);
  assert.deepEqual(refreshInventory(first, [a, b]), first);
  const partial = refreshInventory(first, [{ id: "a", info: { types: null, incomplete: true } }]);
  assert.equal(partial[0].previousInfo, true);
  assert.equal(partial[0].info.parameters[0].detail, "high");
  assert.equal(partial[0].profile, undefined);
  assert.equal(partial[1].missing, true);
  assert.deepEqual(refreshInventory(partial, [b, a]), first);
  assert.equal(
    refreshInventory(first, [{ id: "a", info: { types: ["openai-video"], incomplete: true } }])[0]
      .previousInfo,
    undefined,
  );
});

test("publication is opt-in for new models, preserves saved state and survives reordered or partial refresh", () => {
  const image = {
    id: "a",
    profile: { provider: "demo", rules: [{ kind: "generation", use_default: true }] },
  };
  const video = { id: "b", video_route: "6225", disabled: true };
  const routes = [{ listing: "6225", model: "b" }];
  const added = { ...image, id: "c" };
  const saved = [image, video];
  const all = refreshInventory([], [added, video, image]);
  const initial = publicationModels(saved, all, routes, new Map());
  assert.deepEqual(
    initial.map((m) => !!m.disabled),
    [false, true, true],
  );
  const choices = new Map([
    ["a", false],
    ["b", true],
    ["c", true],
  ]);
  const toggled = publicationModels(
    saved,
    refreshInventory(all, [image, video, added]),
    routes,
    choices,
  );
  assert.deepEqual(
    toggled.map((m) => !!m.disabled),
    [true, false, false],
  );
  assert.equal(toggled[0].profile, image.profile);
  assert.equal(toggled[1].video_route, "6225");
  assert.equal(toggled[1].disabled, false);
  assert.deepEqual(publicationModels(toggled, all, routes, new Map()), toggled);
  const partial = refreshInventory(all, [image]);
  assert.deepEqual(
    publicationModels(saved, partial, routes, choices).map((m) => !!m.disabled),
    [true, true],
  );
  const restored = refreshInventory(partial, [video, added, image]);
  assert.deepEqual(publicationModels(saved, restored, routes, choices), toggled);
  const none = publicationModels(saved, all, routes, new Map([["a", false]]));
  assert.equal(none.length, 3);
  assert(none.every((m) => m.disabled));
  assert.equal(image.disabled, undefined);
});

test("an auto-filled legacy placeholder still needs explicit publication", () => {
  const old = [{ id: "pending" }];
  const current = [
    {
      id: "pending",
      profile: { provider: "", rules: [{ kind: "generation", use_default: true }] },
    },
  ];
  assert.equal(publicationModels(old, current, [], new Map())[0].disabled, true);
  assert.equal(
    !!publicationModels(old, current, [], new Map([["pending", true]]))[0].disabled,
    false,
  );
});

test("new video profiles survive refresh and publication without saving merchant documentation", () => {
  const video = {
    listing: "479",
    provider: "Demo",
    model: "custom",
    min: 3,
    max: 20,
    resolutions: ["480P"],
    ratios: ["16:9"],
    audio: false,
    protocol: { format: "json", duration: "seconds", ratio: "size", result: "video_url" },
  };
  const item = {
    id: "custom",
    video_profile: video,
    video_route: video.listing,
    supported_endpoint_types: ["openai-video"],
    info: { types: ["openai-video"] },
    suggestions: [],
  };
  const initial = publicationModels([], [item], [], new Map());
  assert.equal(initial[0].disabled, true);
  assert(!("suggestions" in initial[0]));
  assert(!("info" in initial[0]));
  assert.equal(initial[0].video_profile, video);
  const edited = structuredClone(initial[0]);
  edited.video_profile.protocol.string_duration = true;
  const changes = new Map([[item.id, edited]]);
  const next = publicationModels(initial, [item], [], new Map([[item.id, true]]), changes);
  assert.equal(next[0].disabled, false);
  assert.equal(next[0].video_profile.protocol.string_duration, true);
  assert.equal(video.protocol.string_duration, undefined);
  assert.deepEqual(publicationModels(next, [item], [], new Map()), next);
  assert.deepEqual(
    publicationModels(initial, [{ ...item, missing: true }], [], new Map(), changes),
    initial,
  );
});

test("manual protocol can activate a previously unsupported video after explicit opt-in", () => {
  const row = { id: "new-video", supported_endpoint_types: ["openai-video"] };
  const draft = {
    ...row,
    video_route: "801",
    video_profile: { model: row.id, listing: "801", protocol: {} },
  };
  const edits = new Map([[row.id, draft]]);
  assert.equal(publicationModels([], [row], [], new Map(), edits)[0].disabled, true);
  assert.equal(
    !!publicationModels([], [row], [], new Map([[row.id, true]]), edits)[0].disabled,
    false,
  );
});

test("model refresh distinguishes empty bodies, malformed responses, old servers and a valid empty list", async (t) => {
  const { discoverAdminModels } = await import("../admin/src/api/mira/index.ts");
  let response;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/mira/admin/discover?inventory=1&configure=1");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { id: "saved" });
    return response;
  });
  const refresh = () => discoverAdminModels({ id: "saved" });
  for (const [status, body, expected] of [
    [200, "", /空响应.*200/],
    [204, null, /空响应.*204/],
    [200, "<html>", /JSON/],
    [200, "null", /清单格式异常/],
    [200, '[{"id":"legacy"}]', /Go 服务/],
    [502, '{"error":{"message":"获取模型失败"}}', /获取模型失败/],
  ]) {
    response = new Response(body, { status });
    await assert.rejects(refresh, expected);
  }
  response = Response.json([]);
  assert.deepEqual(await refresh(), []);
  const rows = [{ id: "new", info: { types: ["image-generation"] } }];
  response = Response.json(rows);
  assert.deepEqual(await refresh(), rows);
});

test("token name can prefill a blank video editor without binding a model or overriding manual settings", () => {
  const current = { id: "sample", supported_endpoint_types: ["openai-video"] };
  const preset = (provider, listing) => ({
    provider,
    listing,
    model: {
      ...current,
      video_route: listing,
      video_profile: {
        provider,
        listing,
        model: current.id,
        protocol: { format: "json", duration: "seconds" },
      },
    },
  });
  const choices = [preset("Other", "22"), preset("PixStudio", "11")];
  const draft = videoPrefill(current, choices, " PixSTUDIO ");
  assert.equal(draft.listing, "11");
  draft.protocol.duration = "duration";
  assert.equal(choices[1].model.video_profile.protocol.duration, "seconds");
  assert.equal(current.video_route, undefined);
  assert.equal(videoPrefill(current, choices, "Pix"), undefined);
  assert.equal(videoPrefill(current, choices.slice(0, 1), "PixStudio"), undefined);
  assert.equal(
    videoPrefill(current, [...choices, preset("PixStudio", "33")], "PixStudio"),
    undefined,
  );
  for (const change of [
    { video_route: "off" },
    { video_route: "22" },
    { profile: { rules: [] } },
    { supported_endpoint_types: ["image-edit"] },
  ]) {
    assert.equal(videoPrefill({ ...current, ...change }, choices, "PixStudio"), undefined);
  }
});

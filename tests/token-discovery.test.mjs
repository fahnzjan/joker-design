import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeDiscovery,
  discardDiscovery,
  untouched,
} from "../admin/src/views/mira/tokens/discovery.ts";
import { ruleIssues } from "../admin/src/views/mira/tokens/rule-issues.ts";

const seed = {
  id: "seedream-5-5",
  supported_endpoint_types: ["image-generation"],
  profile: {
    provider: "PixStudio",
    size_mode: "pixstudio-seedream",
    rules: [{ kind: "generation", tier: "1.5K", resolution: "1.5K" }],
  },
};
const video = { id: "minimax-h3", supported_endpoint_types: ["openai-video"], video_route: "6225" };
const pending = {
  id: video.id,
  suggestions: [{ provider: "PixStudio", listing: "6225", model: video }],
};

test("new channel preselects ready models, never serializes suggestions", () => {
  const result = mergeDiscovery([], [], [seed, pending, { id: "other" }], new Map(), true);
  assert.deepEqual(result.selected, [seed.id]);
  assert.deepEqual(result.choices, [seed, { id: video.id }, { id: "other" }]);
  assert.deepEqual(ruleIssues(result.choices[0]), [""]);
  assert.equal(result.drafts.get(video.id).suggestions.length, 1);
  assert.equal(JSON.stringify(result.choices).includes("suggestions"), false);
});

test("existing profiles, off switches, deselections and unrelated models survive refresh", () => {
  const empty = { id: seed.id, profile: { provider: "", rules: [] } };
  const off = { id: video.id, video_route: "off" };
  const custom = { ...seed, id: "custom" };
  const initial = [empty, off, custom];
  const result = mergeDiscovery(
    initial,
    [off.id],
    [seed, video, { id: "custom" }, { ...seed, id: "new" }],
    new Map(),
    false,
  );
  assert.deepEqual(result.choices.slice(0, 3), initial);
  assert.deepEqual(result.selected, [off.id]);
  assert.equal(result.drafts.size, 1);
  const again = mergeDiscovery(
    result.choices,
    [],
    [seed, video, { ...seed, id: "new" }],
    result.drafts,
    true,
  );
  assert.deepEqual(again.selected, []);
});

test("existing channel fills missing capability without expanding endpoint scope", () => {
  const initial = [{ id: seed.id }, { id: video.id, supported_endpoint_types: ["image-edit"] }];
  const result = mergeDiscovery(initial, [seed.id], [seed, video], new Map(), false);
  assert.deepEqual(result.selected, [seed.id]);
  assert.deepEqual(result.choices, [seed, initial[1]]);
  assert.deepEqual(
    discardDiscovery(result.choices, result.selected, result.drafts).choices,
    initial,
  );
});

test("changing token drops generated models and restores previous choices, keeps manual edits", () => {
  const initial = [{ id: "manual" }];
  const first = mergeDiscovery(
    initial,
    ["manual"],
    [structuredClone(seed), video, pendingForImage()],
    new Map(),
    true,
  );
  first.choices[1].profile.provider = "edited";
  assert.equal(untouched(first.drafts.get(seed.id), first.choices[1]), false);
  const clean = discardDiscovery(first.choices, first.selected, first.drafts);
  assert.deepEqual(
    clean.choices.map((m) => m.id),
    ["manual", seed.id],
  );
  assert.deepEqual(clean.selected, ["manual", seed.id]);
  assert.equal(clean.choices[1].profile.provider, "edited");
});

function pendingForImage() {
  const id = "gemini-nano-banana-3";
  return {
    id,
    profile: { provider: "", rules: [{ kind: "generation", use_default: true }] },
    suggestions: [
      {
        provider: "PixStudio",
        listing: "30616",
        model: {
          id,
          profile: {
            provider: "PixStudio",
            size_mode: "pixstudio-quality",
            rules: [{ kind: "generation", tier: "2K", quality: "medium" }],
          },
        },
      },
    ],
  };
}

test("ambiguous merchant requires confirmation, refresh removes stale automatic choices", () => {
  const item = pendingForImage();
  const first = mergeDiscovery([], [], [item, seed, video], new Map(), true);
  assert.deepEqual(first.selected, [seed.id, video.id]);
  const preset = first.drafts.get(item.id).suggestions[0];
  assert.deepEqual(ruleIssues(preset.model), [""]);
  const next = mergeDiscovery(first.choices, first.selected, [item, video], first.drafts, true);
  assert.deepEqual(next.selected, [video.id]);
  assert.deepEqual(
    next.choices.map((m) => m.id),
    [item.id, video.id],
  );
});

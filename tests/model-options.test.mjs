import assert from "node:assert/strict";
import test from "node:test";
import { numberOptions, nearestOption, parseModels, selectDraft } from "../app/models.ts";
import { initial } from "../app/workflow.ts";
import { protocolIssue } from "../admin/src/views/mira/tokens/rule-issues.ts";

test("model options support sparse lists, stepped ranges and smaller ties", () => {
  const durations = numberOptions([10, 5], 60);
  assert.deepEqual(durations, [5, 10]);
  assert.equal(nearestOption(durations, 5), 5);
  assert.equal(nearestOption(durations, 8), 10);
  assert.equal(nearestOption(durations, 16), 10);
  const range = numberOptions({ min: 2, max: 15, step: 4 }, 60);
  assert.deepEqual(range, [2, 6, 10, 14]);
  assert.equal(nearestOption(range, 8), 6);
  assert.equal(nearestOption(range, 1), 2);
});

test("switching image models preserves a supported batch and corrects an unavailable batch", () => {
  const models = parseModels({
    data: [[1, 3, 5, 7], { min: 2, max: 8, step: 2 }, [4, 6], undefined].map((counts, i) => ({
      id: "model-" + i,
      variant: String(i).repeat(32),
      counts,
      options: [{ code: "a".repeat(32), use_default: true, edit: false }],
    })),
  });
  const choose = (index, draft) =>
    selectDraft(models, { ...draft, model: models[index].id, variant: models[index].variant });
  const first = choose(0, { ...initial, count: 7 });
  const second = choose(1, first);
  assert.equal(first.count, 7);
  assert.equal(second.count, 6);
  assert.equal(choose(2, second).count, 6);
  assert.equal(choose(0, second).count, 5);
  assert.deepEqual(models[3].counts, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("invalid declarations cannot silently expand into a full set of options", () => {
  for (const counts of [
    [],
    [0],
    [2, 2],
    [1.5],
    [9],
    { min: 2, max: 8, step: 0 },
    { min: 4, max: 2, step: 1 },
  ]) {
    assert.deepEqual(numberOptions(counts, 8), []);
    assert.match(protocolIssue({ profile: { counts } }), /张数/);
  }
  const video = { provider: "test", listing: "1", ratios: ["1:1"], resolutions: ["480p"] };
  for (const durations of [[5, 10], { min: 2, max: 30, step: 3 }])
    assert.equal(protocolIssue({ video_route: "1", video_profile: { ...video, durations } }), "");
  assert.match(
    protocolIssue({ video_route: "1", video_profile: { ...video, durations: [61] } }),
    /时长/,
  );
});

test("video defaults must be selectable for the stored model", () => {
  const check = (patch) =>
    protocolIssue({
      video_route: "1",
      video_profile: {
        listing: "1",
        provider: "test",
        resolutions: ["480p", "768p"],
        ratios: ["16:9", "9:16"],
        durations: { min: 2, max: 15, step: 4 },
        defaultSeconds: 10,
        defaultResolution: "768p",
        defaultRatio: "9:16",
        ...patch,
      },
    });
  assert.equal(check({}), "");
  assert.equal(check({ durations: [5, 10] }), "");
  assert.match(check({ defaultSeconds: 15 }), /默认时长/);
  assert.match(check({ durations: [5, 15] }), /默认时长/);
  assert.match(check({ defaultResolution: "720p" }), /默认分辨率/);
  assert.match(check({ defaultRatio: "1:1" }), /默认画幅/);
});

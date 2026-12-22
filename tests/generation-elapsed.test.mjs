import assert from "node:assert/strict";
import test from "node:test";
import { generationElapsed } from "../admin/src/views/mira/generations/elapsed.ts";

const row = {
  kind: "generation",
  created_at: "2026-12-20T20:33:28+11:00",
  updated_at: "2026-12-20T09:38:27.440Z",
  status: "completed",
};
const refreshedAt = Date.parse(row.created_at) + 3788000;

test("platform timing excludes delayed polls, downloads, and clip length", () => {
  const video = { ...row, kind: "video", seconds: 5, receipt: { elapsed_ms: 400 } };
  assert.equal(
    generationElapsed({ ...video, provider_elapsed_seconds: 291 }, refreshedAt),
    "4分51秒",
  );
  assert.equal(
    generationElapsed({ ...video, provider_elapsed_seconds: 127 }, refreshedAt),
    "2分7秒",
  );
  assert.equal(generationElapsed({ ...video, provider_elapsed_seconds: 0 }, refreshedAt), "0 秒");
  assert.equal(generationElapsed(video, refreshedAt), "—");
  assert.equal(generationElapsed({ ...video, provider_elapsed_seconds: -1 }, refreshedAt), "—");
  assert.equal(generationElapsed({ ...row, provider_elapsed_seconds: 12 }, refreshedAt), "12 秒");
});

test("images without platform timing retain the local elapsed time", () => {
  assert.equal(generationElapsed({ ...row, status: "failed" }, refreshedAt), "4分59秒");
  assert.equal(
    generationElapsed({ ...row, updated_at: "2026-12-20T09:33:28.999Z" }, refreshedAt),
    "<1 秒",
  );
  assert.equal(
    generationElapsed({ ...row, updated_at: "2026-12-20T09:33:51Z" }, refreshedAt),
    "23 秒",
  );
});

test("active tasks use the refresh time and unconfirmed tasks have no total", () => {
  for (const status of ["pending", "processing"]) {
    assert.equal(generationElapsed({ ...row, status }, refreshedAt), "1小时3分8秒");
  }
  for (const change of [
    { status: "unknown" },
    { updated_at: "" },
    { created_at: "invalid" },
    { created_at: "0001-01-01T00:00:00Z" },
    { updated_at: "2026-12-19T00:00:00Z" },
  ]) {
    assert.equal(generationElapsed({ ...row, ...change }, refreshedAt), "—");
  }
});

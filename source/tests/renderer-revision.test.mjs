import assert from "node:assert/strict";
import test from "node:test";
import {
  isCurrentRendererRevision,
  shouldMountRenderer,
} from "../src/renderer/src/components/canvas/renderer-revision.ts";

test("each available renderer mounts for its own outfit revision", () => {
  for (const mode of ["rinne", "rinne-spirit", "live2d"]) {
    assert.equal(shouldMountRenderer(mode, 4, 4), true);
  }
});

test("a pending revision unmounts MP and keeps Live2D mounted", () => {
  assert.equal(shouldMountRenderer("rinne", 4, 5), false);
  assert.equal(shouldMountRenderer("rinne-spirit", 4, 5), false);
  assert.equal(shouldMountRenderer("live2d", 4, 5), true);
});

test("a late fatal error from an old player cannot trigger Live2D fallback", () => {
  assert.equal(isCurrentRendererRevision(4, 5), false);
});

test("the current player's fatal error is eligible for Live2D fallback", () => {
  assert.equal(isCurrentRendererRevision(5, 5), true);
});

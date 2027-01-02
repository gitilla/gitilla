import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultZoom,
  readZoom,
  setAppliedZoom,
  stepZoom,
  toWindowPoint,
  zoomLevels,
  zoomShortcut,
} from "./zoom.ts";

test("saved zoom is restored only when it is a known level", () => {
  assert.equal(readZoom("1.25"), 1.25);
  assert.equal(readZoom(null), defaultZoom);
  assert.equal(readZoom("1.3"), defaultZoom);
  assert.equal(readZoom("abc"), defaultZoom);
  assert.equal(readZoom(""), defaultZoom);
});

test("zoom steps through the levels and stops at the ends", () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(zoomLevels.at(-1), 1), zoomLevels.at(-1));
  assert.equal(stepZoom(zoomLevels[0], -1), zoomLevels[0]);
  assert.equal(stepZoom(1.2, 1), 1.25);
});

test("zoom shortcuts use Cmd on macOS and Ctrl elsewhere", () => {
  const key = (key, extra = {}) => ({
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...extra,
  });
  assert.equal(zoomShortcut(key("+", { metaKey: true }), true), 1);
  assert.equal(zoomShortcut(key("=", { metaKey: true }), true), 1);
  assert.equal(zoomShortcut(key("-", { metaKey: true }), true), -1);
  assert.equal(zoomShortcut(key("0", { metaKey: true }), true), 0);
  assert.equal(zoomShortcut(key("+", { ctrlKey: true }), true), null);
  assert.equal(zoomShortcut(key("+", { ctrlKey: true }), false), 1);
  assert.equal(zoomShortcut(key("-", { code: "NumpadSubtract", ctrlKey: true }), false), -1);
  assert.equal(zoomShortcut(key("+", { ctrlKey: true, altKey: true }), false), null);
  assert.equal(zoomShortcut(key("1", { ctrlKey: true }), false), null);
});

test("native menu points follow the applied zoom", () => {
  setAppliedZoom(1.5);
  assert.deepEqual(toWindowPoint(100, 40), [150, 60]);
  setAppliedZoom(1);
  assert.deepEqual(toWindowPoint(100, 40), [100, 40]);
});

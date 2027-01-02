import test from "node:test";
import assert from "node:assert/strict";
import {
  readRepositoryLayout,
  defaultRepositoryLayout,
  proportionalSplit,
} from "./repositoryLayout.ts";

test("layout restores panel sizes, views and open sections through a storage round trip", () => {
  const saved = {
    ...defaultRepositoryLayout,
    fileHistorySize: 38,
    terminalSize: 55,
    historySize: 66,
    repositorySize: 24,
    detailsSize: 36,
    composerSize: 55,
    listSplit: 64,
    sidebarOpen: false,
    refTree: false,
    tagsDescending: true,
    authorPhotos: false,
    diffMode: "inline",
    sections: { "refs:local": false, "files:staged": false, "folders:unstaged/src": true },
  };
  assert.deepEqual(readRepositoryLayout(JSON.stringify(saved)), saved);
  assert.deepEqual(readRepositoryLayout(null), defaultRepositoryLayout);
});

test("invalid layout values are bounded and older sidebar preferences migrate without overriding newer choices", () => {
  const layout = readRepositoryLayout(
    JSON.stringify({
      historySize: 500,
      repositorySize: -10,
      detailsSize: null,
      composerSize: "60",
      listSplit: 0,
      diffMode: "unknown",
      sections: { collapsed: false, invalid: "false", opened: true },
    }),
  );
  assert.equal(layout.historySize, 80);
  assert.equal(layout.repositorySize, 12);
  assert.equal(layout.detailsSize, 28);
  assert.equal(layout.composerSize, 42);
  assert.equal(layout.listSplit, 20);
  assert.equal(readRepositoryLayout('{"split":64}').listSplit, null);
  assert.deepEqual(layout.sections, { collapsed: false, opened: true });
  assert.equal(readRepositoryLayout("{").historySize, 52);
  assert.equal(readRepositoryLayout(null, "hidden").sidebarOpen, false);
  assert.equal(readRepositoryLayout(null, null, false).sidebarOpen, false);
  assert.equal(readRepositoryLayout('{"sidebarOpen":true}', "hidden").sidebarOpen, true);
});

test("terminal height restores safely and stays within usable panel bounds", () => {
  assert.equal(readRepositoryLayout('{"terminalSize":95}').terminalSize, 80);
  assert.equal(readRepositoryLayout('{"terminalSize":-1}').terminalSize, 20);
  assert.equal(readRepositoryLayout('{"terminalSize":"bad"}').terminalSize, 35);
});

test("file history width restores safely within usable panel bounds", () => {
  assert.equal(readRepositoryLayout('{"fileHistorySize":95}').fileHistorySize, 45);
  assert.equal(readRepositoryLayout('{"fileHistorySize":-1}').fileHistorySize, 20);
  assert.equal(readRepositoryLayout('{"fileHistorySize":"bad"}').fileHistorySize, 30);
});

test("issues list width restores safely within usable panel bounds", () => {
  assert.equal(readRepositoryLayout('{"issuesListSize":95}').issuesListSize, 50);
  assert.equal(readRepositoryLayout('{"issuesListSize":5}').issuesListSize, 22);
  assert.equal(readRepositoryLayout('{"issuesListSize":"bad"}').issuesListSize, 30);
});

test("the change lists split by file count within 25-75% until the divider is dragged", () => {
  assert.equal(proportionalSplit(3, 3), 50);
  assert.equal(proportionalSplit(203, 3), 75);
  assert.equal(proportionalSplit(1, 9), 25);
  assert.equal(Math.round(proportionalSplit(6, 4)), 55);
  assert.equal(Math.round(proportionalSplit(4, 2)), 59);
  assert.equal(proportionalSplit(0, 0), 50);
  assert.equal(defaultRepositoryLayout.listSplit, null);
});

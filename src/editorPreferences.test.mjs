import test from "node:test";
import assert from "node:assert/strict";
import {
  codeFontStack,
  codeStyleProperties,
  defaultEditorPreferences,
  readEditorPreferences,
  stepCodeFontSize,
} from "./editorPreferences.ts";

test("saved editor preferences keep only known values", () => {
  assert.deepEqual(readEditorPreferences(null), defaultEditorPreferences);
  assert.deepEqual(readEditorPreferences('{"syntaxHighlighting":false,"lineNumbers":true}'), {
    ...defaultEditorPreferences,
    syntaxHighlighting: false,
  });
  assert.deepEqual(
    readEditorPreferences('{"fontFamily":"Menlo","fontSize":14,"tabWidth":2,"wordWrap":true}'),
    { ...defaultEditorPreferences, fontFamily: "Menlo", fontSize: 14, tabWidth: 2, wordWrap: true },
  );
  assert.deepEqual(
    readEditorPreferences(
      '{"fontFamily":"Comic Sans","fontSize":13.5,"tabWidth":3,"wordWrap":"yes"}',
    ),
    defaultEditorPreferences,
  );
  assert.deepEqual(readEditorPreferences("not json"), defaultEditorPreferences);
});

test("word wrap is on by default but a saved choice wins", () => {
  assert.equal(readEditorPreferences(null).wordWrap, true);
  assert.equal(readEditorPreferences('{"fontSize":14}').wordWrap, true);
  assert.equal(readEditorPreferences('{"wordWrap":false}').wordWrap, false);
});

test("font size steps through the sizes and stops at the ends", () => {
  assert.equal(stepCodeFontSize(12, 1), 13);
  assert.equal(stepCodeFontSize(12, -1), 11);
  assert.equal(stepCodeFontSize(10, -1), 10);
  assert.equal(stepCodeFontSize(20, 1), 20);
  assert.equal(stepCodeFontSize(16, 1), 18);
});

test("code style properties describe the chosen font, size, tab width and wrapping", () => {
  assert.equal(codeFontStack("system"), 'ui-monospace, "SF Mono", Menlo, monospace');
  assert.match(codeFontStack("Fira Code"), /^"Fira Code", /);
  assert.deepEqual(
    codeStyleProperties({ ...defaultEditorPreferences, fontSize: 14, tabWidth: 8, wordWrap: true }),
    {
      "--code-font": codeFontStack("JetBrains Mono"),
      "--code-size": "14px",
      "--code-tab": "8",
      "--code-wrap": "pre-wrap",
    },
  );
});

test("split connectors can be disabled independently of wrapping", () => {
  assert.equal(readEditorPreferences(null).splitConnectors, true);
  assert.deepEqual(readEditorPreferences('{"splitConnectors":false}'), {
    ...defaultEditorPreferences,
    splitConnectors: false,
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { matchesSearch, searchRanges } from "./settingsSearch.ts";

test("settings search needs every word and ignores case and accents", () => {
  assert(matchesSearch("grafo", ["Grafo compatto", "Righe più basse"]));
  assert(matchesSearch("densita righe", ["Grafo compatto", "Densità righe"]));
  assert(matchesSearch("  ZOOM  ", ["Zoom"]));
  assert(!matchesSearch("grafo tema", ["Grafo compatto"]));
  assert(matchesSearch("", ["anything"]));
});

test("search ranges point at the original text and merge overlaps", () => {
  assert.deepEqual(searchRanges("Grafo compatto", "graf"), [[0, 4]]);
  assert.deepEqual(searchRanges("Densità", "sita"), [[3, 7]]);
  assert.deepEqual(searchRanges("Tab e azioni su una riga", "una riga"), [
    [16, 19],
    [20, 24],
  ]);
  assert.deepEqual(searchRanges("aaaa", "aa a"), [[0, 4]]);
  assert.deepEqual(searchRanges("Tema", "zoom"), []);
});

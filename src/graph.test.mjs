import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraph } from './graph.ts';

const node = (id, ...parents) => ({ id, parents });

test('linear ancestry stays in one lane and stops at the root', () => {
  const graph = layoutGraph([node('c', 'b'), node('b', 'a'), node('a')]);
  assert.equal(graph.lanes, 1);
  assert.deepEqual(graph.rows.map(row => row.lane), [0, 0, 0]);
  assert.deepEqual(graph.rows[0].parents.map(parent => parent.lane), [0]);
  assert.deepEqual(graph.rows[2].parents, []);
});

test('merge keeps both parents visible then joins shared ancestry', () => {
  const graph = layoutGraph([node('merge', 'a', 'b'), node('a', 'root'), node('b', 'root'), node('root')]);
  const mergeLines = graph.rows[0].parents;
  assert.equal(mergeLines.length, 2);
  assert.notEqual(mergeLines[0].lane, mergeLines[1].lane);
  assert.notEqual(graph.rows[1].lane, graph.rows[2].lane);
  const join = graph.rows[2].parents[0];
  assert.equal(join.lane, graph.rows[3].lane);
  assert.equal(graph.rows[3].incoming, true);
});

test('independent tips preserve active lanes and reuse closed ones', () => {
  const graph = layoutGraph([node('a', 'root'), node('b'), node('c', 'root'), node('root')]);
  assert.equal(graph.rows[1].lane, graph.rows[2].lane);
  assert.equal(graph.rows[1].incoming, false);
  assert.equal(graph.rows[2].incoming, false);
  assert.equal(graph.rows[3].lane, 0);
});

test('octopus merge reserves each distinct parent and continues past page boundary', () => {
  const graph = layoutGraph([node('merge', 'a', 'b', 'c')]);
  assert.equal(graph.lanes, 3);
  assert.equal(new Set(graph.rows[0].parents.map(parent => parent.lane)).size, 3);
  assert.equal(graph.rows[0].incoming, false);
});

test('WIP attaches to HEAD even when another branch tip is shown before HEAD', () => {
  const graph = layoutGraph([node('wip', 'head'), node('other', 'base'), node('head', 'base'), node('base')]);
  assert.equal(graph.rows[0].lane, graph.rows[2].lane);
  assert.notEqual(graph.rows[1].lane, graph.rows[2].lane);
  assert.equal(graph.rows[0].parents[0].lane, graph.rows[2].lane);
});

test('empty graph has no synthetic commits', () => {
  assert.deepEqual(layoutGraph([]), { rows: [], lanes: 1 });
});

test('2000 independent tips keep edge storage proportional to parent count', () => {
  const nodes = Array.from({length: 2000}, (_, index) => node(`tip-${index}`, `parent-${index}`));
  const graph = layoutGraph(nodes);
  assert.equal(graph.lanes, 2000);
  assert.equal(graph.rows.reduce((count, row) => count + row.parents.length, 0), 2000);
});

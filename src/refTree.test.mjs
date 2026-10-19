import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRefTree } from './refTree.ts';
const ref = (name) => ({ name });

test('branches are grouped by their slash segments and keep their order', () => {
  const root = buildRefTree([ref('feat/settings-layout'), ref('main'), ref('feat/ui/sidebar'), ref('fix/history')]);
  assert.deepEqual(root.leaves.map((leaf) => leaf.label), ['main']);
  assert.deepEqual(root.folders.map(([name]) => name), ['feat', 'fix']);
  const feat = root.folders[0][1];
  assert.deepEqual(feat.leaves.map((leaf) => leaf.ref.name), ['feat/settings-layout']);
  assert.equal(feat.folders[0][0], 'ui');
  assert.equal(feat.folders[0][1].leaves[0].label, 'sidebar');
});

test('remote branches sit under their remote', () => {
  const root = buildRefTree([ref('origin/HEAD'), ref('origin/main'), ref('upstream/main')]);
  assert.deepEqual(root.leaves, []);
  assert.deepEqual(root.folders.map(([name, node]) => [name, node.leaves.map((leaf) => leaf.label)]), [['origin', ['HEAD', 'main']], ['upstream', ['main']]]);
});

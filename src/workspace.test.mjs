import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());

// Load the actual TSX components with the project's existing Vite transformer.
test('unavailable actions expose a disabled button and a focusable WIP trigger', async () => {
  const { WipButton } = await server.ssrLoadModule('/src/WorkspaceControls.tsx');
  const html = renderToStaticMarkup(createElement(WipButton, { label: 'Fetch', icon: 'refresh-cw' }));
  assert.match(html, /tabindex="0" title="WIP" aria-label="Fetch"/);
  assert.match(html, /<button[^>]*disabled=""/);
  assert.match(html, /#refresh-cw/);
});

test('workspace keeps history and an empty diff visible before selecting a file', async () => {
  const { default: RepositoryWorkspace } = await server.ssrLoadModule('/src/RepositoryWorkspace.tsx');
  const html = renderToStaticMarkup(createElement(RepositoryWorkspace, {
    repositoryPath: '/example/project', repositoryName: 'project', initialBranch: 'main', gitDir: '/example/project/.git', bare: false,
    refreshRevision: 0, onRefresh() {}, onOpen() {},
  }));
  assert.match(html, /class="workspace-history"/);
  assert.doesNotMatch(html, /class="workspace-history" hidden/);
  assert.match(html, /class="diff-panel"/);
  assert.match(html, /Seleziona un file/);
  assert.match(html, /Commit to main/);
  assert.match(html, /class="push-trigger" aria-label="Push"/);
  assert.doesNotMatch(html, /title="WIP" aria-label="Push"/);
  assert.match(html, /aria-label="Destinazione push"/);
  assert.doesNotMatch(html, /push-dialog/);
});

test('direct push requires a configured destination on the selected remote', async () => {
  const { configuredDestination } = await server.ssrLoadModule('/src/PushButton.tsx');
  const info = { branch: 'main', remotes: ['origin', 'backup'], defaultRemote: 'origin', upstreamRemote: 'origin', upstreamBranch: 'release' };
  assert.deepEqual(configuredDestination(info), { remote: 'origin', branch: 'release' });
  for (const changes of [{ upstreamRemote: null }, { upstreamBranch: null }, { defaultRemote: 'backup' }, { remotes: [] }]) {
    assert.equal(configuredDestination({ ...info, ...changes }), null);
  }
});

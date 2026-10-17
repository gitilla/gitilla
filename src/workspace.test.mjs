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
  assert.match(html, /class="pull-trigger" aria-label="Pull"/);
  assert.match(html, /aria-label="Opzioni pull" aria-haspopup="menu"/);
  assert.doesNotMatch(html, /title="WIP" aria-label="Pull"/);
  assert.doesNotMatch(html, /title="WIP" aria-label="Push"/);
  assert.match(html, /aria-label="Destinazione push"/);
  assert.doesNotMatch(html, /push-dialog/);
});

test('pull menu separates executing a mode from changing the default', async () => {
  const { PullMenu, readPullMode, pullModes } = await server.ssrLoadModule('/src/PullButton.tsx');
  assert.deepEqual(pullModes.map(mode => mode.id), ['merge', 'ff-only', 'rebase']);
  for (const mode of pullModes) assert.equal(readPullMode(mode.id), mode.id);
  for (const value of [null, '', 'invalid', 'fetch']) assert.equal(readPullMode(value), 'merge');
  const actions = [], defaults = [];
  const props = { mode: 'ff-only', disabled: false, onPull: mode => actions.push(mode), onDefault: mode => defaults.push(mode) };
  const html = renderToStaticMarkup(createElement(PullMenu, props));
  assert.match(html, /Pull \(fast-forward if possible\)/);
  assert.match(html, /Pull \(fast-forward only\)/);
  assert.match(html, /Pull \(rebase\)/);
  assert.match(html, /Imposta Pull \(fast-forward only\) come predefinito \(attuale\)/);
  assert.match(html, /disabled="" title="WIP · GK-083"/);
  const buttons = [];
  function visit(element) {
    if (!element || typeof element !== 'object') return;
    if (Array.isArray(element)) { element.forEach(visit); return; }
    if (element.type === 'button') buttons.push(element.props);
    visit(element.props?.children);
  }
  visit(PullMenu(props));
  buttons.find(button => button['aria-label']?.includes('rebase')).onClick();
  assert.deepEqual(defaults, ['rebase']);
  assert.deepEqual(actions, []);
  buttons.find(button => button.title?.startsWith('Aggiorna soltanto')).onClick();
  assert.deepEqual(actions, ['ff-only']);
  const disabled = renderToStaticMarkup(createElement(PullMenu, { ...props, disabled: true }));
  assert.equal((disabled.match(/disabled=""/g) ?? []).length, 7);
});

test('direct push requires a configured destination on the selected remote', async () => {
  const { configuredDestination } = await server.ssrLoadModule('/src/PushButton.tsx');
  const info = { branch: 'main', remotes: ['origin', 'backup'], defaultRemote: 'origin', upstreamRemote: 'origin', upstreamBranch: 'release' };
  assert.deepEqual(configuredDestination(info), { remote: 'origin', branch: 'release' });
  for (const changes of [{ upstreamRemote: null }, { upstreamBranch: null }, { defaultRemote: 'backup' }, { remotes: [] }]) {
    assert.equal(configuredDestination({ ...info, ...changes }), null);
  }
});

test('commit details show historical metadata, escaped message and read-only file actions', async () => {
  const { CommitDetailsContent } = await server.ssrLoadModule('/src/CommitDetailsPanel.tsx');
  const sha = 'a'.repeat(40), parent = 'b'.repeat(40);
  const details = { id: sha, parents: [parent, 'c'.repeat(40)], subject: 'Titolo storico', message: 'Titolo storico\n\nDescrizione <script>alert(1)</script>', author: 'Autore storico', authorEmail: 'autore@example.test', timestamp: 1780000000, committer: 'Autore storico', committerEmail: 'autore@example.test', committerTimestamp: 1780000000, files: [{ path: 'nuovo è.ts', originalPath: 'vecchio.ts', status: 'renamed', indexStatus: ' ', worktreeStatus: ' ' }] };
  const html = renderToStaticMarkup(createElement(CommitDetailsContent, { details, selectedPath: 'nuovo è.ts', onFile() {} }));
  assert.match(html, /Autore storico/);
  assert.match(html, /autore@example.test/);
  assert.match(html, new RegExp(sha));
  assert.match(html, new RegExp(parent));
  assert.match(html, /primo genitore/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal((html.match(/Titolo storico/g) ?? []).length, 1);
  assert.match(html, /da vecchio.ts/);
  assert.match(html, /data-file-group="commit" aria-pressed="true"/);
  assert.doesNotMatch(html, /file-stage-action|Stage all|Commit to/);
  const empty = renderToStaticMarkup(createElement(CommitDetailsContent, { details: { ...details, parents: [], files: [] }, selectedPath: null, onFile() {} }));
  assert.match(empty, /Commit iniziale/);
  assert.match(empty, /non modifica file/);
});

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, readdirSync } from 'node:fs';

const server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());

test('clone destination name handles HTTPS, SSH, local paths and suffixes', async () => {
  const { cloneName } = await server.ssrLoadModule('/src/CloneForm.tsx');
  for (const url of ['https://example.test/team/project.git', 'git@example.test:team/project.git', 'ssh://git@example.test/team/project.git', '/tmp/project.git/', 'https://example.test/project.git?token=opaque']) {
    assert.equal(cloneName(url), 'project');
  }
  assert.equal(cloneName(''), '');
});

// Load the actual TSX components with the project's existing Vite transformer.
test('unavailable actions expose a disabled button and a focusable WIP trigger', async () => {
  const { WipButton } = await server.ssrLoadModule('/src/WorkspaceControls.tsx');
  const html = renderToStaticMarkup(createElement(WipButton, { label: 'Fetch', icon: 'refresh-cw' }));
  assert.match(html, /tabindex="0" title="In sviluppo" aria-label="Fetch"/);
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
  assert.match(html, /Commit su main/);
  assert.match(html, /class="push-trigger" aria-label="Push"/);
  assert.match(html, /class="pull-trigger" aria-label="Pull"/);
  assert.match(html, /aria-label="Opzioni pull" aria-haspopup="menu"/);
  assert.doesNotMatch(html, /title="WIP" aria-label="Pull"/);
  assert.doesNotMatch(html, /title="WIP" aria-label="Push"/);
  assert.match(html, /aria-label="Destinazione push"/);
  assert.doesNotMatch(html, /push-dialog/);
});

test('pull menu exposes localized actions and distinct default controls', async () => {
  const { PullMenu, readPullMode, pullModes } = await server.ssrLoadModule('/src/PullButton.tsx');
  assert.deepEqual(pullModes.map(mode => mode.id), ['merge', 'ff-only', 'rebase']);
  for (const mode of pullModes) assert.equal(readPullMode(mode.id), mode.id);
  for (const value of [null, '', 'invalid', 'fetch']) assert.equal(readPullMode(value), 'merge');
  const actions = [], defaults = [];
  const props = { mode: 'ff-only', disabled: false, onPull: mode => actions.push(mode), onDefault: mode => defaults.push(mode) };
  const html = renderToStaticMarkup(createElement(PullMenu, props));
  assert.match(html, /Pull \(fast-forward se possibile\)/);
  assert.match(html, /Pull \(solo fast-forward\)/);
  assert.match(html, /Pull \(rebase\)/);
  assert.match(html, /Imposta Pull \(solo fast-forward\) come predefinito \(attuale\)/);
  assert.match(html, /disabled="" title="In sviluppo · GK-083"/);
  assert.equal((html.match(/class="pull-default"/g) ?? []).length, 3);
  assert.equal((html.match(/class="pull-default-dot checked"/g) ?? []).length, 1);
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

test('Italian and English catalogs cover UI keys with matching placeholders', async () => {
  const { catalogs, translate, resolveLanguage } = await server.ssrLoadModule('/src/i18n.tsx');
  assert.deepEqual(Object.keys(catalogs.it).sort(), Object.keys(catalogs.en).sort());
  for (const key of Object.keys(catalogs.it)) {
    for (const language of ['it', 'en']) {
      assert.equal(typeof catalogs[language][key], 'string');
      assert(catalogs[language][key].length > 0, key);
      assert.deepEqual([...catalogs[language][key].matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(), [...key.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(), key);
    }
  }
  for (const file of readdirSync(new URL('.', import.meta.url)).filter(name => name.endsWith('.tsx') && name !== 'i18n.tsx')) {
    for (const match of readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/\bt\(("(?:[^"\\]|\\.)*")/g)) {
      const key = JSON.parse(match[1]);
      assert(Object.hasOwn(catalogs.it, key), `${file}: missing translation: ${key}`);
    }
  }
  assert.equal(translate('en', 'Commit {count} staged files', { count: 3 }), 'Commit 3 staged files');
  assert.equal(translate('it', 'Commit {count} staged files', { count: 3 }), 'Commit di 3 file in stage');
  assert.equal(translate('en', 'unknown message'), 'unknown message');
  assert.equal(translate('en', '__proto__'), '__proto__');
  assert.equal(resolveLanguage('it', 'en-US'), 'it');
  assert.equal(resolveLanguage('en', 'it-IT'), 'en');
  assert.equal(resolveLanguage(null, 'en-GB'), 'en');
  assert.equal(resolveLanguage('invalid', 'it-IT'), 'it');
  assert.equal(resolveLanguage(null, 'de-DE'), 'it');
});

test('application messages switch language without changing paths or Git diagnostics', async () => {
  const { localizeMessage } = await server.ssrLoadModule('/src/i18n.tsx');
  const diagnostic = 'fatal: Permission denied (publickey) <script>literal</script>';
  assert.equal(localizeMessage('en', `Impossibile preparare il pull: Il branch corrente è cambiato. Riapri Pull e riprova.`), 'Could not prepare pull: The current branch changed. Reopen Pull and try again.');
  assert.equal(localizeMessage('en', `Pull non riuscito da origin/feature/è.\n${diagnostic}`), `Pull failed from origin/feature/è.\n${diagnostic}`);
  assert.equal(localizeMessage('en', 'Il file non appartiene più all’elenco selezionato o è in conflitto: src/Apri è.ts'), 'The file is no longer in the selected list or has conflicts: src/Apri è.ts');
  assert.equal(localizeMessage('it', 'Commit created · abc123'), 'Commit creato · abc123');
  assert.equal(localizeMessage('en', diagnostic), diagnostic);
});

test('real screens render in either language and preserve repository content', async () => {
  const { I18nProvider } = await server.ssrLoadModule('/src/i18n.tsx');
  const { default: App } = await server.ssrLoadModule('/src/App.tsx');
  const { CommitDetailsContent } = await server.ssrLoadModule('/src/CommitDetailsPanel.tsx');
  const { PullMenu } = await server.ssrLoadModule('/src/PullButton.tsx');
  const render = (language, component, props = {}) => renderToStaticMarkup(createElement(I18nProvider, { initialLanguage: language }, createElement(component, props)));
  const italian = render('it', App), english = render('en', App);
  assert.match(italian, /Apri un repository locale/);
  assert.match(english, /Open a local repository/);
  assert.match(italian, /aria-label="Lingua"/);
  assert.match(english, /aria-label="Language"/);
  assert.match(english, /value="en"[^>]*selected=""/);
  const details = { id: 'a'.repeat(40), parents: [], subject: 'Apri un repository locale', message: 'Apri un repository locale\n\nContenuto utente <script>letterale</script>', author: 'Autore italiano', authorEmail: 'author@example.test', timestamp: 1780000000, committer: 'Autore italiano', committerEmail: 'author@example.test', committerTimestamp: 1780000000, files: [{ path: 'Seleziona un file.ts', originalPath: null, status: 'added', indexStatus: 'A', worktreeStatus: ' ' }] };
  const enDetails = render('en', CommitDetailsContent, { details, selectedPath: null, onFile() {} });
  assert.match(enDetails, /Initial commit/);
  assert.match(enDetails, /Files changed/);
  assert.match(enDetails, /May/);
  assert.match(enDetails, /Apri un repository locale/);
  assert.match(enDetails, /Seleziona un file.ts/);
  assert.match(enDetails, /&lt;script&gt;letterale&lt;\/script&gt;/);
  assert.match(render('it', CommitDetailsContent, { details, selectedPath: null, onFile() {} }), /maggio/);
  const enMenu = render('en', PullMenu, { mode: 'ff-only', disabled: false, onPull() {}, onDefault() {} });
  assert.match(enMenu, /Pull \(fast-forward if possible\)/);
  assert.match(enMenu, /Set Pull \(fast-forward only\) as default \(current\)/);
});

test('saved language takes precedence and unavailable storage does not prevent rendering', async () => {
  const { I18nProvider, LanguageSelector, resolveLanguage } = await server.ssrLoadModule('/src/i18n.tsx');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem(key) { assert.equal(key, 'gitilla.language'); return 'en'; } } });
    const render = () => renderToStaticMarkup(createElement(I18nProvider, null, createElement(LanguageSelector)));
    assert.match(render(), /value="en"[^>]*selected=""/);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('storage denied'); } });
    assert.match(render(), new RegExp(`value="${resolveLanguage(null, navigator.language)}"[^>]*selected=""`));
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

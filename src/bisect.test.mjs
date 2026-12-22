import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());

const renderBar = async (state, language = 'en') => {
  const { CommitOperationProgress } = await server.ssrLoadModule('/src/CommitOperationControls.tsx');
  const { I18nProvider } = await server.ssrLoadModule('/src/i18n.tsx');
  return renderToStaticMarkup(createElement(I18nProvider, { initialLanguage: language }, createElement(CommitOperationProgress, { state, busy: false, changesShown: false, onAction() {}, onWorktree() {} })));
};

test('the bisect bar has its title and Stop bisect, and no Continue, Skip, Abort or conflict text', async () => {
  const state = { kind: 'bisect', active: true, conflicts: 2, detail: '', leftover: [] };
  for (const [language, title, stop, hint] of [
    ['en', 'Bisect in progress', 'Stop bisect', 'git bisect good'],
    ['it', 'Bisect in corso', 'Interrompi bisect', 'git bisect good'],
  ]) {
    const html = await renderBar(state, language);
    assert.match(html, new RegExp(title));
    assert.match(html, new RegExp(`>${stop}<`));
    assert.match(html, new RegExp(hint));
    assert.match(html, language === 'en' ? />Show changes</ : />Mostra modifiche</);
    assert.doesNotMatch(html, language === 'en' ? />Continue</ : />Continua</);
    assert.doesNotMatch(html, language === 'en' ? /Skip commit/ : /Salta commit/);
    assert.doesNotMatch(html, /Abort|Annulla cherry-pick|Annulla revert|Annulla rebase|Abort merge|Annulla merge/);
    assert.doesNotMatch(html, /conflict|conflitt|is-conflicted|progressbar/i);
  }
});

test('merge, rebase, revert and cherry-pick bars keep their titles and actions', async () => {
  const bars = [
    ['merge', 'Merge in progress', 'Abort merge', false],
    ['rebase', 'Rebase in progress', 'Abort rebase', true],
    ['revert', 'Revert in progress', 'Abort revert', true],
    ['cherry-pick', 'Cherry-pick in progress', 'Abort cherry-pick', true],
  ];
  for (const [kind, title, abort, skip] of bars) {
    const html = await renderBar({ kind, active: true, conflicts: 0, detail: '' });
    assert.match(html, new RegExp(title));
    assert.match(html, />Continue</);
    assert.match(html, new RegExp(abort));
    if (skip) assert.match(html, /Skip commit/);
    else assert.doesNotMatch(html, /Skip commit/);
    assert.doesNotMatch(html, /Stop bisect|Bisect in progress/);
  }
});

test('a bisect does not block terminal, stash, tags or worktrees, and the other operations do', async () => {
  const { operationBlocksTools } = await server.ssrLoadModule('/src/CommitOperationControls.tsx');
  assert.equal(operationBlocksTools({ kind: 'bisect', active: true }), false);
  for (const kind of ['merge', 'rebase', 'revert', 'cherry-pick']) {
    assert.equal(operationBlocksTools({ kind, active: true }), true);
  }
  assert.equal(operationBlocksTools({ kind: null, active: false }), false);
  const { StashList } = await server.ssrLoadModule('/src/StashControls.tsx');
  const { I18nProvider } = await server.ssrLoadModule('/src/i18n.tsx');
  const stash = renderToStaticMarkup(createElement(I18nProvider, { initialLanguage: 'en' }, createElement(StashList, {
    stashes: [{ id: 'a'.repeat(40), message: 'WIP', branch: 'main', timestamp: 1 }],
    busy: operationBlocksTools({ kind: 'bisect', active: true }),
    loading: false,
    error: '',
    onAction() {},
    onRefresh() {},
  })));
  assert.match(stash, />Apply stash</);
  assert.doesNotMatch(stash, /<button disabled=""[^>]*>Apply stash</);
  const workspace = readFileSync(new URL('./RepositoryWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(workspace, /busy: mutating \|\| commitOperation\.blocksTools/);
  assert.doesNotMatch(workspace, /stash = useStashes\([\s\S]*busy: mutating \|\| commitOperation\.active/);
});

test('stopping a bisect builds a toast with and without leftover commits', async () => {
  const { bisectStopToast } = await server.ssrLoadModule('/src/CommitOperationControls.tsx');
  const { translate } = await server.ssrLoadModule('/src/i18n.tsx');
  const t = (key, parameters) => translate('en', key, parameters);
  assert.deepEqual(bisectStopToast([], t), { text: 'Bisect stopped' });
  assert.equal(bisectStopToast([], t).keepOpen, undefined);
  assert.deepEqual(bisectStopToast(['abcdef1234567890', '1234567abcdef000'], t), {
    text: 'Bisect stopped. 2 commits left behind: abcdef1, 1234567',
    keepOpen: true,
  });
  assert.equal(bisectStopToast(['abcdef1234567890'], t).text, 'Bisect stopped. 1 commit left behind: abcdef1');
  assert.equal(bisectStopToast(['abcdef1234567890'], t).keepOpen, true);
  const source = readFileSync(new URL('./CommitOperationControls.tsx', import.meta.url), 'utf8');
  assert.match(source, /kind: "bisect"/);
  assert.match(source, /action: "reset"/);
  assert.match(source, /bisect\.notStopped/);
});

test('a leftover bisect toast stays open, and a normal toast still schedules dismissal', async () => {
  const { showToast, dismissToast } = await server.ssrLoadModule('/src/Toasts.tsx');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const scheduled = [];
  const timers = new Map();
  let nextTimer = 0;
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      setTimeout(callback, delay) {
        const id = ++nextTimer;
        scheduled.push(delay);
        timers.set(id, callback);
        return id;
      },
      clearTimeout(id) { timers.delete(id); },
    } });
    const kept = showToast({ text: 'Bisect stopped. 1 commit left behind: abcdef1', keepOpen: true });
    assert.deepEqual(scheduled, []);
    const normal = showToast({ text: 'Bisect stopped' });
    assert.deepEqual(scheduled, [3000]);
    dismissToast(kept);
    dismissToast(normal);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete globalThis.window;
  }
});

test('interactive bisect distinguishes testing, a single result and skipped candidates', async () => {
  const { BisectBar } = await server.ssrLoadModule('/src/BisectControls.tsx');
  const { I18nProvider } = await server.ssrLoadModule('/src/i18n.tsx');
  const render = (updates) => renderToStaticMarkup(createElement(I18nProvider, { initialLanguage: 'it' }, createElement(BisectBar, {
    busy: false, changesShown: true, controls: {}, session: {
      good: 'good', bad: 'bad', current: '0123456789abcdef', result: [], hasGood: true, hasBad: true, ...updates,
    },
  })));
  const running = render({});
  for (const label of ['Good', 'Bad', 'Salta', 'Dettagli', 'Interrompi bisect']) assert.ok(running.includes('>' + label + '<'));
  assert.match(render({ hasBad: false }), /Indica|Scegli una revisione bad/);
  assert.match(render({ noCheckout: true }), /BISECT_HEAD/);
  const done = render({ result: ['abcdef012345'] });
  assert.match(done, /Primo commit bad/);
  assert.match(done, /abcdef0123/);
  assert.doesNotMatch(done, />Good<|>Bad<|>Salta</);
  assert.match(render({ result: ['abc', 'def'] }), /2 possibili/);
});

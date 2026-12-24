import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_SHOW_WHATS_NEW,
  compareSemver,
  evaluateUpdateWhatsNew,
  formatReleaseDate,
  parseChangelog,
  parseChangelogInline,
  parseShowWhatsNew,
  plainChangelogText,
  selectWhatsNewReleases,
  splitChangelogItem,
} from './whatsNew.ts';

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

### Added
- Something not shipped yet

## [0.10.1] - 2026-12-24

### Added
- **Unified worktrees**: switch in place via \`⌘⇧W\` ([#24](https://github.com/gitilla/gitilla/pull/24)).
  - Copy ignored files such as \`.env\` from the main worktree.
  - Keep terminal sessions alive per worktree.

### Fixed
- **Notification click**: jump directly to the pipeline or failed job.

## [0.10.0] - 2026-12-23

### Added
- **Forgejo support**: direct REST API integration.
\`\`\`md
## [9.9.9] - 2099-01-01
- Fake heading inside a code fence
\`\`\`

## [0.9.0] - 2026-12-22

### Changed
- Dedicated push dialog.
`;

test('parseChangelog parses versions, sections, nested sub-bullets and skips Unreleased and fenced headings', () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG.replace(/\n/g, '\r\n'));
  assert.deepEqual(
    releases.map((r) => [r.version, r.tag, r.date]),
    [
      ['0.10.1', 'v0.10.1', '2026-12-24'],
      ['0.10.0', 'v0.10.0', '2026-12-23'],
      ['0.9.0', 'v0.9.0', '2026-12-22'],
    ],
  );
  assert.equal(releases[0].sections[0].kind, 'added');
  assert.equal(releases[0].sections[0].items.length, 1);
  assert.deepEqual(releases[0].sections[0].items[0].subitems, [
    'Copy ignored files such as `.env` from the main worktree.',
    'Keep terminal sessions alive per worktree.',
  ]);
  assert.equal(releases[0].sections[1].kind, 'fixed');
});

test('parseChangelog parses the repository CHANGELOG.md without losing releases', () => {
  const realMarkdown = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const releases = parseChangelog(realMarkdown);
  assert.ok(releases.length >= 10, `expected at least 10 releases, got ${releases.length}`);
  assert.equal(releases[0].version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  assert.ok(releases.every((r) => r.sections.length > 0 && r.sections.every((s) => s.items.length > 0)));
});

test('parseChangelogInline tokenizes code, HTTPS links, bold and italic safely', () => {
  const tokens = parseChangelogInline(
    '**Bold** with `code **literal**`, *italic*, [PR #24](https://github.com/gitilla/gitilla/pull/24) and [bad](javascript:alert(1))',
  );
  assert.deepEqual(tokens, [
    { kind: 'bold', text: 'Bold' },
    { kind: 'text', text: ' with ' },
    { kind: 'code', text: 'code **literal**' },
    { kind: 'text', text: ', ' },
    { kind: 'italic', text: 'italic' },
    { kind: 'text', text: ', ' },
    { kind: 'link', text: 'PR #24', url: 'https://github.com/gitilla/gitilla/pull/24' },
    { kind: 'text', text: ' and [bad](javascript:alert(1))' },
  ]);
});

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.equal(compareSemver('0.10.1', '0.10.0'), 1);
  assert.equal(compareSemver('v0.9.0', '0.10.0'), -1);
  assert.equal(compareSemver('0.10.1', 'v0.10.1'), 0);
  assert.equal(compareSemver('0.10.1', '0.10.1-rc.1'), 1);
  assert.equal(compareSemver('0.10.1-beta.2', '0.10.1-beta.10'), -1);
  assert.equal(compareSemver('dev', '0.10.1'), null);
});

test('evaluateUpdateWhatsNew handles fresh installs, upgrades, multi-version jumps, downgrades and opt-out', () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG);

  // Brand-new install: record version silently, do not pop up.
  const fresh = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.10.1',
    lastSeenVersion: null,
    hasPriorInstall: false,
    showOnUpdate: true,
  });
  assert.equal(fresh.shouldShow, false);
  assert.equal(fresh.nextLastSeenVersion, '0.10.1');

  // Upgrade from a pre-tracking Gitilla install: show current version once.
  const preTracking = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.10.1',
    lastSeenVersion: null,
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(preTracking.shouldShow, true);
  assert.equal(preTracking.fromVersion, null);
  assert.deepEqual(preTracking.releases.map((r) => r.version), ['0.10.1']);

  // Multi-version upgrade 0.9.0 -> 0.10.1 shows both 0.10.1 and 0.10.0.
  const multi = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.10.1',
    lastSeenVersion: '0.9.0',
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(multi.shouldShow, true);
  assert.equal(multi.fromVersion, '0.9.0');
  assert.deepEqual(multi.releases.map((r) => r.version), ['0.10.1', '0.10.0']);

  // Same version or downgrade never opens automatically.
  const same = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.10.1',
    lastSeenVersion: '0.10.1',
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(same.shouldShow, false);

  const downgrade = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.9.0',
    lastSeenVersion: '0.10.1',
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(downgrade.shouldShow, false);
  assert.equal(downgrade.nextLastSeenVersion, '0.9.0');

  // Opt-out preference records version silently without showing.
  const optedOut = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.10.1',
    lastSeenVersion: '0.9.0',
    hasPriorInstall: true,
    showOnUpdate: false,
  });
  assert.equal(optedOut.shouldShow, false);
  assert.equal(optedOut.nextLastSeenVersion, '0.10.1');

  // Unlisted version never opens an empty dialog.
  const unlisted = evaluateUpdateWhatsNew(releases, {
    currentVersion: '0.10.2',
    lastSeenVersion: '0.10.1',
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(unlisted.shouldShow, false);
});

test('selectWhatsNewReleases hides future entries and partitions highlighted vs earlier releases', () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG);
  const capped = selectWhatsNewReleases(releases, { currentVersion: '0.10.0' });
  assert.deepEqual(capped.highlighted.map((r) => r.version), ['0.10.0']);
  assert.deepEqual(capped.earlier.map((r) => r.version), ['0.9.0']);

  const upgraded = selectWhatsNewReleases(releases, { currentVersion: '0.10.1', fromVersion: '0.9.0' });
  assert.deepEqual(upgraded.highlighted.map((r) => r.version), ['0.10.1', '0.10.0']);
  assert.deepEqual(upgraded.earlier.map((r) => r.version), ['0.9.0']);
});

test('parseShowWhatsNew and formatReleaseDate handle defaults and invalid inputs cleanly', () => {
  assert.equal(DEFAULT_SHOW_WHATS_NEW, true);
  assert.equal(parseShowWhatsNew('false'), false);
  assert.equal(parseShowWhatsNew('true'), true);
  assert.equal(parseShowWhatsNew('invalid'), true);
  assert.equal(parseShowWhatsNew(null), true);
  assert.equal(formatReleaseDate(null, 'en-US'), '');
  assert.ok(formatReleaseDate('2026-12-24', 'en-US').includes('2026'));
});

const server = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
});
after(() => server.close());

test('splitChangelogItem extracts bold headlines, PR refs, multi-sentence items and plain previews', () => {
  const boldWithRefs = splitChangelogItem({
    text: '**AppImage `.zsync` updates** ([#24](https://github.com/gitilla/gitilla/pull/24)): delta updates on Linux.',
    subitems: [],
  });
  assert.equal(boldWithRefs.title, 'AppImage `.zsync` updates');
  assert.equal(boldWithRefs.body, 'Delta updates on Linux. ([#24](https://github.com/gitilla/gitilla/pull/24))');
  assert.equal(boldWithRefs.preview, 'Delta updates on Linux.');
  assert.equal(boldWithRefs.expandable, true);

  const shortSingle = splitChangelogItem({ text: 'Dedicated push dialog.', subitems: [] });
  assert.equal(shortSingle.title, 'Dedicated push dialog.');
  assert.equal(shortSingle.body, '');
  assert.equal(shortSingle.expandable, false);

  const multiSentence = splitChangelogItem({
    text: 'First sentence explains the fix. Second sentence adds detail.',
    subitems: [],
  });
  assert.equal(multiSentence.title, 'First sentence explains the fix.');
  assert.equal(multiSentence.body, 'Second sentence adds detail.');
  assert.equal(multiSentence.expandable, true);

  assert.equal(plainChangelogText('Copy `.env` from [PR #24](https://github.com/gitilla/gitilla/pull/24)'), 'Copy .env from PR #24');
});

test('WhatsNewDialog renders expandable headline rows, counts, and version selector in Italian and English', async () => {
  const { I18nProvider } = await server.ssrLoadModule('/src/i18n.tsx');
  const { default: WhatsNewDialog } = await server.ssrLoadModule('/src/WhatsNewDialog.tsx');
  const releases = parseChangelog(SAMPLE_CHANGELOG);

  const htmlIt = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLanguage: 'it' },
      React.createElement(WhatsNewDialog, {
        currentVersion: '0.10.1',
        fromVersion: '0.9.0',
        afterUpdate: true,
        releases,
        onClose: () => {},
      }),
    ),
  );
  assert.match(htmlIt, /Novità in Gitilla/);
  assert.match(htmlIt, /Aggiornato da v0\.9\.0 a v0\.10\.1 \(2 nuove versioni\)/);
  assert.match(htmlIt, /Unified worktrees/);
  assert.match(htmlIt, /1 novità/);
  assert.match(htmlIt, /1 correzione/);
  assert.match(htmlIt, /v0\.10\.1 · Nuova/);
  assert.match(htmlIt, /v0\.10\.0 · Nuova/);
  assert.match(htmlIt, /Continua/);

  const htmlEn = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLanguage: 'en' },
      React.createElement(WhatsNewDialog, {
        currentVersion: '0.10.1',
        fromVersion: '0.10.0',
        afterUpdate: true,
        releases,
        onClose: () => {},
      }),
    ),
  );
  assert.match(htmlEn, /What&#x27;s new in Gitilla/);
  assert.match(htmlEn, /Updated from v0\.10\.0 to v0\.10\.1/);
  assert.match(htmlEn, /1 new/);
  assert.match(htmlEn, /1 fix/);
  assert.match(htmlEn, /Click an item for details/);
  assert.match(htmlEn, /Full changelog/);
  assert.match(htmlEn, /Continue/);
});

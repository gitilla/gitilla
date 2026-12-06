import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const extraArgs = process.argv.slice(2);
const hasExplicitTests = extraArgs.some((arg) => arg.endsWith('.test.mjs'));

const discoveredTests = hasExplicitTests
  ? []
  : readdirSync('src')
      .filter((name) => name.endsWith('.test.mjs'))
      .sort()
      .map((name) => join('src', name));

const result = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--test', ...discoveredTests, ...extraArgs],
  { stdio: 'inherit' },
);

process.exit(result.status ?? 1);

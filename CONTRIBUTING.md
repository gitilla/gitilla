# Contributing to Gitilla

Thank you for your interest in contributing to Gitilla!

## Development setup

1. Install the prerequisites listed in [README.md](README.md#prerequisites):
   - Node.js 22.12+ (matches [`.nvmrc`](.nvmrc))
   - Rust 1.90+ (stable via `rustup`)
   - Git in `PATH`
   - Tauri 2 OS build dependencies
2. Install frontend dependencies:
   ```sh
   npm install
   ```
3. Start the desktop app in development mode:
   ```sh
   npm run tauri dev
   ```

### Sandbox repositories

To test complex Git workflows safely without touching your own repositories, you can generate a local sandbox (branches, merges, conflicts, tags, worktrees, multiple remotes):

```sh
npm run sandbox
```

## Project structure

- `src/` — React + TypeScript frontend, CSS themes, locales (`src/locales/en.json`, `src/locales/it.json`), and frontend tests (`src/*.test.mjs`).
- `src-tauri/src/` — Rust backend commands exposed to the frontend via Tauri `invoke`, plus Rust unit/integration tests.
- `src-tauri/tauri.conf.json` & `src-tauri/capabilities/` — Tauri window, bundle, CSP, and permission configuration.
- `docs/DESIGN.md` — UI, interaction, accessibility, and i18n guidelines.
- `docs/themes.md` — Theme tokens and guidelines for adding or updating themes.

## Guidelines

- **UI & interaction design:** Please read [docs/DESIGN.md](docs/DESIGN.md) before introducing new dialogs, settings, menus, or visual patterns.
- **Translations (i18n):** Every user-facing string goes through `t()` with semantic English keys added to **both** `src/locales/en.json` and `src/locales/it.json`.
- **Tests:** Add or update frontend tests (`src/*.test.mjs`, automatically discovered by `npm test`) and/or Rust tests (`src-tauri/src/*.rs`) for bug fixes and new behavior.
- **Security:** Never weaken the CSP in `src-tauri/tauri.conf.json` or write credentials/tokens to disk outside the OS keychain.

## Checks before opening a pull request

Run the full verification suite locally:

```sh
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

Or in one command:

```sh
npm run check
```

## Pull requests

- Keep pull requests focused on a single bug fix or feature.
- Describe the motivation, changes made, and how you tested them.
- Include screenshots or short recordings for UI changes.
- By contributing, you agree that your contributions will be licensed under the [GNU General Public License v3.0](LICENSE).

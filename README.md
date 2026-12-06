<p align="center">
  <img src="public/gitilla.svg" alt="Gitilla logo" width="84" height="84" />
</p>

<h1 align="center">Gitilla</h1>

<p align="center">
  Fast, keyboard-friendly desktop Git client built with Tauri 2, React, TypeScript, and Rust.
</p>

<p align="center">
  <a href="https://github.com/gitilla/gitilla/actions/workflows/ci.yml">
    <img src="https://github.com/gitilla/gitilla/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/gitilla/gitilla/releases">
    <img src="https://img.shields.io/github/v/release/gitilla/gitilla" alt="Latest Release" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-GPL--3.0-blue.svg" alt="License: GPL-3.0" />
  </a>
</p>

---

## Features

- **Commit graph & history:** multi-lane commit graph with WIP summary, ahead/behind tracking, branch folders, drag-to-merge, interactive rebase, cherry-pick, squash, revert, reset, tags, and stashes.
- **Staging, diffs & file editor:** flat or tree changes view, folder staging, hunk and line-level staging, inline and side-by-side diffs with syntax highlighting, file preview, file history, blame, and an integrated working-tree text editor.
- **Built-in merge conflict resolver:** side-by-side A/B conflict editor with per-line and per-block selection, conflict navigation, search, undo/redo, and live editable output.
- **Session undo & redo:** revert local Git operations started from Gitilla (commits, amends, checkouts, resets, merges, rebases, tags, stashes) with safeguards against overwriting pushed history.
- **Multi-repository workflows:** repository tabs, repository groups with batch fetch/pull, linked worktree management, integrated PTY terminal tabs, and an activity/diagnostics log.
- **Command palette & keyboard navigation:** fuzzy command palette (`Cmd/Ctrl+P`) with `@` branch search, `#` full-history commit search, and full keyboard shortcuts (`?`).
- **GitLab integration:** view pipelines as a stage flow graph, inspect live job logs, trigger/retry/cancel pipelines, fork projects, and check out merge requests via `glab`.
- **Optional AI assistance:** generate commit messages, split changes with Commit Composer, and explain commits using **Codex**, **OpenRouter** (key stored in the OS keychain), or **Antigravity (`agy`)**.
- **Themes & localization:** built-in light and dark themes, zoom controls, and English/Italian UI.

---

## Download

### Quick install (macOS & Linux — recommended)

Install the latest release in one command without macOS Gatekeeper quarantine prompts (auto-detects Apple Silicon, Intel, and Linux x64):

```sh
curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh
```

Once installed, Gitilla updates itself automatically in-app whenever a new release is published.

### Manual installers

Pre-built installers for **macOS** (Apple Silicon & Intel), **Windows** (x64), and **Linux** (`.deb`, `.rpm`, `.AppImage`) are also available on the [GitHub Releases](https://github.com/gitilla/gitilla/releases) page.

> **Note on unsigned manual downloads:**
> - **macOS:** if you download the `.dmg` from a browser and Gatekeeper blocks the first launch, move `Gitilla.app` to `/Applications` and run `xattr -cr /Applications/Gitilla.app` in Terminal (or use the `curl` one-liner above).
> - **Windows:** click **More info → Run anyway** on the SmartScreen prompt.

### Runtime requirements

- [`git`](https://git-scm.com/) available in your `PATH`.

### Optional integrations

- **GitLab pipelines & merge requests:** install [GitLab CLI (`glab`)](https://docs.gitlab.com/cli/), authenticate with `glab auth login`, and link your instance in **Settings → GitLab**.
- **AI commit tools:** configure your preferred provider in **Settings → Commit and push**:
  - **OpenRouter:** paste an API key (saved in your OS keychain) or set `OPENROUTER_API_KEY`.
  - **Codex:** install the Codex CLI and run `codex login`.
  - **Antigravity:** install the `agy` CLI and sign in via terminal.

---

## Build from source

### Prerequisites

- **Node.js** 22.12+ (see [`.nvmrc`](.nvmrc))
- **Rust** 1.90+ (stable toolchain via [rustup](https://rustup.rs/))
- **Git** in `PATH`
- Platform build dependencies for [Tauri 2](https://v2.tauri.app/start/prerequisites/):
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Windows:** Visual Studio Build Tools with the **Desktop development with C++** workload and WebView2 Runtime
  - **Linux (Debian/Ubuntu):**
    ```sh
    sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev libdbus-1-dev
    ```

### Run locally

```sh
npm install
npm run tauri dev
```

To build a release installer bundle:

```sh
npm run tauri build
```

Bundles are written to `src-tauri/target/release/bundle/`.

### Verification

```sh
npm test                                    # Frontend unit & UI tests
npm run build                               # TypeScript typecheck + Vite build
cargo test --manifest-path src-tauri/Cargo.toml
npm run check                               # Run all of the above
```

---

## Documentation & Community

- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Design & UI Guidelines](docs/DESIGN.md)
- [Themes Guide](docs/themes.md)
- [Security Policy](SECURITY.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## License

Gitilla is licensed under the [GNU General Public License v3.0](LICENSE).

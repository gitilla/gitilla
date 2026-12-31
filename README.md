<p align="center">
  <img src="public/gitilla.svg" alt="Gitilla logo" width="84" height="84" />
</p>

<h1 align="center">Gitilla</h1>

<p align="center">
  <strong>A desktop Git client for people who live in the commit graph.</strong><br />
  Stage individual lines, bisect regressions, resolve conflicts side by side, automate repeatable Git workflows, and browse GitHub, GitLab, Forgejo &amp; Gitea issues, pipelines, and PRs.<br />
  Native Tauri 2 + Rust desktop app — free and open source for macOS, Windows, and Linux.
</p>

<p align="center">
  <a href="https://gitilla.github.io/"><strong>Website &amp; Downloads</strong></a>
  &nbsp;·&nbsp;
  <a href="https://gitilla.github.io/assets/video/gitilla-tour.mp4"><strong>▶ 24s Tour</strong></a>
  &nbsp;·&nbsp;
  <a href="https://gitilla.github.io/compare/">Compare</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/gitilla/gitilla/releases/latest">Latest Release</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp;
  <a href="https://codeberg.org/gitilla/gitilla">Codeberg Mirror</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/gitilla/gitilla/issues">Report a Bug</a>
</p>

<p align="center">
  <a href="https://github.com/gitilla/gitilla/actions/workflows/ci.yml">
    <img src="https://github.com/gitilla/gitilla/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/gitilla/gitilla/releases">
    <img src="https://img.shields.io/github/v/release/gitilla/gitilla" alt="Latest Release" />
  </a>
  <a href="https://github.com/sponsors/gitilla">
    <img src="https://img.shields.io/badge/Sponsor-Gitilla-ea4aaa?logo=githubsponsors" alt="Sponsor Gitilla on GitHub" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache 2.0" />
  </a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-555" alt="Platforms: macOS, Windows, Linux" />
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/screenshots/graph-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="website/assets/screenshots/graph-light.png" />
    <img src="website/assets/screenshots/graph-dark.png" alt="Gitilla main workspace showing a multi-lane commit graph, local branches, tags, worktrees, and staged/unstaged changes" width="100%" />
  </picture>
</p>

---

## Download

Visit the **[Gitilla download page](https://gitilla.github.io/#download)** for platform-aware direct links, or grab installers directly from [GitHub Releases](https://github.com/gitilla/gitilla/releases/latest).

### Homebrew (macOS)

Install via the official [Gitilla Homebrew tap](https://github.com/gitilla/homebrew-tap):

```sh
brew install --cask gitilla/tap/gitilla
```

### Quick install (macOS & Linux)

Auto-detects macOS (Apple Silicon / Intel) and Linux x64 and verifies SHA-256 download integrity against the release's `SHA256SUMS.txt` over HTTPS ([view `install.sh`](install.sh)):

```sh
curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh
```

### Pre-built installers

| Platform | Packages | Typical size | Download |
| --- | --- | ---: | --- |
| **macOS (Apple Silicon)** | `.dmg` (`aarch64`) | ~5.0 MB | [Download page](https://gitilla.github.io/#download-macos) · [GitHub Releases](https://github.com/gitilla/gitilla/releases/latest) |
| **macOS (Intel)** | `.dmg` (`x64`) | ~5.5 MB | [Download page](https://gitilla.github.io/#download-macos) · [GitHub Releases](https://github.com/gitilla/gitilla/releases/latest) |
| **Windows (x64)** | `-setup.exe`, `.msi` | ~3.9–5.4 MB | [Download page](https://gitilla.github.io/#download-windows) · [GitHub Releases](https://github.com/gitilla/gitilla/releases/latest) |
| **Linux (x64)** | `.deb`, `.rpm` / `.AppImage` | ~6.0 MB / ~84 MB | [Download page](https://gitilla.github.io/#download-linux) · [GitHub Releases](https://github.com/gitilla/gitilla/releases/latest) |

On Linux, `install.sh` downloads the AppImage. If your distribution reports a missing GLIBC version or Gitilla opens a blank window when rendering emoji, try the native `.deb` or `.rpm` package for your distribution. These packages use the system's WebKitGTK.

Once installed, Gitilla checks GitHub Releases on your chosen schedule (Settings → **About**), verifies the cryptographic signature of each update package before installation, and lets you update in-app.

### Verify downloads

Each GitHub Release includes `SHA256SUMS.txt`, a keyless Sigstore/Cosign signature bundle (`SHA256SUMS.txt.sigstore.json`), and GitHub SLSA build provenance attestations. `install.sh` verifies SHA-256 download integrity against GitHub Releases; for independent cryptographic provenance, verify with Cosign or `gh attestation verify` (see [SECURITY.md](SECURITY.md#verifying-releases)):

```sh
# 1. Verify the Cosign signature on SHA256SUMS.txt first (Cosign v3+; v2.4+ with --new-bundle-format; replace vX.Y.Z)
cosign verify-blob SHA256SUMS.txt \
  --bundle SHA256SUMS.txt.sigstore.json \
  --certificate-identity "https://github.com/gitilla/gitilla/.github/workflows/release.yml@refs/tags/vX.Y.Z" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com"

# 2. Verify your downloaded file against the verified SHA256SUMS.txt
shasum -a 256 --ignore-missing -c SHA256SUMS.txt   # macOS
sha256sum --ignore-missing -c SHA256SUMS.txt       # Linux

# Or verify any downloaded file's GitHub SLSA build provenance directly (requires gh CLI)
gh attestation verify <downloaded-file> \
  --repo gitilla/gitilla \
  --signer-workflow gitilla/gitilla/.github/workflows/release.yml
```

> **Note on OS code-signing:** Gitilla verifies the cryptographic signature of each in-app update package and publishes SHA-256 checksums, Cosign signatures, and GitHub build provenance attestations, while macOS Developer ID notarization and Windows Authenticode publisher certificates are not yet configured. Always verify downloads before overriding OS warnings.
> - **macOS:** if you download a `.dmg` from a browser and Gatekeeper warns on first launch, move `Gitilla.app` to `/Applications` and choose **Open Anyway** in **System Settings → Privacy & Security**.
> - **Windows:** click **More info → Run anyway** on the Windows SmartScreen prompt.

### Runtime requirements

- [`git`](https://git-scm.com/) available in your `PATH`.

---

## What you can do

### Stage, unstage, and discard individual lines

Inspect changes inline, side by side, or by hunk with syntax highlighting. Click or `Shift`-click gutter markers to stage, unstage, or discard exact lines — across modified, added, deleted, and untracked files. Switch between flat list and folder tree views (including inside commits and stashes), stage entire folders, or edit working-tree files right in the built-in editor.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/screenshots/staging-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="website/assets/screenshots/staging-light.png" />
    <img src="website/assets/screenshots/staging-dark.png" alt="Gitilla split diff view with individual lines selected for line-level staging and discard" width="100%" />
  </picture>
</p>

### Resolve merge conflicts side by side

Compare current and incoming changes in an A/B conflict workspace with per-block and per-line picks, live editable merged output, progress tracking, search, undo/redo, maximize mode, and quick navigation (`Alt+↓` / `Alt+↑`) to jump straight to the next unresolved conflict.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/screenshots/conflict-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="website/assets/screenshots/conflict-light.png" />
    <img src="website/assets/screenshots/conflict-dark.png" alt="Gitilla built-in side-by-side merge conflict resolver with live merged output" width="100%" />
  </picture>
</p>

### Browse GitHub, GitLab, Forgejo & Gitea issues, pipelines, and PRs

Browse repository **Issues** in a dedicated master-detail view (filter by open/closed/all state, search, label, or assignee, read Markdown descriptions and comments, create a branch or linked worktree directly from an issue, or insert `#N` straight into the commit message), alongside **GitHub Actions** workflow runs (job graphs with `needs:` dependency levels, live step checklists, collapsible logs with step jump, `workflow_dispatch`, cancel, rerun failed jobs, and open PR checkout), **GitLab CI** pipelines (stage flow graph, live ANSI-colored job logs, trigger/retry/cancel jobs, fork projects, and merge request checkout), and self-hosted **Forgejo / Gitea** instances (direct REST API with OS keychain PATs — no extra CLI required — with issues, PR checkout, Actions workflow runs, inline job logs, and cancel) in one workspace. For GitLab and Forgejo/Gitea pipelines, arm the **notification bell** (or enable auto-watch on push) to monitor builds in the background and receive native macOS, Windows, and Linux alerts when a pipeline finishes or fails.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/screenshots/gitlab-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="website/assets/screenshots/gitlab-light.png" />
    <img src="website/assets/screenshots/gitlab-dark.png" alt="Gitilla GitLab pipelines stage flow graph with ANSI job log console and notification bell" width="100%" />
  </picture>
</p>

### Automate repeatable flows with Gitilla Workflows

Turn multi-branch release trains (such as `dev → staging → main + Tag`) into reusable visual workflows with 7 typed steps: **Promote branch**, **Fetch**, **Checkout**, **Merge**, **Push**, **Create & push Tag** (with SemVer suggestions), and **Local command**. Every run starts with a **pre-flight dry-run preview** showing commit counts, fast-forward eligibility, auto-stash guardrails, and explicit approval for commands in team-shared `.gitilla/workflows.json` files. If a merge hits conflicts, the workflow pauses cleanly into the conflict tool and resumes when resolved.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/screenshots/workflows-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="website/assets/screenshots/workflows-light.png" />
    <img src="website/assets/screenshots/workflows-dark.png" alt="Gitilla Workflows pre-flight dry-run preview showing commit counts, fast-forward checks, and SemVer tag suggestions" width="100%" />
  </picture>
</p>

---

## More features

- **Commit graph & history:** deterministic per-branch lane colors, WIP summary, ahead/behind sync counters, branch folders, drag-to-merge, interactive rebase, interactive Git bisect (with isolated worktrees, log replay, and `git bisect run` handoff), cherry-pick, squash, reword, revert, reset, tags, and stashes.
- **Session Undo & Redo:** reverse local Git operations started from Gitilla (commits, amends, checkouts, resets, merges, rebases, tags, stashes) with explicit confirmation before touching pushed history.
- **Multi-repository workflows:** repository tabs, repository groups with batch fetch/pull, linked worktree management, integrated PTY terminal tabs, background clone progress, and an activity diagnostics log.
- **Command palette & keyboard navigation:** fuzzy command palette (`Cmd/Ctrl+P`) with `@` branch search, `#` full-history commit search, and full keyboard shortcuts (`?`).
- **12 built-in themes & localization:** Automatic OS appearance plus Gitilla, GitHub Dark/Light, Dracula, Nord, Catppuccin (Latte, Frappé, Macchiato, Mocha), Gruvbox Dark/Light, and Tokyo Night — with zoom controls and English/Italian UI.
- **Optional AI assistance (off by default):** generate commit messages, split changes with Commit Composer, and explain commits using **Codex CLI**, **OpenRouter** (key stored in the OS keychain), or **Antigravity (`agy`)**.

---

## Optional integrations

- **GitHub, GitLab, Forgejo & Gitea issues, pipelines, and PRs:**
  - **GitHub Issues, Actions & PRs:** install [GitHub CLI (`gh`)](https://cli.github.com/), authenticate with `gh auth login`, and link your host (`github.com` or GitHub Enterprise Server) in **Settings → Pipelines**.
  - **GitLab Issues, CI & merge requests:** install [GitLab CLI (`glab`)](https://docs.gitlab.com/cli/), authenticate with `glab auth login`, and link your instance in **Settings → Pipelines**.
  - **Self-hosted Forgejo & Gitea (and Codeberg):** add your instance URL (HTTPS, local HTTP, custom ports, or sub-paths) and a personal access token (stored in your OS keychain) in **Settings → Pipelines → Forgejo / Gitea** — no external CLI required.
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

For a local release executable without packaging an installer, run
`npm run tauri build -- --no-bundle`. Both local commands use ThinLTO and
eight codegen units. The GitHub release workflow uses full LTO and one
codegen unit. Cargo caches dependencies separately for each configuration.

### Verification

```sh
npm test                                    # Frontend unit & UI tests
npm run build                               # TypeScript typecheck + Vite build
cargo test --manifest-path src-tauri/Cargo.toml
npm run check                               # Run all of the above
```

---

## Documentation & Community

- [Website & Downloads](https://gitilla.github.io/gitilla/)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Design & UI Guidelines](docs/DESIGN.md)
- [Themes Guide](docs/themes.md)
- [Security Policy](SECURITY.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## Support Gitilla

We build Gitilla in our spare time. [Sponsor Gitilla on GitHub](https://github.com/sponsors/gitilla) to help cover the costs of testing, signing, and distributing releases for macOS, Windows, and Linux. Every feature remains free for everyone.

## License

Gitilla’s original code, scripts, tests, documentation and website source are
licensed under the [Apache License 2.0](LICENSE). Third-party components retain
their own licenses. See [third-party notices](licenses/README.md).

The Gitilla name, logos, product icons and promotional media are subject to
[separate branding terms](BRANDING.md). You may redistribute official
packages unchanged. Use your own product identity for independent builds
and modified distributions unless separately authorized.

Earlier releases retain the terms shipped with them.

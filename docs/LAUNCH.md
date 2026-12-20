# Gitilla Launch & Promotion Checklist

A practical checklist to publish the showcase website, polish the GitHub repository, and announce Gitilla cleanly.

## 1. Enable GitHub Pages (100% free)

1. Push the changes on `main` (including `website/` and `.github/workflows/pages.yml`).
2. Open **Repository Settings → Pages**.
3. Under **Build and deployment → Source**, choose **GitHub Actions**.
4. Trigger **Actions → Deploy Website (GitHub Pages) → Run workflow** (or wait for the push run to finish).
5. Verify both URLs load cleanly:
   - English: `https://gitilla.github.io/gitilla/`
   - Italian: `https://gitilla.github.io/gitilla/it/`
   - Check download buttons, OS tabs, `Copy` button, light/dark screenshot toggle, and graceful fallback with JavaScript disabled.

> **Recommended — serve from the organization root `https://gitilla.github.io/` (without breaking `/gitilla/`):**
>
> Serving from the root ensures `/robots.txt`, `/llms.txt`, and `/sitemap.xml` live at the host root where search engines and AI agents actually look for them.
>
> 1. Create a public repository `gitilla/gitilla.github.io` and enable **Settings → Pages → Source: GitHub Actions**.
> 2. Add `.github/workflows/deploy.yml` in `gitilla/gitilla.github.io` that checks out `gitilla/gitilla@main`, fetches the latest release, and runs:
>    ```sh
>    node scripts/sync-website-release.mjs \
>      --release-json /tmp/latest-release.json \
>      --base-url https://gitilla.github.io \
>      --emit-legacy-redirects
>    ```
>    then uploads `website` with `actions/upload-pages-artifact@v3` and deploys with `actions/deploy-pages@v4`.
> 3. Verify `https://gitilla.github.io/`, `https://gitilla.github.io/robots.txt`, `https://gitilla.github.io/llms.txt`, `https://gitilla.github.io/sitemap.xml`, and `https://gitilla.github.io/compare/`.
> 4. In `gitilla/gitilla`, unpublish **Settings → Pages** (and update the repo homepage to `https://gitilla.github.io/`). Immediately, `https://gitilla.github.io/gitilla/` and `https://gitilla.github.io/gitilla/it/` will be served by the generated `/gitilla/` redirect stubs in `gitilla.github.io`, preserving `#hash` anchors (like `#download-macos`) and signaling canonicals to search engines with zero broken links.
> 5. Submit `https://gitilla.github.io/sitemap.xml` to **Google Search Console** and **Bing Webmaster Tools**.
>
> **Custom domain later?** `website/` uses relative asset URLs everywhere, and `scripts/sync-website-release.mjs --base-url <url>` automatically rewrites canonical, OG, JSON-LD, `llms.txt`, `robots.txt`, and `sitemap.xml` URLs.

## 2. Polish GitHub repository metadata

- **Description:**
  > Open-source desktop Git client with a commit graph, line-level staging, reusable workflows, and GitLab pipelines.
- **Website (Homepage):** `https://gitilla.github.io/gitilla/`
- **Topics:** keep `desktop`, `git`, `git-client`, `react`, `rust`, `tauri`, `typescript` and add `git-gui`, `gitlab`, `git-workflows`, `cross-platform`, `merge-conflicts`.
- **Social Preview:** upload `website/assets/og-image.png` (`1280×640`) in **Settings → General → Social preview**.
- **Discussions (optional):** enable **GitHub Discussions** in Settings for Q&A, ideas, and launch feedback.

You can apply description, homepage, and topics in one command with `gh`:

```sh
gh repo edit gitilla/gitilla \
  --description "Open-source desktop Git client with a commit graph, line-level staging, reusable workflows, and GitLab pipelines." \
  --homepage "https://gitilla.github.io/gitilla/" \
  --add-topic git-gui \
  --add-topic gitlab \
  --add-topic git-workflows \
  --add-topic cross-platform \
  --add-topic merge-conflicts
```

## 3. Regenerating screenshots after UI updates

All 10 Retina screenshots (5 scenes × Gitilla Dark & GitHub Light) plus `website/assets/og-image.png` are generated from the real React app using sanitized English demo data:

```sh
npm ci
node scripts/capture-showcase.mjs
```

Requires Node 22+, Google Chrome (on Linux/Windows set `CHROME_PATH=/path/to/chrome`), and ImageMagick (`magick`).

## 4. Optional 20–25s demo clip (recommended for social posts, not a launch blocker)

Static Retina screenshots already communicate the interface clearly on GitHub and the website — **do not delay launch waiting for a video**. When you are ready to promote on social feeds, record one silent **20–25s MP4/WebM** clip (at `1440×900`, under ~4 MB):

- **Social (Reddit, X/Bluesky, LinkedIn):** upload the video directly so it autoplays silently in the feed.
- **Website (optional later):** add a click-to-play demo below the hero screenshot with a poster image (no autoplay).
- **README:** keep the theme-aware `<picture>` screenshots and add a single *"Watch the 20-second demo"* link.

Suggested storyboard (record on `npm run sandbox` or a clean demo repo):

1. **0–4s:** Open Gitilla and scroll smoothly through the multi-lane commit graph.
2. **4–10s:** Open a modified file in Split diff, select 3 lines in the gutter, click **Stage 3 lines**.
3. **10–16s:** Open a merge conflict, pick incoming/current blocks side by side, watch the live merged output update.
4. **16–23s:** Open **Workflows**, run pre-flight preview on `dev → staging → main + Tag` showing commit counts and SemVer tag chips.

## 5. Channel-specific launch copy

### Hacker News (Show HN)

- **Title:** `Show HN: Gitilla – An open-source desktop Git client built with Tauri and Rust`
- **URL:** `https://github.com/gitilla/gitilla` (or `https://gitilla.github.io/gitilla/`)
- **First comment (keep technical & honest):**
  - Why you built it: wanted a fast, keyboard-friendly Git client centered on the commit graph without Electron overhead or subscriptions.
  - Highlights: Tauri 2 + Rust (~3.9–6.0 MB native installers on macOS/Windows/Linux `.deb`/`.rpm`), line-level staging/unstaging/discard, built-in A/B conflict resolver, reusable multi-step Git Workflows with pre-flight dry-run and conflict pause/resume, Session Undo/Redo, and GitLab pipelines with native desktop notifications.
  - Honest caveats: macOS Developer ID notarization and Windows Authenticode signing are not configured yet (releases are built transparently via GitHub Actions; shell installer and build-from-source instructions are provided).
  - Ask for feedback on edge cases, Linux/Windows ergonomics, and workflow ideas.

### Reddit (`r/git`, `r/tauri`, `r/rust`, `r/macapps`, `r/linux`)

- **Title:** `I built Gitilla — an open-source desktop Git client with line-level staging, side-by-side merge resolution, and reusable Git workflows (Tauri 2 + Rust)`
- Attach `website/assets/screenshots/graph-dark.png` (or the 20s clip) + link to website and GitHub repo in the post body.
- Tailor 1–2 sentences to each subreddit (`r/tauri` & `r/rust`: architecture/IPC/memory optimizations from v0.7.1; `r/macapps`: native graphite macOS feel, ~5 MB `.dmg`, `⌘P` palette; `r/git`: Workflows dry-run, line-level staging, session undo).

### X / Bluesky (short)

> Built **Gitilla** — a free, open-source (GPL-3.0) desktop Git client in Tauri 2 + Rust (~4–6 MB installers on macOS, Windows, Linux `.deb`/`.rpm`).
>
> Multi-lane commit graph, line-level staging, side-by-side conflict resolver, reusable Git workflows with dry-run preview, and GitLab pipeline alerts.
>
> https://gitilla.github.io/gitilla/

### LinkedIn (longer)

> Over the past months I’ve been building **Gitilla**, an open-source (GPL-3.0) desktop Git client for macOS, Windows, and Linux built with Tauri 2, React, TypeScript, and Rust.
>
> I wanted a fast, keyboard-friendly client built around the commit graph without Electron overhead or subscriptions. A few things I focused on:
> - **Line-level staging, unstaging, and discard** in inline, split, and hunk diffs
> - **Built-in side-by-side merge conflict resolver** with live editable output
> - **Gitilla Workflows** to automate repeatable branch promotions (`dev → staging → main + Tag`) with pre-flight dry-run checks and pause/resume on conflicts
> - **GitLab pipeline monitoring** with a stage flow graph, live ANSI job logs, and native desktop notifications
> - **Session Undo/Redo**, multi-repo groups, linked worktrees, integrated terminal, and 12 built-in themes
>
> Try it out or explore the source:
> - Website & downloads: https://gitilla.github.io/gitilla/
> - GitHub: https://github.com/gitilla/gitilla

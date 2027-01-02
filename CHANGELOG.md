# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **SSH commit signing**: "Signed commit" in the commit options now signs the commits of a repository with the SSH key of its Git account, also when a local SSH agent holds the key. Gitilla sets Git's own signing options, so merges, rebases, and Git in the terminal sign too; turning it off brings back the previous ones. A signing setup you already have is used as it is.
- **Commit signatures in the graph**: signed commits show a shield, green when the signature is verified and its key belongs to the author, and red when it is not valid, with the signer and the key in its tooltip and in the commit details. It can be turned off in Settings › Graph.
- **Bitbucket Cloud pull requests**: connect an API token (stored in the OS keychain) in Settings → Pipelines → Bitbucket to browse and filter pull requests, read their descriptions and comments, and check out their branches. Writing comments and checking out pull requests from forks are not supported yet.

### Fixed

- **Signatures of rewritten commits**: editing a message and squashing now sign the rewritten commits when signing is on.
- **Merges in workflows**: a Merge or Promote step now stops when Git does not complete the merge, for example because a hook blocks it or its signature is refused. Resuming a paused workflow also stops if the merge was aborted in the meantime. Before, the next steps went on and could publish a tag on the old commit.
- **Markdown backslash escapes**: `\(`, `\+`, `\_` and similar now show the plain character in issues, pull requests, and comments, and no longer break links.
- **Markdown tables**: tables written with pipes (`| a | b |`) now show as tables in issues, pull requests, and comments. Only HTML tables did before.

## [0.12.0] - 2026-12-30

### Added

- **Pull Requests & Merge Requests panel** ([#44](https://github.com/gitilla/gitilla/pull/44)): browse, create, review, comment on, approve, and merge pull/merge requests for GitHub, GitLab, and Forgejo/Gitea directly inside Gitilla, with a rich Markdown composer, diff review, and branch checkout.
- **Browse & clone from connected providers**: search and clone repositories from linked GitHub, GitLab, and Forgejo/Gitea accounts directly from the clone dialog, with namespace and visibility filters, HTTPS/SSH selection, and automatic account binding.
- **Local SSH agents in Git accounts** ([#40](https://github.com/gitilla/gitilla/pull/40)): authenticate Git accounts using keys held by local SSH agents without a private key file—Gitilla discovers running agents, connects through the agent holding the chosen key (including inside the integrated terminal), and stops instead of falling back to another identity if the key is unavailable.
- **Linked project folders**: link local workspace folders on the start screen to discover, organize, and open Git repositories in a dedicated folder explorer view.
- **Rich GFM Markdown rendering** ([#43](https://github.com/gitilla/gitilla/pull/43)): safely render GitHub Flavored Markdown HTML blocks, collapsible `<details>`/`<summary>` sections, and tables across pull requests, issues, and commit explanations.

### Changed

- **Apache License 2.0 & branding terms**: Gitilla’s original software and documentation now use the [Apache License 2.0](https://github.com/gitilla/gitilla/blob/main/LICENSE). [Branding terms](https://github.com/gitilla/gitilla/blob/main/BRANDING.md) permit redistributing unchanged official packages. Earlier releases keep their original licenses.
- **Non-intrusive update flow & release notes** ([#46](https://github.com/gitilla/gitilla/pull/46)): moved update availability, download progress, and restart controls into the status bar, paired with a redesigned 2-column What's New release notes modal.
- **Visual hierarchy & start screen navigation** ([#47](https://github.com/gitilla/gitilla/pull/47)): refined proximity grouping across the commit form and repository workspace, added an active New tab indicator, and enabled `Escape` to return from the start screen.
- **Safer bisect termination**: ending a bisect now checks the session before resetting and reports commits that may need a branch.

### Fixed

- **Overlay panels first-open flicker** ([#42](https://github.com/gitilla/gitilla/pull/42)): eliminated layout grid flicker and duplicate API fetches when opening Pull Requests, Issues, and Pipelines panels for the first time.
- **First-launch feature tour** ([#41](https://github.com/gitilla/gitilla/pull/41)): show the interactive feature tour invite on the start screen for new installations.
- **Pipeline log formatting**: properly style GitHub Actions `[command]` and `##[debug]` lines and strip leading UTF-8 BOM characters from downloaded job logs.

## [0.11.1] - 2026-12-28

### Added

- **Interactive feature tour** ([#36](https://github.com/gitilla/gitilla/pull/36)): walk through Gitilla's search, split diff, conflict resolution, session undo, dockable layout, issues, and pipelines inside an isolated demo repository—available from the start screen, Help menu, and Command Palette.
- **Inline images in Issues & comments** ([#37](https://github.com/gitilla/gitilla/pull/37)): render Markdown and HTML images in issue descriptions and comments across GitHub, GitLab, and Forgejo/Gitea, including relative forge paths and authenticated private-repository attachments.
- **Syntax highlighting in Markdown code blocks** ([#36](https://github.com/gitilla/gitilla/pull/36)): fenced code blocks inside issue descriptions and comments now highlight source code with WCAG AA contrast across all themes.

### Changed

- **Split diff ribbons** ([#36](https://github.com/gitilla/gitilla/pull/36)): replaced split diff wire connectors with filled central-gutter ribbons and subtle inter-line seams that never overlap code.
- Build the Linux AppImage on Ubuntu 24.04 to address a WebKitGTK startup crash with COLRv1 emoji fonts on Fedora ([#30](https://github.com/gitilla/gitilla/issues/30)). The AppImage may require a newer glibc. The `.deb` and `.rpm` builds remain on Ubuntu 22.04.

### Fixed

- **Split diff wrapped line alignment** ([#36](https://github.com/gitilla/gitilla/pull/36)): fixed WebKit doubling row height on wrapped lines in split view and aligned the overview ruler track with the central gutter.
- **History & Advanced Search** ([#36](https://github.com/gitilla/gitilla/pull/36)): file and folder filters now match nested paths case-insensitively (including leading `./`), off-screen matches scroll into view automatically, and `#` queries in the Command Palette are preserved when opening Advanced Search.

## [0.11.0] - 2026-12-24

### Added

- **Dedicated Issues section (GitHub, GitLab & Forgejo/Gitea)** ([#28](https://github.com/gitilla/gitilla/pull/28)): browse repository issues directly from a new **Issues** icon in the left navigation rail (and Command Palette) using existing forge connections.
  - Master-detail layout with state filters (`open`/`closed`/`all`), search, label and assignee filters (including unassigned), pagination, multi-forge remote switching, and Markdown rendering for descriptions and comments (task lists, code blocks, quotes, and safe links) plus **Open in browser**.
  - Git-native actions directly from any issue: **Create branch** or **Create worktree** with an automatic label-aware branch slug (e.g. `fix/142-...`, `feat/142-...`), and one-click **Copy / Insert `#N`** into the commit summary.

- **Split diff review** ([#26](https://github.com/gitilla/gitilla/issues/26)): follow matching changes with gutter connectors and synchronized scrolling, jump from the overview ruler, and navigate changes with the toolbar or Alt+Up/Down. You can also turn off connectors in the editor settings.
- Expand hidden lines between changes to see the surrounding code without leaving the diff.
- **Large diffs** can be loaded manually in fast mode when they exceed the automatic preview limit. The viewer renders only the visible rows and temporarily pauses split connectors and word-level highlighting. You can turn both back on in split view.
- **What's New** opens release notes after an update and is also available from the command palette and About settings. Automatic display can be disabled.
- The website now shows the Homebrew install command for Apple Silicon and Intel Macs.

### Changed

- The repository sidebar highlights the current branch in the theme accent color and uses guide lines to show nested branches. The more compact navigation rail groups views and tools in the default layout and preserves custom icon order.
- The toolbar uses lighter labels for Pull, Push and Stash and hides them when space is tight. Open the Stash menu to pop the latest stash.
- Generate now sits beside the commit description. The Commit button shows the staged file count, and Skip hooks stays visible when enabled, even with Options closed.
- The start screen loads less JavaScript. Gitilla loads the repository workspace when a repository opens and the diff viewer when you select a file to review.
- Local builds now use incremental TypeScript checks and Rust ThinLTO. Official GitHub releases retain full LTO.

### Fixed

- Public GitHub repositories now show pull requests even when no GitHub account is linked.
- Commit graph columns retain their manually set widths. The Branch / Tag column fits to its labels from the column menu or the overflow popover.

## [0.10.1] - 2026-12-24

### Added

- **Unified worktree workspace & contextual switcher**: linked worktrees now switch in place within a single repository tab via a contextual worktree bar (shown only on repositories with multiple worktrees), `⌘⇧W` / `Ctrl+Shift+W`, Command Palette commands, and smart branch/WIP jumps—preserving per-worktree terminal sessions, repository groups, and tab identity while keeping recent repositories uncluttered.
- **Worktree creation presets & ignored-file copy**: choose a configurable destination folder pattern (`../<repo>.worktrees/<name>`, `.worktrees/<name>`, or `../<repo>-<name>`) and optionally copy ignored files (such as `.env` or `.env.local`) from the main worktree with a live file preview, plus direct removal of the active linked worktree with automatic return to `main`.
- **AppImage update metadata & `.zsync` delta updates** ([#24](https://github.com/gitilla/gitilla/pull/24), closes [#16](https://github.com/gitilla/gitilla/issues/16)): Linux AppImage releases embed `X-AppImage-*` desktop metadata and Type 2 ELF `.upd_info`, and publish verified `.AppImage.zsync` artifacts alongside checksums and attestations.
- **Homebrew Cask distribution**: added automated Homebrew tap release dispatch (`brew install --cask gitilla/tap/gitilla`) and README installation instructions.

### Fixed

- **OS notification click navigation**: clicking a native desktop notification (macOS `UNUserNotificationCenter`, Linux `notify-send --action`, Windows WinRT `ToastNotification`, and web fallback) now focuses Gitilla, switches to or reopens the repository, selects the right provider and remote (GitLab or Forgejo/Gitea), and jumps directly to the finished pipeline/run or failed job log.
- **Worktree synchronization & performance**: status counting across worktrees runs in parallel, bulk `Fetch all` deduplicates worktrees sharing the same `.git` directory, branch changes update tab labels live, and removing a worktree closes any stale tabs pointing to it.

## [0.10.0] - 2026-12-23

### Added

- **Self-hosted Forgejo & Gitea support** ([#19](https://github.com/gitilla/gitilla/issues/19)) via direct REST API with personal access tokens stored in the OS keychain (no external CLI required).
  - Configure Forgejo or Gitea instances (including custom ports, sub-paths, HTTPS, and local HTTP) under **Settings → Pipelines → Forgejo / Gitea** with automatic HTTPS and SSH remote detection.
  - List, open in browser, and check out open pull requests (including from forks via `refs/pull/<number>/head`).
  - Monitor Forgejo / Gitea Actions workflow runs per branch, inspect job status and inline job logs, cancel active runs, and receive desktop notifications on completion or failure.
- **Release integrity verification** ([#23](https://github.com/gitilla/gitilla/pull/23)): GitHub Releases now publish canonical `SHA256SUMS.txt` checksums, keyless Sigstore/Cosign signature bundles (`SHA256SUMS.txt.sigstore.json`), and per-runner GitHub SLSA build provenance attestations (`gh attestation verify`) for all release assets.
- **`install.sh` SHA-256 verification**: the quick-install script verifies downloaded macOS archives and Linux AppImages against `SHA256SUMS.txt` over HTTPS (fail-closed by default, with `GITILLA_VERSION` pinning and `GITILLA_ALLOW_UNVERIFIED=1` opt-in for legacy pre-checksum releases).

### Fixed

- Passed Git history log revisions via stdin ([#22](https://github.com/gitilla/gitilla/pull/22)) to avoid Windows command-line length limits on repositories with many refs.

## [0.9.0] - 2026-12-22

### Added

- **Interactive Git bisect** ([#18](https://github.com/gitilla/gitilla/pull/18)) lets you find the commit that introduced a regression.
  - Start from the commit graph, repository menu or command palette, or continue a session started in the terminal.
  - Mark revisions as good or bad, skip commits and inspect the first bad commit or the remaining candidates.
  - Run the search in a separate worktree to keep local edits untouched. You can also limit the search to specific paths, follow first parents or use `--no-checkout`.
  - Copy and replay the bisect log, or prepare a `git bisect run` command for review in a new terminal.
  - Stop without forcing a checkout. Gitilla warns about commits left outside branches and tags.
- List and check out open GitHub pull requests, including contributions from forks.

### Changed

- Choose the remote, destination branch and upstream setting in a dedicated Push dialog.

### Fixed

- Restored ANSI colors in the integrated terminal when the desktop app blocked dynamic terminal styles.
- Workflow errors now use the selected language and list local files that block a merge.

## [0.8.0] - 2026-12-22

### Added
- **GitHub Actions pipelines alongside GitLab CI**: view and manage GitHub Actions workflow runs directly from the Pipelines workspace using your local `gh` CLI authentication (no tokens stored by Gitilla), supporting both `github.com` and GitHub Enterprise Server.
  - Browse workflow runs with status, workflow, and search filters, inspect job graphs (with automatic `needs:` dependency levels and responsive job cards), follow live step checklists for running jobs, read collapsible job logs with step jump controls, and trigger (`workflow_dispatch`), cancel, or rerun workflows and failed jobs.
  - Unified **Pipeline** settings section under Settings › Git with a `GitHub | GitLab` switcher, plus an onboarding card with one-click verification and automatic auth detection on focus.

### Fixed
- **Split diff wrapping**: removed vertical gaps between consecutive lines when one side wraps across multiple lines in Split view, and added hanging indentation so wrapped continuations align with the code column instead of sitting under the `+`/`−` gutter.

## [0.7.9] - 2026-12-20

### Fixed
- On Windows, opening or refreshing a repository could trigger a stream of Command Prompt windows. Background commands now run without opening a console, and rapid focus changes no longer trigger repeated refreshes. Terminals you open explicitly still work as before.

## [0.7.8] - 2026-12-20

### Added
- Gitilla now draws its logo from a commit graph while your workspace opens. Click or press a key to skip the animation. It stays off when your system requests reduced motion.
- The [Gitilla website](https://gitilla.github.io/gitilla/) now animates the logo into the interactive commit graph preview and redraws the navigation logo on hover or keyboard focus.

## [0.7.7] - 2026-12-18

### Fixed
- Sign the macOS app bundle with its bundle identifier so macOS can process notification permission requests.

## [0.7.6] - 2026-12-18

### Added
- Pipeline alerts now follow branch and tag pushes from Gitilla, including workflow pushes. With auto-watch enabled, open repositories also check for new push and merge request pipelines triggered by your connected GitLab account from the terminal or other clients.

### Fixed
- Gitilla now requests native notification permission on macOS 11 and later, presents pipeline banners in the foreground and reports delivery errors.

## [0.7.4] - 2026-12-18

### Added
- Browse changed files in commits and stashes as a folder tree or a flat list. Gitilla remembers the view and sort order across repositories and restarts, including in local changes.

### Fixed
- Pull preserves local merge commits and asks for confirmation before rebasing when branches have diverged.

## [0.7.3] - 2026-12-11

### Added
- **GitLab pipeline bell notifications**: arm a notification bell from the pipeline detail actions or directly from active sidebar rows to receive both native desktop notifications (macOS, Windows, and Linux) and in-app toasts when a pipeline finishes or fails, with quick actions to jump straight to the pipeline or the failed job log.
  - Background watcher keeps monitoring watched pipelines even when you return to the Graph or switch away from Gitilla, showing a subtle status dot on the Pipelines navigation rail icon.
  - Header bell popover lists active watched pipelines and persists preferences for notification trigger (*Passed or failed* vs *Failed only*), desktop notifications, and automatic watching when starting or retrying pipelines from Gitilla.

## [0.7.2] - 2026-12-07

### Added
- **Line-level stage, unstage, and discard in local diffs**: select individual changed lines or Shift-click ranges from line numbers or `+`/`−` gutters in Hunk, Split, and Inline diff views, then stage, unstage, or discard only the selected lines via hunk action buttons or the right-click context menu. Supports untracked, added, and deleted files as well as missing final newline transitions.

## [0.7.1] - 2026-12-06

### Changed
- **Lower RAM usage & smoother graph scrolling**:
  - Memoized `CommitGraph` layout, ref/sync maps, and offscreen branch tracking so scrolling and hovering no longer recompute the full commit graph or allocate temporary arrays across all loaded commits.
  - Made `CommandPalette` and `ThemeSettings` lazy when closed, building repository palette commands on demand only when the palette is opened.
  - Added bounded LRU caching for GitLab pipeline details and job logs, cleared inactive file/diff snapshots in `DiffPanel`, paused background 30s timers in inactive repository tabs, and unmounted closed GitLab/Workflows overlays when idle.
  - Lazily initialized i18n fallback regex tables and tuned integrated terminal defaults (disabled always-on xterm accessibility DOM mirror and reduced default scrollback to 2000 lines).

## [0.7.0] - 2026-12-06

### Added
- **Gitilla Workflows**: automate repeatable multi-step Git flows (such as `dev → int → main + Tag` or `dev → uat → prod`) from a new **Workflows** view in the navigation rail, the Command Palette (`⌘P`), and a header **Quick Run** menu for favorites.
  - Visual step editor with starter templates and 7 typed step types: **Promote branch** (`source → target` with pull, merge strategy `auto`/`ff-only`/`--no-ff`, and push), **Fetch**, **Checkout**, **Merge**, **Push**, **Create & push Tag** (with SemVer `Patch`/`Minor`/`Major` suggestions), and **Local command** (with template variables `{{branch}}`, `{{tag}}`, `{{repo_name}}`, `{{date}}` and stop-on-error).
  - Pre-flight dry-run preview showing working tree state, commits to promote, fast-forward eligibility, and explicit trust approval for shell commands stored in team-shared `.gitilla/workflows.json` files.
  - Built-in guardrails: automatic local stash & restore, return to starting branch on completion, live step progress, step retry on failure, and pause/resume on merge conflicts integrated with the native Conflict Tool.

## [0.6.6] - 2026-12-06

### Fixed
- **macOS Dock icon after update**: wait for the current process to exit before reopening the updated `.app` bundle via LaunchServices so macOS reuses the pinned Dock icon instead of spawning a temporary duplicate.

## [0.6.5] - 2026-12-06

### Fixed
- **Header update pill layout**: reserve the full compact toolbar width so opening many repository tabs scrolls the tab strip instead of overlapping the update pill.
- **Auto-updater download URLs**: pass the resolved release tag to `tauri-action` when uploading to a pre-created draft release so `latest.json` always points to valid versioned download URLs.

## [0.6.4] - 2026-12-06

### Changed
- **Release pipeline reliability**: pre-create a single draft release before the 4-platform build matrix runs so concurrent jobs always upload assets to the same release without race conditions.

## [0.6.3] - 2026-12-06

### Added
- **Dedicated About & Updates settings section**: moved app updates out of Interface into its own **About** (*Informazioni*) tab in Settings with app version, license, quick links (GitHub, Changelog, Releases), environment info copy, live update status, and configurable automatic check frequency (`15m`, `30m`, `1h`, `6h`, or manual only — default: on startup + every 30 min).
- **Main-screen update visibility**: clickable version chip in the bottom status bar (and Start page header) that opens About directly, plus an update status dot on the Settings gear icon in the navigation rail alongside the header update pill.

## [0.6.2] - 2026-12-06

### Added
- **One-line macOS & Linux installer**: added `install.sh` (`curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh`) to install the latest release directly without macOS browser quarantine prompts.

## [0.6.1] - 2026-12-06

### Added
- **In-app auto-updater**: Gitilla checks GitHub Releases automatically on startup and every 6 hours (plus manually from Settings › Interface and the Command Palette). When a newer signed release is available, a compact update pill in the header downloads the update with live progress and restarts the app in place, with a fallback link to GitHub Releases.

## [0.6.0] - 2026-12-02

### Added
- **Antigravity as an AI provider**: commit messages and commit explanations can be written by the local Antigravity CLI (`agy`). Gitilla also finds it in `~/.gemini/bin`, lists its models with `agy models` and shows the reasoning-level variants in the model menu. Timeout and startup errors now name the provider in use instead of always saying Codex.
- **Next open conflict**: the conflict tool header has a Next open button (also Alt+↓ and Alt+↑) that jumps to the next unresolved conflict, wrapping around, a thin progress bar of resolved conflicts and an "All resolved" badge when none are left.
- **Changes summary in the graph**: the work in progress row shows how many files are staged, unstaged and conflicted, plus the lines added and removed.

### Changed
- **Clone page redesigned**: cloning shows live progress by phase (connecting, counting, receiving, resolving) with percentages and transfer speed, can be cancelled, and can continue in the background in its own tab that opens the repository when done. The page checks the destination folder as you type, remembers recent parent folders and has advanced options for branch, shallow clone and submodules. The Git output can be shown on demand, with any password in URLs hidden. A clone that fails on an empty folder frees the folder so you can fix the URL and retry, and HTTPS credentials are asked as for push and pull.
- **GitLab pipelines view redesigned**: jobs are drawn as a stage flow graph with connectors and per-stage counts, a progress summary (running, pending, failed, passed), a filter by commit, pipeline id or SHA, and a log console that follows a running job live and can copy the log. Clicking a job again closes its log.
- **Compact header**: the search in the window header is a compact ⌘P button, Pull and Push form one group, and the toolbar fits narrower windows before wrapping.
- **AI commit actions as a split button**: in the commit form, Generate is a labeled button with a menu for the other AI actions, such as composing commits; the summary character counter takes less room.

## [0.5.0] - 2026-11-25

### Added
- **Stage a folder**: in the Tree view of the Changes panel, every folder has a button that stages or unstages all the files it contains, subfolders included.
- **Tooltips in the Changes toolbar**: its buttons show a tooltip on hover and keyboard focus, and a disabled button still says why it is disabled.
- **HTTPS remotes over SSH**: a Git account with an SSH key can reach the repository's HTTPS remotes over SSH as well.

### Changed
- **Branch order**: the checked-out branch keeps its place in the Local branches list instead of moving to the top; the checkmark marks it.
- **Quieter, clearer interface details**: the selected commit row spans the whole graph width and keeps the normal text color, "Stage all" and "Unstage all" look the same, the AI buttons in the commit summary are neutral, every disabled primary button is grey, and the empty command palette starts with navigation instead of Create file. In a merge, the conflict tool footer says Close, Abort merge asks for confirmation, the bar says why Continue is blocked and hides Show changes when the Changes panel is open. Small controls get a 24 px click area.
- **Sentence case labels and a wider conflict tool**: section headings (Local branches, Remotes, Tags…), table headers and month separators are no longer in capitals, and the conflict tool has a maximize button that gives it the whole window.
- **Tag order**: tags are sorted by the numbers in their names, so prefixes such as `v` or `release-` no longer decide the order (`v1.10.0` after `v1.9.2`). Tags without numbers go at the end. Applies to the sidebar, the worktree source picker and the new pipeline picker.
- **Title bar**: the logo is gone from the header (it stays on the empty start screen), the macOS window buttons are centered on the tab row, and the group switcher is borderless like an inactive tab.
- **Navigation rail**: all rail buttons share one size with centered icons, and the placeholder Connect GitHub entry at the bottom of the repository sidebar is removed.
- **Merge dialog with local changes**: the dialog says up front that local changes block the merge and offers Stash and merge and Show changes, instead of failing after you press Merge.

### Fixed
- **Stash and merge** from the Merge dialog keeps the branch you picked: the blocked dialog names it, the stash is labeled with it, and the merge that follows uses it instead of no branch or the one preselected from the command palette.
- **gh and glab tokens stay out of push and pull**: network commands and the HTTPS credentials page leave the gh and glab credential helpers out, so a token set up for pipelines no longer answers for pushes or ends up in the keychain. Git configuration files are not changed.
- **Conflict tool header at narrow widths**: the search field no longer covers the conflict counter; below 560 px of tool width search and undo move to a second row, and in the A/B pane headers the branch name shrinks before the title.

## [0.4.0] - 2026-10-28

### Added
- **Saved HTTPS credentials**: Settings › Git › HTTPS credentials lists the servers of recent repositories with the saved user name and where it is stored (Git's credential helper, the system keychain or only this session); passwords are never shown. Each login can be verified, changed or removed, through `git credential` so it works with the macOS Keychain and Git Credential Manager alike.
- **Manage remotes**: add, edit and remove remotes from the Remotes section (the + button or the right-click menu). A remote can have a separate push URL, can be fetched right after adding, and can receive every local branch and tag at once, for a new empty repository. Remotes that were never fetched are listed too.
- **Branch upstream**: right-click a local branch and choose Set upstream to pick the remote branch it tracks, change it or remove it.
- **Prune when fetching**: a new setting, on by default, removes at every fetch the remote branches deleted on the remote.
- **Fetch open repositories**: right-click a tab to fetch that repository or all open repositories at once; the second is also in the command palette.
- **GitLab forks and merge requests**: Fork on GitLab and add as remote, in the Remotes menu, creates your fork (or finds the one you have) and adds it as a remote. Pull requests in the sidebar lists the open merge requests and checks one out, adding the fork it comes from as a remote when needed.

### Changed
- **Multi-remote sandbox**: the sandbox includes a fork with several remotes for testing remote and upstream workflows.
- **Word wrap on by default** in the diff, file and editor views. A choice already saved in the settings is kept.
- **Diff options always visible**: word wrap and ignore whitespace are toggle buttons in the diff toolbar instead of a menu. In a narrow panel they show only their icon.

### Fixed
- **Fetching several remotes**: one remote that cannot be reached no longer keeps the others from updating, and a failed background fetch is shown on the fetch time in the status bar.
- **Ahead/behind in the graph** compares a branch with the remote branch it tracks, such as `upstream/main`, instead of always with `origin`.
- **Checking out a branch of another remote**: `upstream/master` next to a local `master` that tracks `origin` no longer fails with "a branch named 'master' already exists". The local branch of the same name is reused only when it tracks that remote branch or nothing; otherwise the checkout creates `upstream-master`.
- **Git servers on the local network (macOS)**: Gitilla now declares why it needs local network access, so macOS 15 and later can ask for the permission instead of silently blocking connections to a Gitea or GitLab on the LAN. Applies to the bundled app, not to `tauri dev`.

## [0.3.0] - 2026-10-27

### Added
- **AI commit composer**: compose commits with AI directly from the commit form.
- **Find bar** in the diff and file views.
- **Background fetch** of the active repository, with a hint on how fresh the ahead/behind counters are.
- **Repository tab status**: tabs show local changes and unfinished merges.
- **Conflict progress**: merges and rebases name the branches they join and show how many conflicts are left.
- **Push preview**: the push counter shows how many of the commits to push are already on a remote.

### Changed
- The commit composer was redesigned as a timeline with a commit editor.
- Graph period labels moved to the When column.
- Branch label text in the graph picks its color by contrast against the lane color.
- The file menu in the change lists is grouped, with destructive actions at the bottom.
- The reset dialog says what each mode changes and focuses the chosen mode.
- Destructive dialogs focus Cancel and keep one button order.
- The Stash and Pop labels stay in the toolbar until it is cramped.

### Fixed
- The conflict editor can take a side that has no lines, and taking a whole side resolves empty blocks.

## [0.2.0] - 2026-10-26

### Added
- **Worktree management**: worktrees are listed in the sidebar, with dialogs to create, remove, lock and prune them; worktrees with local changes show WIP rows in the graph, and their tabs are grouped.
- **HTTPS credentials prompt**: when Git needs a username or password for an HTTPS remote, Gitilla asks for them through its own askpass, which is now always used. User names in the prompt are decoded.
- **Open in external apps**: open files and the repository in external applications.
- **Rename remotes** from the sidebar context menu.
- **New themes**: Gruvbox Dark and Light, plus the Catppuccin flavors. Theme palettes were aligned with their upstream specs, and the theme picker draws an app preview for each theme.
- **Theme picker with live preview**: in the command palette as a vertical list, and in Settings as a compact select.
- **Branch labels in the graph** show local/remote icons and sync status.
- **New repository tab** with Cmd/Ctrl+N.
- **GitLab pipelines**: the branch or tag for a new pipeline is picked from the remote's refs.
- **Persistent log** of errors and performance, with an extended level.
- **Sandbox**: layout edge cases and a password-protected remote for testing.
- **Branch menu on graph labels**: right-clicking a branch label in the graph opens the same menu as the sidebar (checkout, merge, rebase onto, rename), with the commit's actions in a submenu.
- **Discard changes** from the file context menu.
- **Undo for destructive actions**: discarding all changes and deleting a branch can be undone; both dialogs show what will be lost before the click.
- **Rejected pushes are explained**, with pull and push offered before force push.
- **Rewriting published commits** asks for confirmation first, and rebase stashes local changes.

### Changed
- The start page was redesigned around a searchable repository list.
- The checkout stash choices are shown as rows, and bringing the changes along is the default.
- Nord and GitHub Light now match their official palettes.
- The graph, sidebar and tabs fit into narrow windows.
- Graph period labels sit in a fixed-width, left-aligned slot to the right of the commit column.
- The Unstaged and Staged lists are sized and split by their file counts.
- A single centered empty state is shown when there are no changes.
- The commit box stays anchored at the bottom when the description is open, and the description stretches to fill the composer.
- Split diff halves have equal widths; the diff toolbar stays on one row and keeps its layout mode buttons.
- Panel resize handles are drawn as a thin divider.
- The remote HEAD alias is hidden from branch lists and graph labels.
- Backend errors are sent as i18n keys so the UI translates them, and messages pick singular or plural wording from the count.
- Remaining UX audit items were polished.
- New G-zilla app icon, brand mark and favicon.
- The commit menu is grouped; drop, rebase and reset sit under the branch they rewrite.
- The checked-out branch is listed first in the sidebar.
- The multi-select hint in the graph disappears once multi-selection has been used, and is listed in the keyboard guide.
- The Unstaged/Staged split is softer, and files that move between the two lists fade in.

### Fixed
- Deleting a file from the changes list left its staged content behind.
- Resize handles stayed focused after a drag.

## [0.1.0] - 2026-10-23

### Added
- **AI commit messages via OpenRouter**: generate commit messages with any OpenRouter model, picked from a searchable model selector.
- **Explain commit with AI**: get an AI explanation of any commit; results are cached.
- **Auto-stash on checkout**: when local changes block a checkout, Gitilla offers to stash them first and optionally reapply them on the target branch. If the checkout fails, the changes are restored. The dialog is wide enough to keep its action labels on one line.
- **Branch checked out elsewhere**: when a branch is already checked out in another worktree, you can open that worktree, check out detached, or prune the stale worktree.
- **Bulk stash deletion**: select several stashes in the sidebar and delete them together.
- **Terminal tabs**: terminal tabs can be renamed and have a context menu.
- **Graph column header**: a fixed end column now closes the header row and holds the graph tools, with short dividers marking column boundaries.
- **Resizable pipeline list**: its width is remembered per repository.
- **Command palette**: available on the repository start page; blame and file history can be started without a selected file.
- **Panel error boundary**: a crashing panel is contained and offers a retry.
- **Windows support**: path handling and process spawning fixed across the backend, with setup notes in the README.

### Changed
- The terminal and the activity log are now tabbed panels.
- Sync and undo controls were reworked for consistency; sync counts sit beside their icons.
- Large and binary conflicts are resolved by picking a whole version, and the next conflict opens after saving.
- A popped stash is deleted once its conflicts are resolved.
- The pipelines page has denser list rows and shows the triggering commit's subject in the list and summary.
- Arrow keys move the pipeline selection instead of scrolling the list.
- Opening a recent repository from the command palette uses the current tab.
- Cmd/Ctrl+W closes only the active repository tab.
- Header actions and the account menu stay visible with many tabs open.
- Row selection in the graph snaps to rows, and panning stays inside the commit list.
- A selected commit beyond the loaded graph page is loaded in a single read.

### Fixed
- Crash when resizing a graph column next to the header end column.
- Pipeline arrow keys did not work while nothing had focus (WebKit does not focus clicked buttons).
- Pressing + with no repository open hid the open repository page.

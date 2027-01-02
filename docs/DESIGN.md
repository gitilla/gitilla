# Gitilla design guidelines

Rules for anyone (human or agent) changing Gitilla's interface. They come from the owner's decisions during the October 2026 redesign and match the code as of commit `8084601`; §8 (settings) and §10 (i18n) were brought up to date at `5fffe8e`. When a rule and the code disagree, follow the code that exists and flag the mismatch; don't silently "fix" either.

## 1. Principles

1. **The commit graph comes first.** Gitilla is read mostly through the graph. Any change that costs graph clarity (lanes, colors, labels, row height, horizontal space) needs a strong reason.
2. **Behave like VS Code.** When in doubt about a pattern (command palette, activity bar with switchable side views, context menus, settings layout, shortcuts), do what VS Code does. Users already know it.
3. **Native, quiet, graphite.** The app should feel like a macOS tool, not a web page: system font, neutral greys, color only where it means something.
4. **Anything that might be unwelcome is a setting.** If a new behavior could annoy someone, ship it behind a toggle (see §8). Things that are the foundation of readability stay fixed.
5. **Minimal changes.** Reuse existing components, tokens and helpers. Smallest diff that fully solves the task. No new dependency for a few lines. Don't refactor neighbors.
6. **Show, don't hide.** Unavailable actions stay visible and disabled, with a tooltip saying why.

## 2. Color

### Tokens
All colors are CSS custom properties. Never hard-code a hex value in a component stylesheet.

- Base tokens per theme are set from `src/themes.ts`: `--bg`, `--panel`, `--raised`, `--border`, `--text`, `--muted`, `--accent`, `--purple`, `--blue`, `--red`, `--green`, `--yellow`, `--cyan`, `--orange`, plus `--on-accent`.
- Derived tokens live in `src/themes.css` and are computed with `color-mix`: `--chrome`, `--selected`, `--hover`, `--accent-hover`, `--accent-border`, `--red-bg`, `--red-border`, `--green-bg`, `--green-border`, `--yellow-bg`, `--purple-bg`, `--blue-bg`, `--danger`, `--divider` (in `App.css`). If you need a new tint, add one derived token there; don't mix colors inline.
- A new theme only adds an entry to `themes` in `themes.ts`. Every derived token must keep working from the base ones. The theme test checks text contrast ≥ 4.5:1; keep it passing.

### The Gitilla theme
- Graphite neutrals (`#1c1c1e` / `#232325` / `#2c2c2f`), no blue-black, no mint.
- `--accent` follows the macOS system accent (`systemAccent: true` → `-apple-system-control-accent`, then `AccentColor`), with `#0a84ff` as fallback. Never assume the accent is blue.
- "Automatic" theme follows the OS: Gitilla in dark mode, GitHub Light in light mode.

### Where color is allowed
Color must carry meaning. Allowed uses:

| Meaning | Token |
|---|---|
| Selection, focus ring, primary button, active tab marker, caret | `--accent` (and `--selected`, `--accent-border`) |
| Branch identity in the graph and its labels | `--lane-*` |
| Added / ahead / success, the per-file Stage arrow | `--green` (`--green-bg`, `--green-border`) |
| Removed / destructive / error | `--red`, `--danger`, `--red-bg`, `--red-border` |
| Warning / diverged / over-length | `--yellow` |
| Pull/Push side with pending commits | `--accent` icon and count badge (blue by default), yellow when diverged |

Everything else is neutral (`--text`, `--muted`, `--border`). No tinted pills for every state, no decorative gradients, no colored section headers.

## 3. Commit graph

These are fixed rules, not settings:

- **HEAD's branch is always in the first lane** (leftmost). `layoutGraph` must not let a newer branch push it to lane 2.
- **Branch color comes from the branch name** (`branchColorIndex` in `src/graph.ts`): `main`/`master`/`trunk` get `--lane-0`, other names hash into `--lane-1…6`. A branch keeps its color across reloads, filters and panels. Never assign colors by discovery order.
- **Unnamed strands are grey** (`--lane-muted`): merged history with no ref on it.
- In the Gitilla theme the lane palette is separate from the accent (`--lane-0` amber, then teal, violet, coral, olive, sky, pink) so selection never looks like a branch.
- **Branch labels take their lane's color**; only the current branch's label is filled, others are outlined.
- **Narrow lanes**: 20 px without avatars, 34 px with author photos. Row height 36 px, 30 px compact. Graph column 112 px by default, enough for three photo lanes.
- **Merge commits always show the `git-merge` glyph** on a filled lane-colored node, also when author photos are on, so merges are easy to spot.
- **Automatic merges are quiet** (smaller/dimmer merge nodes) and **off-screen branch tips** are listed at the top of the graph with their name (or tag, or short SHA if unnamed). Both always on.
- The **Branch / Tag column stays**. Labels are connected to their node with a short line in the lane color, inside that column.
- **Columns fit the panel** (`fitGraphColumns` in `src/graphColumns.ts`): saved widths are preferences, Commit takes the spare room, and when room runs out the columns give way in a fixed order (Commit and Branch/Tag shrink, SHA hides, Author keeps only the avatar, Graph drops unused lane space, the date gets shorter) before the table scrolls. A column hidden for space says so in the column menu.
- **Labels in the Branch / Tag column are never clipped mid-word** (`src/refLabels.ts`). A name longer than 14 characters is cut in the middle and keeps its last words (`feat/stash-…menu-style`), because the end is what tells similar branches apart. Labels keep their full width from left to right; the last visible one may shrink, and the rest go behind a muted `+N` chip that opens a popover listing every ref on that commit (same labels, same double-click checkout and drag). The current branch comes first and always stays. Every label has the full name in its tooltip. Widths are computed from the mono font (0.6em per glyph), not measured per row, so it stays cheap with virtualized rows.
- The column is resizable like the others; **double-clicking its border fits it to the busiest row** (capped at 640 px) instead of resetting it. "Reset columns" still restores the default.
- The graph is virtualized (only visible rows ±20 are rendered). Any new per-row feature must work with spacer rows and must not measure off-screen rows.
- **Commit signatures** (`SignatureBadge.tsx`) are one small shield at the end of the Commit column, only on signed commits: green with a check when verified and the key belongs to the author and the committer, red when invalid or revoked, muted for everything else (key of someone else, unknown key, expired, not checked). They are read after the graph (`src/commitSignatures.ts`), so they never delay it.

Optional graph aids live in the **right-click menu on the graph header** (native Tauri `Menu`) **and in Settings › Graph**, all on by default and persisted: time separators (`gitilla.graphTimeSeparators`), hover-highlight of a branch, label-to-node links, commit signatures, merged local+remote labels (`gitilla.graphAids`). Both places read and write the one store in `src/graphPreferences.ts`, so a change in either shows at once in the other. New app-wide graph toggles go in both. Per-repository graph options (column visibility and order, author photos in nodes) stay only in the header menu.

## 4. Typography

- UI text: system font, `var(--sans)` (`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui`). Don't add Inter or any web UI font.
- Data: `var(--mono)` (JetBrains Mono, bundled at weight 400 only) for SHAs, branch and tag names, file paths, dates in the graph, the status bar, diffs and code.
- Sizes: 12 px is the default UI size; 11 px for secondary/metadata; 13 px for primary content and inputs; larger sizes only for page headings in Settings and the start screen. Avoid new in-between sizes.
- Weights: 400 and 600 (500 only where it already exists). Bold marks the active tab and headings, not random emphasis.
- No uppercase "eyebrow" labels or marketing copy: section headings (Local branches, Remotes, Tags), table headers and month separators are sentence case, written that way in the catalogs, never with `text-transform: uppercase`.

## 5. Shape, elevation, motion

- **Two radii**: `--radius-s` (4 px) for controls, rows, inputs, menus items, kbd; `--radius-l` (8 px) for dialogs, popovers and panels. `50%` only for avatars and dots. Don't introduce other values.
- **One shadow**: `--shadow-pop` for anything that floats (dialogs, menus, palette, toasts). Inset box-shadows are fine for selection bars and dividers; no other drop shadows.
- Borders are 1 px `--border` or `--divider`.
- Motion: `--motion-fast` (140 ms) for hover/state, `--motion-panel` (200 ms) for panels, easing `--motion-ease`. Every animation must stop under `prefers-reduced-motion: reduce`.
- Scrollbars are thin. Focus is always visible: `outline: 2px solid var(--accent)` with offset, via `:focus-visible` (never show hover-only affordances on mouse focus; use `:has(:focus-visible)` instead of `:focus-within` for those).

## 6. Icons

- Use the sprite: `<Icon name="…" size={…} />` from `WorkspaceControls.tsx`, backed by `src/assets/icons.svg`. Add new symbols to that sprite in the same stroke style (thin line, round caps). No emoji or Unicode glyphs (⌨ ▱ ⑂) as icons.
- Stage/unstage in file lists: arrow down to stage, arrow up to unstage, shown on row hover and keyboard focus.
- Repository panel rows (branches, remotes, tags): copy and rename are shown only on row hover and keyboard focus (`:has(:focus-visible)`), and take no room while hidden so names keep the full width.
- Icon-only buttons need `aria-label` and a tooltip.

## 7. Layout and chrome

- Default layout: activity bar on the left, repository panel, graph in the center, commit/changes panel on the right.
- Optional "Commit panel as a menu entry" (Settings › Layout): Repository and Commit become activity-bar entries sharing **one** side slot of the same width, one at a time, like Explorer/Search in VS Code. Clicking the active entry collapses it. Selecting Working directory never switches view by itself.
- Window header: by default tabs and actions on a single row next to the macOS traffic lights (title bar hidden, the row drags the window). No app logo in the header (it is in the Dock already); the traffic lights are centered on the row (`trafficLightPosition` in `tauri.conf.json`) with 16px before the flat, borderless group switcher. Setting "Tabs and actions on one row" off puts search, Pull/Push, Stash and avatar on a second row, with the search **centered on the window**.
- Tabs must read as real tabs: icon, name, close button; the active one has a filled background, bold name and the branch switcher attached (`repo / branch ▾`). Inactive tabs are grey.
- **Repository groups** (`src/repoGroups.ts`, `src/RepoGroupViews.tsx`): related repositories (e.g. microservices) open together without a workspace file. A group is only a name and a list of paths, saved in `gitilla.repoGroups`; nothing is written into the repositories. The **group switcher** sits before the tabs (`shop 5 ▾`): the bar shows only the active group's tabs, in the group's order, or the ungrouped tabs under "Ungrouped", so it never grows with the number of groups. Other groups' tabs stay loaded. Switching group opens its repositories that aren't open yet; activating a repository of another group (palette, Ctrl+Tab, closing a tab) switches group with it. ⌃1…⌃9 pick groups in the switcher's order. Groups are created from the open tabs or from a folder (its direct child repositories) in a `.git-dialog`.
- The **group view** is an activity-bar entry (layers icon) sharing the repository panel's slot: each repository's branch (lane color), ↑/↓ against its upstream and local changes, from one `git status --porcelain=v2` per repository (`repository_group_status`). Fetch runs on every repository; Pull is fast-forward only and runs on the ones behind, with one toast for the successes and one error toast per failure. Deleting a group only forgets it, with Undo in the toast.
- **Start page & linked project folders** (`src/StartPage.tsx`, `src/linkedFolders.ts`, `scan_project_folder`): the start page keeps two full-width layers — closed **Recent repositories** (up to 6 rows) above collapsible, reorderable **Linked project folders** saved in `gitilla.linkedFolders` (pointer-event drag + hover/focus ↑/↓ buttons, A–Z hairline 3-column preview of the first 6 repositories, and a dedicated full-page folder view with scoped `⌘F` search, a "With changes" filter, Refresh, and Unlink with Undo in the toast). Repository groups stay in the window header switcher (`GroupSwitcher`) and command palette rather than duplicating a panel on the start page. Opening, dropping, or pasting a container folder with child Git repositories prompts in a `.git-dialog` to link it instead of failing. Local statuses load in small batches via `repository_group_status` without running `git fetch`.
- Pull and Push are one icon-only group with the ahead/behind counts in a small chip right beside each icon (never on top of it, so the arrow stays readable); only the side with work is colored, yellow when diverged. No upstream → "Publish branch".
- The author is shown as an avatar only; name and email in tooltip and menu.
- Don't repeat information already visible elsewhere (e.g. no "Current branch: main" in the graph header).
- Panel widths are resizable and persisted per repository (`gitilla.layout:<path>`).
- Up to 1150 px the repository panel floats over the graph: it starts closed whatever the saved layout says, a veil (`--scrim`) covers the rest, and a click outside, a commit or Esc closes it.
- Inactive tabs do not reserve room for the hidden close button; tabs keep readable widths (capped per tab, with room in the active tab for both repository and branch) and scroll horizontally once the actions reach their minimum width, via trackpad, vertical mouse wheel or a 3 px hover scrollbar, with edge fades marking overflow.
- **Changes panel** (`WorktreePanel.tsx`, `CommitForm.tsx`): one 36px title row ("Changes" + count) with icon-only actions (create, stash selection, discard all, sort, list/tree), muted and red only on hover for discard. Unstaged / Staged are flat sections, not boxes: 28px header with chevron, name, count pill and a neutral stage/unstage-all arrow; 26px rows with the file name then its folder in muted 11px. The S/U hint lives only in the empty Staged list. The composer has no heading (branch is in the tab): summary field with the counter only while typing and the generate button inside, Amend and Options (skip hooks, signed commit) on one row, with a muted shield beside Options while signing is on, and a primary button that names the action (`Commit`, `Stage all and commit` when nothing is staged, `Amend last commit`) with ⌘↵ inside. Disabled primary is grey, not faded accent: `.primary:disabled` in `App.css` applies everywhere. Group actions (Stage all / Unstage all) are the same neutral pill. The AI buttons in the summary field are muted icons, not colored. The keyboard focus ring wraps the whole file row, stage arrow included. The bottom status line appears only for conflicts, errors or bare repositories.

## 8. Settings

Reference: `ThemeSettings.tsx`. Follows VS Code's settings layout so every preference lives in a predictable section rather than mixed catch-all tabs.

- **Layout**: left sidebar with **Search settings** on top (focused on open, ⌘/Ctrl+F refocuses it, Esc clears it before closing) and the sections below; the page on the right shows one section: heading 17px/600, one muted line, then a `.settings-group` (bordered `--radius-l` box on `--bg`) of rows.
- **Sections and what goes where** are declared once in `settingsSections` (`ThemeSettings.tsx`), grouped in the sidebar under muted 11px headings and ordered from the whole app, to the repository window (top to bottom), to Git:
  - *Whole app* › **Interface** (`general`): language, theme, zoom, extended logging and the error and performance log, external editor and terminal commands.
  - *Repository* › **Layout** (`layout`): bars and panels of the window (tabs and actions on one row, group worktree tabs, commit panel as a menu entry).
  - *Repository* › **Graph** (`graph`): compact graph and the graph aids (also in the graph header menu, §3).
  - *Repository* › **Editor and diff** (`editor`): syntax highlighting, line numbers, font, font size, tab width, word wrap.
  - *Git* › **Commit and push** (`git`): background fetch and prune, skip hooks, AI provider, model and reasoning, OpenRouter key, commit message and explanation prompts, explanation cache.
  - *Git* › **GitLab** (`gitlab`): `GitLabSettings`.
  - *Git* › **Git accounts** (`accounts`): `GitAccountSettings`. "Use local SSH agents" in the account editor replaces the key file picker with the keys of all the SSH agents found, without naming the agents. Slow agents do not hold up the list: a line below it says when they are still awaited or did not answer. Keys with the same name show their fingerprint. With a chosen key a connection never falls back to another agent key; "Any key" leaves the choice to the SSH configuration and never tries the other agents. The option is per account, so personal and work repositories can use different keys.
  - *Git* › **HTTPS credentials** (`credentials`): `GitCredentialSettings` (saved credentials: show, edit, remove).
  Sections with their own manager (GitLab, accounts, credentials) also appear as one row in the search results with a button that opens the section.
  Rows inside a section go from the broadest effect to the most specific (graph: row height, then time separators, hover, label links, merged labels). A new section or row must fit this order rather than being appended at the end.
  A new preference goes in the section that answers "what does it change", never in a new catch-all.
- **Setting rows** (`.setting-row`): title 13px/500 and one muted 12px sentence on the left, the control right-aligned. Every row is declared once in the `rows` list in `ThemeSettings.tsx` (`id`, `section`, `title`, `description`, `keywords`, `control`, optional `modified` / `onReset`), so section pages and search results always show the same row. `wide` rows (theme) put the control under the text.
- **Controls by kind**: on/off → native checkbox (accent), the only boolean control in Settings; a few exclusive values → `.dialog-segments` (language, tab width); numeric steps → stepper (zoom, font size); longer lists of values → `.settings-select` (background fetch interval, font, AI provider and reasoning) or `SearchSelect` when the list is long enough to need a filter (AI model); free text → `.settings-command-input` / `.settings-textarea` (external commands, prompts); visual choices → preview cards (themes); lists of things → their own manager (GitLab, accounts, credentials). No `<select>` for two or three options.
- **Modified rows** (value differs from its default) get the 2px accent marker on the left, like VS Code, and an undo icon to restore the default.
- **Search** (`src/settingsSearch.ts`): every word must appear in the row's title, description, keywords or section name, ignoring case and accents; matches are highlighted with `--yellow-bg`/`--yellow`. Results are grouped by section with its icon; the sidebar shows a count per section and dims sections without results; clicking a section clears the search. Give every row a `keywords` key (e.g. `settings.zoom.keywords`, `settings.git.autoFetchKeywords`) whose text in both catalogs lists the words people might type that aren't in the title.
- Defaults keep the current look. A new opt-in behavior defaults to off unless the owner said otherwise; a new graph aid defaults to on.
- Persist in `localStorage` under a `gitilla.*` key, always inside `try/catch`, and the UI must work when storage throws. App-wide panel options go in `gitilla.panelPreferences` (`src/panelPreferences.ts`); validate each field when reading. A preference that is also toggled outside Settings uses a shared store (like `src/graphPreferences.ts`, `useSyncExternalStore`) so both places stay in sync.
- If you change a default for existing users, rename the key rather than writing a migration.
- Changes apply immediately, no restart, no Save button.
- **Zoom** scales the whole interface like browser zoom (native webview zoom via `setZoom`, CSS `zoom` outside Tauri), in fixed steps from 50% to 200% (`src/zoom.ts`), saved in `gitilla.zoom`. ⌘/Ctrl + `+` / `-` / `0` work everywhere, text fields included, and the same actions are palette commands.

## 9. Interaction patterns

### Popups and dialogs
- Centered popups are native `<dialog>` opened with `showModal()`.
- **Clicking outside closes them** (`src/dialogBackdrop.ts`, global): it fires `cancel` like Escape, so each dialog's `onCancel` guard still applies (busy operations, unsaved conflict choices). A drag that starts inside never closes it.
- Esc closes, focus returns to the control that opened it.

### Feature tour
- Offer the tour once on first launch (starting on the start screen, right after the startup animation) without stealing focus, keeping the invite visible until explicitly started or dismissed. Keep it available in the palette, Keyboard Help and About.
- Run the real workspace inside the isolated tour frame. Install memory-only storage before loading app modules and use the shared demo IPC fixture. Keep each step reversible, label the demo and anchor the guide to the relevant control. Never run commands against the user’s repository.

### Dialog style (`.git-dialog`, `src/RepositoryDialogs.css`)
Reference: `BranchDialog.tsx` (Checkout / Create / Rename / Tag / Reset).
- **Shell**: 440px wide, `--radius-l`, `--shadow-pop`, `::backdrop` `var(--backdrop)`, 16px padding. Same density as the rest of the app, not a web form.
- **Header**: 26px glyph tile (`.dialog-glyph`, icon on `--raised`) + title 13px/600 + one muted 11px line of context (`On main`, `From feature/x`, `at commit a1b2c3d4`). Branch names in the header use their lane color (`--lane`).
- **Sizes**: labels 11px muted, inputs 30px high at 13px, footer buttons 28px high at 12px. No 18px titles, no 11×20 buttons inside dialogs.
- **Pick from a list, not a `<select>`**: references, branches and tags go in a filterable list (`.ref-picker`): search field with fuzzy highlight, groups (Local / Remote / Tags) with small sentence-case headings, 28px rows with lane dot, mono name and a muted right-side detail (`current`, `create local`, `detached HEAD`). ↑↓ moves, Enter confirms, double-click confirms. A sensible row is preselected (e.g. not the current branch).
- **Related operations are segments**, not a select: `.dialog-segments` with `aria-pressed` buttons (Checkout | Create branch | Rename).
- **Modes are radios with a one-line explanation** (`.reset-modes`), the risky one marked `.is-danger`.
- **Reset from the graph**: the commit context menu has a *Reset current branch to this commit* submenu (Soft, Mixed, Hard…). Soft and Mixed keep every change and run at once, with a toast and Undo; Hard opens this dialog with Hard preselected and the number of files whose local changes will be discarded. The backend refuses a hard reset without `confirmed`.
- **Notes by severity** (`.dialog-note`): neutral info on `--raised`, `.is-warning` yellow (e.g. detached HEAD), `.is-danger` red (data loss). One short sentence, with the info icon.
- **Footer**: bar with top divider; optional keyboard hint on the left (`.dialog-hint`, `<kbd>`), Cancel then the primary action on the right. **The primary button names the action only** (`Checkout`, `Create branch`, `Merge`), never a generic "OK"/"Confirm" and never the target: the target lives in the header or the fields.
- **Danger**: when the chosen option loses data, the primary becomes red (`.dialog-danger`) with an explicit label (`Reset hard`) and a `.is-danger` note says what is lost and that it can't be undone.

### Command palette (⌘P / Ctrl+P)
- Every user-facing action should also be a palette command, registered in `RepositoryWorkspace.tsx` with `id`, `label`, `group`, `icon`, optional `shortcut`, `disabled`, `danger`.
- Fuzzy matching with highlighted letters (`src/fuzzy.ts`); results ordered by usage count (`gitilla.commandUsage`), then base order. With an empty query the most used commands come first, then navigation (Go to) and branch commands; file actions such as Create file are never the preselected first row.
- `@` searches branches, `#` searches commits.
- **The palette is the only search box.** There is no second magnifier elsewhere. `#` also searches the whole history through git (`repository_search_commits`), not only the loaded commits. ⌘↵ or "Filter graph…" hands the query to the graph filter, a closable strip above the graph that dims non-matching rows and steps through hits (↵ / ⇧↵). ⌘F opens the palette on commits, or goes back to the strip while it is open.
- Graph refresh and options sit at the right of the line above the column headings, not in a toolbar row of their own. The current repo / branch context is shown next to the input.
- Groups with icons, shortcut shown on the right, list height grows with results up to the window.

Branch labels in the graph switch branches on double-click; Enter/Space provide the keyboard equivalent. Single-click selection and merge dragging keep their existing behavior. Checkout uses the shared backend protections and is disabled during Git operations; the current branch is a no-op.

### Context menus
- Graph rows and graph header: native Tauri `Menu` (`showMenu` in `HistoryGraph.tsx`). File lists: the in-app `role="menu"` popover pattern (`file-stash-menu`) with keyboard support (Shift+F10, arrows, Esc).
- **Merge choices:** branch context menus and drops offer "Fast-forward Y to X" (pointer only, `--ff-only`) when HEAD is an ancestor of X, plus "Merge X into Y" (always a merge commit, `--no-ff`); these run at once. The palette and toolbar Merge dialog keep fast-forward-when-possible.
- Branches (graph labels and repository-panel rows) can be dragged onto the current branch, in the graph or the panel, to merge them: `src/branchDrag.ts`, pointer events with a 6 px threshold and drop targets marked `data-merge-target` (WebView HTML5 drag-and-drop is unreliable).
- **Branch folders:** Local branches and Remotes are grouped into collapsible folders by their `/` segments (`feat` › `settings-layout`, `origin` › `HEAD`, `main`); rows show only the last segment, with the full name in the tooltip. Each folder has its own eye toggle (shown on hover/focus, always shown when off) that hides or shows every branch inside it in the graph; a fully hidden folder is dimmed. The flat/folder switch is "Group into folders" in the right-click menu of the section headers and folder rows (native `Menu`), on by default and persisted per repository (`refTree` in `gitilla.layout:<path>`); folder open state is persisted like other sections (`refs:<kind>:<path>`). Grouping is `buildRefTree` in `src/refTree.ts`.
- **Commit explanation:** the commit context menu has *Explain commit with AI* — *Explain N commits with AI* when several are selected with ⌘/Ctrl or Shift, the same selection cherry-pick and squash use. The same action is in the palette and as a sparkles button in the commit details header. The reply opens in a 620 px `.git-dialog` (loading, error with Retry, Markdown with Copy / Regenerate / Close). Read-only: it never touches the working tree, so it is never disabled during Git operations and needs no confirmation.
- Stashes: right-click a stash row in the graph for Apply (keeps the stash), Pop and Delete; the toolbar Pop has a chevron with Apply/Pop of the latest stash.
- **Toolbar dropdowns** (Pull mode, Stash Apply/Pop) are the in-app `.pull-menu` popover: 6px padding on `--raised`, `--shadow-pop`, one muted line of context on top, rows with label and a muted detail on the right, arrow keys/Home/End, Esc returns focus to the chevron. Don't use a native `Menu` there; native menus are for right-click on the graph.
- **Unimplemented or unavailable items are shown disabled, never hidden**, with a tooltip/title explaining why (e.g. "Open on GitHub" without a GitHub remote, "Restore file" on a deleted file). Existing "WIP" buttons stay as they are.
- **File panel tabs** (Diff, Code, Preview, History, Blame) all live in the same `DiffPanel`, in the center where the graph is: switching tab keeps the tab bar and the file header and only swaps the body, never opening a separate or full-screen view. Full screen is only the maximize button. Blame of a local file reads HEAD and says local changes are not included. **History** has one header only (the file panel's): the revision list on the left (count and anchor SHA on top, one-line subject, then short SHA · author · relative date) and the chosen revision on the right without its own file header, maximize or close; "Show commit in graph" is an icon at the end of its toolbar.

### Merge conflict tool
Reference: `ConflictResolution.tsx`, rendered by `DiffPanel` in place of the diff. Selecting a conflicted text file (also one already selected) opens it in the center, where the graph is, like any diff, never as a modal or full screen. Closing or saving deselects the file and the graph comes back; binary and image conflicts keep the diff notice. Picking between the two sides should be obvious and the tool should match the visual language of the rest of the app.
- **Layout**: header (glyph, title, path; conflict navigator in the middle; search, undo, redo, maximize and close on the right). Maximize is the diff panel's full-window toggle, so both sides get room for long lines, A | B panes, the output, and a footer (shortcut hints left, state and Reload / Close / Save and mark resolved right). Esc closes. Leaving with unsaved choices asks with the shared `ConfirmDialog` (Cancel / red "Discard and close"), never with inline text replacing the editor.
- **A and B panes**: A is current (`ours`), B incoming (`theirs`). Each pane header has the A/B tag, the title and the branch Git wrote after the markers (muted mono name, no lane color: A/B already carry the side colors), a tri-state checkbox for all blocks of that side and a ghost "Use whole file". Both sides are one CSS grid in one scroll container, so rows align and scroll together. Rows are 22 px, numbers sit in a `--chrome` gutter like the diff panel, and text is syntax-highlighted with the diff panel's token colors.
- **Conflict bar**: one bar across both panes per conflict. The A half has "Take block A" (toggle, label and line count) and "Conflict N" with its state (Unresolved in yellow, Resolved in green). The B half has "Take block B", the order toggle "A then B" / "B then A" (shown only when both sides are picked), and "Neither" (an explicit empty result).
- **Pick toggles, not form checkboxes**: a real `<input type="checkbox">` (keyboard and screen readers) laid transparent over an 18 px mark in the side color: a faint "+" when not taken, filled with a check when taken, a dash when partly taken. On lines the empty mark has no border, so the gutter reads as code, not as a form; block and pane toggles keep a thin side-colored border.
- **Lines**: each changed line has its toggle in the left gutter and the whole row toggles it. Unpicked lines get a light side tint; picked lines get a stronger tint and a 3 px side marker. Once a block is resolved, unpicked lines fade. Paired lines that are edits of each other mark the changed words. The shorter side of a block shows the hatched gap of the split diff.
- **Unticking every line of a block makes it unresolved again** (markers come back in the output). Only "Neither" resolves a block to nothing.
- **Side colors carry the origin**: A is `--blue`, B is `--purple`, unresolved is `--yellow`, always paired with the A/B letter.
- **Output**: an editable textarea with transparent text over a mirror that draws syntax colors, the origin tint per line and a fixed line-number gutter, plus a legend next to "Output". Typing switches to manual mode: tints and checkboxes turn off and "Discard manual edits and return to line picks" brings back the line choices.
- **Navigation**: ↑/↓ (outside text fields) and the header arrows move between conflicts, and the output scrolls to the same block. A ruler right of the panes marks every conflict (yellow open, green resolved), and you can click a mark to jump there. ⌘F searches both panes (Enter / ⇧Enter step through matches), ⌘Z / ⇧⌘Z undo and redo line choices, and ⌘S saves.
- Save stays disabled while any marker remains.

### Undo and redo
Reference: `UndoControls.tsx` (toolbar, palette, ⌘Z / ⇧⌘Z) and `src-tauri/src/undo.rs` (journal).
- **Undo** and **Redo** sit in the toolbar before Pull/Push as icon-only buttons (the tooltip names the action). ⌘/Ctrl+Z undoes, ⇧⌘/Ctrl+Shift+Z (and Ctrl+Y) redoes, outside text fields and dialogs; the conflict editor keeps ⌘Z for its own line choices. Both are palette commands too.
- The tooltip names the operation and lists what will change (`main: a1b2c3d4 → 9f8e7d6c`, "Delete branch feature"); unavailable steps stay visible and disabled with the reason.
- Supported, only when started from Gitilla in this app session: commit, amend, checkout, branch create/rename/delete (local part), tag, reset, merge and fast-forward, rebase, cherry-pick, revert, pull, stash creation and stash deletion. Operations stopped on conflicts are recorded when Continue completes them. Apply/Pop stash, discard, restore, hunk staging, fetch and push are not undoable.
- The backend records HEAD, local branches, tags and stashes before and after each operation. A step runs only if every ref it touches is still where the operation left it; otherwise it is disabled ("Repository has changed…"). It never discards local changes: the checked-out branch goes back with `reset --soft` (commit, amend), `--mixed`, or `--keep` (merge, pull, rebase, hard reset), which refuses to overwrite local edits.
- **Hard reset keeps what it discards**: before resetting, the staged and unstaged changes to tracked files are saved with `git stash create` (no stash entry is added). Undo moves the branch back and reapplies them with `stash apply --index`, and is disabled while there are new tracked changes; Redo saves the current changes again and resets hard. A hard reset to HEAD, which only discards changes, is recorded too. Untracked files are never touched.
- **Pushed commits are never undone silently**: when a step removes commits that a remote-tracking ref already contains, a `ConfirmDialog` names the remotes and says the remote stays unchanged. Gitilla never force-pushes for an undo.
- Result is a toast ("Undone: Commit \"…\"") with the opposite action; failures are error toasts with the Git text.

### Destructive actions
- Red (`danger: true` in the palette, `--danger`/`--red` buttons), and always behind a confirmation dialog that says what will be lost and that it can't be undone (e.g. Discard all changes, hard reset, drop stash, restore file over local changes).
- Disable them during conflicts, merges/rebases, running operations, or when there is nothing to act on.
- The backend must refuse the destructive path without the explicit confirmation flag.
- **Force push only after confirmation**: a push the remote rejects as non-fast-forward opens a `.git-dialog` (red `Force push`, Cancel focused) that counts the remote commits that would be lost. The force push uses `--force-with-lease` with the remote-tracking commit shown in the dialog, so newer remote work is never overwritten; without a fetched remote-tracking branch the rejection stays an error toast.

### Working directory file editor
- Create, edit and delete are available in the file list context menu and command palette; the file toolbar also has a Create file button. A compact `.git-dialog` asks for a repository-relative path. Creating uses an existing parent directory and never overwrites an existing file.
- Text editing opens in the center in place of the graph, using the diff header, `--mono` and a plain editable textarea. The header identifies the working directory version and unsaved changes; the footer offers Cancel and Save/Create file. Cmd/Ctrl+S saves and Escape closes. Unsaved edits use the shared `ConfirmDialog` before closing.
- Opening the editor reserves app mutations and repository/window closure until it is saved or closed. Switching repository tabs preserves the draft. Saving closes the editor and refreshes file status and diff; it never stages changes. External edits prevent saving over a stale version, retaining the draft for copying.
- Delete uses the red primary action in a confirmation dialog, explicitly explaining that deletion is permanent and Git cannot recover untracked files or uncommitted changes. The backend requires `confirmed`; the index is unchanged.
- The editor supports UTF-8 text up to 4 MiB and 10,000 newline characters, preserves uniform CRLF endings and existing file permissions, and rejects symlinks, special files, Git metadata and nested repositories. File mutations are unavailable during Git operations and conflicts.

### Text selection
- Text people read is selectable; controls are not. `body { user-select: none }` keeps buttons, tabs, menus, list options and graph rows from highlighting on Cmd/Ctrl+A or a stray drag. Selection is re-enabled (`App.css`) for inputs, the commit details panel, diff and file preview content (line numbers and +/− stay unselectable), the terminal, and every message: alerts, statuses, toasts, errors, notes, hints and dialog text. New messages get it by using `role="alert"`/`role="status"` or those classes so readable text stays selectable.

### Feedback
- **No full-width message banners** (grey text across the window with a Close button) — they are hard to notice and out of style. Pick by what the message is:
  - **Result of an operation** (done, failed): `showToast()` in `src/Toasts.tsx`. Success is one line; a failure has a `title` (`Push failed`, `Merge failed`) and the Git text as detail, red border, and stays until closed. Never hand-roll a toast element: Push, Pull, Stash, Diff, account and commit operations all use `showToast()`. Toasts render in `ToastSlot`, so they **stack bottom-left**; max 3 visible; 3 s by default, 8 s with an action (e.g. "Undo commit", "Show conflicted files").
  - **A precondition the user can fix** (e.g. local changes blocking a merge): a `.git-dialog` with an `.is-warning` note saying why, a secondary way to look (`Show changes`) and the fix as primary action (`Stash and merge`).
  - **A state that lasts** (merge, rebase, cherry-pick or revert in progress): the `.operation-bar` under the toolbar: glyph tile, title, one muted line, actions on the right with the safe next step as primary. Accent marker, yellow when there are conflicts. When the primary is disabled, the muted line says why (never only a `title`). "Show changes" is hidden while the Changes panel is already visible. "Abort merge" asks for confirmation with `ConfirmDialog`.
  - **Bisect recovery** uses a notification with `duration: null` so users can copy commit IDs after returning to their branch.
  - **Git bisect** starts from the repository menu, command palette or graph. The dialog previews the proposed bad and good revisions before checkout. Keep classification in the operation bar, use Details for the log, candidates and automation, and replace classification with the result once Git finishes. Preparing a test opens a fresh terminal with the command ready for review. Only Enter starts it.
  - **A panel that can't load its own content**: an inline `.error` inside that panel, with Retry when it can be retried.
- Loading states use `Skeleton` rows, not spinners over the graph.
- Commit message: length bar turns yellow past 50 chars, red past 72.

## 10. Copy and i18n

- Every visible string goes through `t()` from `src/i18n.tsx`. **Keys are semantic English identifiers** grouped by area (`changes.stageAll`, `merge.notStarted`, `settings.git.autoFetch`), never the Italian or English text. Add the key to **both** `src/locales/it.json` and `src/locales/en.json` in the same change; Italian is the default language, English is picked from the saved choice or the system language (`resolveLanguage`).
- Shared words live under `common.*` (`common.repository`, `common.graph`); reuse them instead of adding a near-duplicate key.
- **Plurals**: a key with `{count}` holds the general (`other`) form; `<key>_one` (and the other CLDR categories) override it where the language needs it (`pluralForm` in `i18n.tsx`, checked by `plurals.test.mjs`). Don't build plurals by hand in components.
- **Backend messages are coded**: Rust returns `app_error!("<key>", …)` (`src-tauri/src/app_error.rs`), a key plus parameters, and the frontend shows it with `message()` / `localizeMessage`. Nested errors travel as the `error` / `detail` parameter and are translated too; Git output, paths and other parameters stay as they are. Every key used by the backend must exist in both catalogs (`backendMessages.test.mjs`). Never match on translated text to recognize an error.
- Tone: short, plain, sentence case, no exclamation marks, no marketing. Buttons say the action ("Discard all changes", "Restore file from this commit"), mirroring VS Code wording where an equivalent exists.
- Paths, Git output and repository content are never translated.
- Dates in the graph are relative ("2 hours ago"), then absolute with the year only when it differs.

## 11. Accessibility

- Keyboard reachable everything; visible focus; `aria-label` on icon buttons; menus use `role="menu"`/`menuitem`; dialogs use `aria-labelledby`.
- Don't rely on color alone: pair it with an icon, label, count or tooltip (ahead/behind numbers, "Coauthor" label, danger text).
- Keep text contrast ≥ 4.5:1 in every theme.

## 12. Before you hand off

- `npx tsc --noEmit`, `npm test`, and for Rust changes `cargo test` in `src-tauri`.
- For visual changes, attach a screenshot (the `tests/graph-preview.html` harness renders the graph with sample data).
- Update or add tests when you change graph layout, colors, row sizes or parsing.
- Don't commit unless asked. Commits never include `Co-Authored-By` or Claude/session attribution lines.
- If you add a pattern not covered here, add it to this file in the same change.

## 13. Test mode

- `npm run sandbox` (`scripts/sandbox.mjs`) builds a throwaway repository in a temporary folder, with a local bare `origin` and a colleague clone, then starts `tauri dev` on it and deletes the folder when the app exits. `--senza-app` only builds it.
- Before every fetch or pull, `remote.origin.uploadpack` runs a hook that pushes a new colleague commit on `main` and on the checked-out branch, so a pull always brings something.
- A second tab, `ricettario-conflitto`, is a linked worktree stopped in a conflicted merge, to try the conflict editor: `README.md` (one line), `src/ricette.js` (one block of different lengths), `src/carrello.js` (four conflicts: adjacent constants, a function deleted on one side, rewritten bodies with word-level edits, different functions added at the end) and `src/i18n.js` (modified here, deleted there). The main tab has local changes, which block merges.
- Layout edge cases: the main tab has a staged rename (`src/dettaglio.js → src/scheda.js`). `archivio-ricette-regionali` has six unmerged branches with long names (a wide graph that must still fit the panel), 200 untracked files against 3 staged ones with a rename (the list split by file count), and its long name tests tab growth. `progetto-vuoto` has no commits.
- Force push: `riscrittura/menu` was pushed and rewritten locally, so Push opens the force push confirmation (two remote commits lost) and confirming it succeeds. `riscrittura/prezzi` is rewritten too, but the colleague pushed on it after the last fetch: the confirmation opens and the lease then refuses the force push.
- Multiple remotes: `ricettario-fork` is a clone of your fork (`origin`) with `upstream` (the original project) and two colleagues' forks. `main` is three commits behind `upstream/main`, `upstream` has `release/1.x` and tag `v1.0.1`, `origin` has `esperimento/foto` (remote only) and `feature/menu-vegano` (one local commit to push), `revisione/allergeni` tracks `sara/fix/allergeni`, `sara/main` has a commit of its own (checking it out creates `sara-main`, since `main` tracks `origin`), and `luca` is not fetched yet.
- Checking out a remote branch reuses the local branch of the same name only when it tracks that remote branch or nothing; otherwise it creates `<remote>-<branch>`.
- The app side is `src/sandbox.ts`, loaded only when `VITE_GITILLA_SANDBOX` is set: settings stay in memory and only the fake repositories open. Keep test-mode logic there, not in components.

## 14. Repository tools and activity

- Terminal and Activity Log share the bottom tools panel, with the existing horizontal resize handle and height saved per repository. Opening the Activity Log does not start a shell. Hiding either view preserves terminal sessions. Nothing opens automatically on startup.
- Terminal colors and ANSI palette follow the selected theme, and the terminal font follows `--mono`. New/select/terminate/terminate-all/expand actions are available in the command palette. New unavailable actions include `disabledReason`, so they remain visible with an explanation.
- Explicit terminal termination, closing a repository with live terminals, and closing its window require a confirmation describing interruption and lost output. The native termination command requires `confirmed`. Automatic cleanup after a confirmed close, failed initialization, or forced application shutdown still releases the processes.
- The close-request listener cancels closure while confirmation is pending; after confirmation, close with `Window.destroy()`. Tauri’s listener also uses `destroy()` for an allowed ordinary close, so the main window capability must include `core:window:allow-destroy`.
- Activity Log keeps the latest 500 app-started Git operations in memory for the current app session, separated by repository. It shows status, timing, hook outcomes from Git Trace2, and bounded stderr diagnostics. It does not record terminal keystrokes, stdin, Git configuration values, diffs, or argument lists. Temporary traces live in private temporary directories and are removed after the operation.
- Hook data is refreshed only while the Activity Log is visible. Lack of Trace2 data is reported as unavailable, never as proof that no hook ran. The activity viewer does not change hooks or repository configuration.

Unavailable palette commands stay visible. Use `disabledReason` for a specific explanation; the palette supplies a localized repository-state explanation for older commands without one.

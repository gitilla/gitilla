# Design review TODO

From the design critique of 2026-11-23 (commit 55a562d). Screenshots in the project files under `gitilla-critica-design/`.

## Priority

- [ ] **Hanging indent in split diff.** Wrapped lines restart at column 0 under the line numbers. Wrap to the code column, or turn wrapping off by default in Split view.
- [ ] **Give space back to the graph.** Remove the permanent "Select multiple commits with Ctrl or Shift, then right-click" line above the graph. Show it once, or only as a tooltip / context-menu hint.
- [ ] **Changes panel sizing.** Unstaged/Staged are split 50/50 at a fixed height, leaving ~170 px empty with few files. Size by content, with 50/50 as a maximum.
- [ ] **Lane colors in light themes.** In GitHub Light `main` uses the same blue as the selection accent and the feature branch is red (reserved for errors/destructive). Keep lanes separate from the accent in every theme and avoid pure red lanes.
- [x] **Selected commit contrast.** The selected commit's title is accent blue on a dark blue background, likely below 4.5:1. Use `--text` on the selection.

## Usability

- [x] Commit row selection background stops at the When column; extend it to the full table width.
- [x] Command palette with an empty query highlights "Create file" first (Enter runs it). Show recent commands or navigation first, not file actions.
- [x] Focus ring on a Changes row doesn't include the stage icon; draw the ring inside the row, icon included.
- [x] Dimmed rows during commit selection are very faint; check they stay readable.

## Visual hierarchy

- [x] Purple AI/stack icons in the commit summary field draw more attention than the Commit button; make them neutral.
- [x] "Stage all" is a green pill, "Unstage all" is neutral: give the two sibling actions the same weight.

## Consistency

- [x] Uppercase labels ("LOCAL BRANCHES", "REMOTES", "MAY/APRIL", table headers) go against the "no uppercase eyebrow labels" rule: `HistoryGraph.css:13`, `HistoryGraph.css:168`, `StartPage.css:17`. Switch to sentence case or update the rule.
- [ ] Settings mixes segmented control, checkbox and switch for on/off options; use one control type for booleans.
- [x] `docs/DESIGN.md` is out of date: settings sections (now Interface/Layout/Graph/Editor and diff/Commit and push/GitLab/Git accounts/HTTPS credentials) and i18n keys (now semantic English keys, not Italian text).

## Accessibility

- [x] Icons in the Changes header (5 icons ~16 px, tightly packed) and "Signed commit" are small targets; give them at least a 24×24 px hit area.

## Merge (critique of 2026-11-23, screenshots under `gitilla-merge-critique/`)

### Priority

- [x] **Bug: Stash and merge loses the source branch.** When a merge starts from the Merge dialog, the chosen branch goes to `run()` as `onto` but `request.onto` stays empty. The blocked dialog shows "into main" with no source, the stash message is "Before merging " and `stashAndMerge` restarts the merge with no source. If the branch was preselected from the palette and then changed, the preselected one gets merged (`CommitOperationControls.tsx:196-236`). Store the chosen source in the request before `run()`.
- [x] **"Cancel" means three things.** The conflict tool footer's "Cancel" closes the file, "Abort merge" in the bar discards the whole merge, and Ctrl+Z undoes a choice. Rename the footer button to "Close". Name the bar action "Abort merge" and ask for confirmation.
- [x] **Conflict tool is too narrow.** At 1400 px it gets about 690 px, so each side is about 340 px and code wraps on almost every line. Add a maximize toggle, or collapse the sidebars while the tool is open.
- [ ] **Overlaps below ~1500 px.** The search field covers "Conflict 1 of 2". In the block bar, "Unresolved" runs into B's "+". The shortcut hints in the footer are clipped, and the branch labels in the pane headers are cut to "mai…"/"feat…".

### Usability

- [x] The Merge dialog lets you press Merge with local changes and only then shows "Merge not started". Show the warning and "Stash and merge" in the Merge dialog itself.
- [ ] The Merge dialog doesn't preview the outcome. Show the commit count, whether a fast-forward is possible and whether conflicts are expected. Offer the same fast-forward / merge commit choice as the context menu.
- [ ] A merge can be finished from two places: "Continue" in the bar and the Commit form, which stays visible and says "Wait for refresh". During a merge, replace the form with the merge commit message and a single "Complete merge" button.
- [ ] Conflict counts appear in four places with different units: files in the bar, "1 conflict to resolve" under the Changes panel, "Unresolved: 2" blocks in the footer, "Conflict 1 of 2" in the header. Use files in the bar and blocks inside the tool, and drop the line under the Changes panel.
- [x] "Show changes" in the bar is redundant when the Changes panel is already open.

### Consistency and accessibility

- [x] The disabled "Continue" in the bar looks almost enabled, while the disabled "Save and mark resolved" looks dim. Use one disabled style for primary buttons.
- [x] Each side has two colors: A is blue and B is purple, plus the branch lane dot (orange/green) in the pane headers. Drop the lane dot there.
- [x] Why "Continue" is blocked is explained only in a `title` on a disabled button. Show the reason as text.
- [x] The per-line checkboxes are about 16 px. The whole row is clickable, but the box itself should get a 24 px hit area.

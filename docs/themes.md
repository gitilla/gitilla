# App Themes

Open **Settings → Theme** from the gear button in the top bar or the repository sidebar. The selected theme applies immediately across the entire app and is persisted in `gitilla.theme`. If the saved preference is missing, invalid, or storage is unavailable, Gitilla falls back to the **Gitilla** theme. The saved theme is applied before the initial render of the desktop entrypoint.

Available palettes: **Gitilla**, **GitHub Dark**, **GitHub Light**, **Dracula**, **Nord**, **Catppuccin** (Latte, Frappé, Macchiato, Mocha), **Tokyo Night**, and **Gruvbox** (Dark, Light). The list is not meant to be a popularity ranking—it includes well-known schemes adapted to Gitilla's visual roles.

Primary references consulted on October 17, 2026 and re-checked on October 23, 2026 (GitHub follows Primer Primitives v10 functional tokens):

- [GitHub Primer — themes and tokens](https://primer.style/product/getting-started/react/theme-reference/)
- [Dracula — specification](https://draculatheme.com/spec)
- [Nord — colors and palettes](https://www.nordtheme.com/docs/colors-and-palettes/)
- [Catppuccin — Latte, Frappé, Macchiato, and Mocha palettes](https://catppuccin.com/palette/)
- [Tokyo Night — Night palette](https://github.com/folke/tokyonight.nvim/blob/main/lua/tokyonight/colors/night.lua)
- [Gruvbox — palette](https://github.com/morhetz/gruvbox#palette)

Every color comes from its official palette (verified on October 24, 2026 against Primer Primitives v10, the Dracula spec, nordtheme.com, catppuccin.com, tokyonight.nvim, and gruvbox.vim), with a single documented exception in code: Dracula's secondary text color. The Dracula spec only defines Comment (`#6272a4`), which is too faint for UI labels (3:1), so Gitilla uses `#adb5cb` (halfway between Comment and Foreground). In Nord, primary text is `nord6` and secondary text is `nord4`; in Catppuccin Latte, secondary text uses `subtext1` instead of `subtext0` to stay above 4.5:1 contrast. **Gitilla** is the app's own palette.

The seven commit graph lanes follow the active theme. Where accent and purple coincide (Dracula, Catppuccin) or accent and blue coincide (Tokyo Night), the lanes pull another color from the same palette (such as Pink or Orange) so no lane repeats a color. Selected surfaces, diff additions/removals, errors, and borders are derived from semantic colors in CSS. Syntax highlighting and graph lanes also follow the theme, and `color-scheme` informs the webview of light/dark mode for native controls.

In Settings, the theme control is a dropdown selector: the trigger displays the saved theme, and the list (**Automatic**, then **Dark** and **Light** groups) shows a preview tile with each theme's background, accent, and seven lane swatches. Highlighting a theme with `↑`/`↓` or the mouse previews it immediately across the whole app; clicking or pressing `Enter` saves it, while `Esc` or clicking outside restores the saved theme. In the command palette, **Change theme…** opens the same live-preview list (`Enter` or click saves, `Esc` or Back restores). The dialog maintains visible focus, closes with `Esc`, and restores focus to the triggering control. Switching themes adds no extra dependencies, network calls, Git mutations, or workspace remounts.

Verification: frontend unit tests and TypeScript/Vite builds cover valid selection/fallback, CSS variable application, light/dark mode, inaccessible storage, single active selection, and WCAG contrast >= 4.5:1 for primary/secondary text on background/panel surfaces and primary button text on accent. This is not an exhaustive contrast audit of every interactive state or syntax token.

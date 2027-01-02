import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { nextItemIndex } from "./keyboard";
import type { GitAccount, RepositoryGitAccount } from "./gitAccounts";
import GitAccountSettings from "./GitAccountSettings";
import PipelineSettings from "./PipelineSettings";
import GitCredentialSettings from "./GitCredentialSettings";
import AboutSettings from "./AboutSettings";
import { useI18n, type Language } from "./i18n";
import { applyTheme, themeLanes, themes, type Theme, type ThemePreference } from "./themes";
import {
  codeFonts,
  codeFontSizes,
  codeFontStack,
  defaultEditorPreferences,
  stepCodeFontSize,
  tabWidths,
  type CodeFont,
  type EditorPreferences,
} from "./editorPreferences";
import { defaultPanelPreferences, type PanelPreferences } from "./panelPreferences";
import {
  defaultGraphPreferences,
  setGraphPreferences,
  useGraphPreferences,
  type GraphPreferences,
} from "./graphPreferences";
import {
  aiProviders,
  autoFetchIntervals,
  defaultCommitExplanationPrompt,
  defaultCommitMessagePrompt,
  defaultGitPreferences,
  setGitPreferences,
  useGitPreferences,
  type AiProvider,
} from "./gitPreferences";
import { invoke } from "@tauri-apps/api/core";
import {
  defaultExternalTools,
  setExternalTools,
  useExternalTools,
  type ExternalTools,
} from "./externalTools";
import { Icon } from "./WorkspaceControls";
import { modifierKey, type Command } from "./CommandPalette";
import { defaultZoom, stepZoom, zoomLevels } from "./zoom";
import { matchesSearch, searchRanges } from "./settingsSearch";
import { SearchSelect } from "./SearchSelect";
import {
  exportDiagnosticsLog,
  openDiagnosticsLog,
  revealDiagnosticsLog,
  saveExtendedLogging,
  useExtendedLogging,
} from "./diagnostics";
import {
  DEFAULT_UPDATE_CHECK_INTERVAL,
  UPDATE_CHECK_INTERVALS,
  checkForUpdate,
  downloadAndInstallUpdate,
  formatVersion,
  loadCurrentVersion,
  openReleasesPage,
  restartToUpdate,
  setUpdateCheckInterval,
  useAppUpdate,
  type UpdateCheckInterval,
} from "./appUpdater";
import {
  DEFAULT_SHOW_WHATS_NEW,
  setShowWhatsNewOnUpdate,
  useShowWhatsNewOnUpdate,
} from "./whatsNew";
import "./RepositoryDialogs.css";
import "./ThemeSettings.css";

type AiModel = {
  slug: string;
  name: string;
  description: string;
  defaultReasoning: string;
  reasoning: string[];
};

// Caches and logs are read in kilobytes; an exact byte count would not help.
function cacheSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type SettingsSection =
  | "general"
  | "about"
  | "layout"
  | "graph"
  | "editor"
  | "git"
  | "accounts"
  | "credentials"
  | "gitlab";
// Sections go from the whole app, to the repository window from top to bottom, to Git.
const settingsSections: {
  id: SettingsSection;
  group: string;
  label: string;
  description: string;
  icon: string;
}[] = [
  {
    id: "general",
    group: "settings.group.wholeApp",
    label: "settings.general.label",
    description: "settings.general.description",
    icon: "palette",
  },
  {
    id: "about",
    group: "settings.group.wholeApp",
    label: "settings.about.label",
    description: "settings.about.description",
    icon: "info",
  },
  {
    id: "layout",
    group: "common.repository",
    label: "settings.layout.label",
    description: "settings.layout.description",
    icon: "panels-top-left",
  },
  {
    id: "graph",
    group: "common.repository",
    label: "common.graph",
    description: "settings.graph.description",
    icon: "git-fork",
  },
  {
    id: "editor",
    group: "common.repository",
    label: "settings.editor.label",
    description: "settings.editor.description",
    icon: "square-pen",
  },
  {
    id: "git",
    group: "settings.group.git",
    label: "settings.git.label",
    description: "settings.git.description",
    icon: "git-commit-horizontal",
  },
  {
    id: "gitlab",
    group: "settings.group.git",
    label: "settings.pipelines.label",
    description: "settings.pipelines.description",
    icon: "workflow",
  },
  {
    id: "accounts",
    group: "settings.group.git",
    label: "accounts.title",
    description: "settings.accounts.description",
    icon: "user-round",
  },
  {
    id: "credentials",
    group: "settings.group.git",
    label: "settings.credentials.label",
    description: "settings.credentials.description",
    icon: "lock",
  },
];

// One row of the settings list. Every visible preference is declared here once, so the
// section pages and the search results always show the same rows in the same order.
type SettingRow = {
  id: string;
  section: SettingsSection;
  title: string;
  description: string;
  keywords: string;
  control: ReactNode;
  modified?: boolean;
  onReset?: () => void;
  wide?: boolean;
};

type ThemeOption = {
  id: ThemePreference;
  name: string;
  detail?: string;
  group: string;
  tile: string;
  accent: string;
  swatches: readonly string[];
};

// The theme setting is a compact select: each option shows a tile in the theme's background with its
// accent and its branch colors. While the list is open the highlighted theme previews on the whole app;
// a click or Enter keeps it, Escape or a click outside goes back to the saved one.
export function ThemeChoices({
  selected,
  onChange,
}: {
  selected: ThemePreference;
  onChange: (id: ThemePreference) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  // The settings card clips its content, so the open list is placed in the viewport next to the button.
  const [place, setPlace] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const light = themes.find((theme) => theme.id === "github-light")!,
    dark = themes[0];
  const option = (theme: Theme, group: string): ThemeOption => ({
    id: theme.id,
    name: theme.name,
    group,
    tile: theme.bg,
    accent: theme.accent,
    swatches: themeLanes(theme),
  });
  const options: ThemeOption[] = [
    {
      id: "system",
      name: t("settings.theme.automatic"),
      detail: `${light.name} / ${dark.name}`,
      group: "",
      tile: `linear-gradient(135deg, ${light.bg} 50%, ${dark.bg} 50%)`,
      accent: dark.accent,
      swatches: [],
    },
    ...themes
      .filter((theme) => theme.mode === "dark")
      .map((theme) => option(theme, t("settings.theme.darkThemes"))),
    ...themes
      .filter((theme) => theme.mode === "light")
      .map((theme) => option(theme, t("settings.theme.lightThemes"))),
  ];
  const current = options.find((entry) => entry.id === selected) ?? options[0];
  const close = (keep?: ThemePreference) => {
    setOpen(false);
    if (keep) onChange(keep);
    else applyTheme(selected);
  };
  useEffect(() => {
    if (open) applyTheme(options[index].id);
  }, [open, index]);
  useEffect(() => {
    if (!open) return;
    list.current?.focus({ preventScroll: true });
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    // The list stays where it opened, so scrolling or wheeling the page outside it closes it.
    const away = (event: Event) => {
      if (!list.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("wheel", away, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("wheel", away, true);
    };
  }, [open, selected]);
  // Scroll only the list: scrollIntoView would also move the settings page under the fixed list.
  useEffect(() => {
    const box = list.current,
      item = document.getElementById(`${listId}-${index}`);
    if (!open || !box || !item) return;
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop - 30;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight + 6;
  }, [open, index, listId]);
  const face = (entry: ThemeOption) => (
    <>
      <span
        className="theme-tile"
        aria-hidden="true"
        style={{ background: entry.tile, "--tile-accent": entry.accent } as CSSProperties}
      >
        <i />
      </span>
      <span className="theme-option-name">
        {entry.name}
        {entry.detail && <small>{entry.detail}</small>}
      </span>
    </>
  );
  return (
    <div className="theme-select" ref={root}>
      <button
        type="button"
        className="search-select-trigger theme-select-trigger"
        aria-label={t("settings.theme.label")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={(event) => {
          if (open) {
            close();
            return;
          }
          // Same left edge and width as the button, and never past the settings dialog's edges.
          const box = event.currentTarget.getBoundingClientRect(),
            frame = event.currentTarget.closest("dialog")?.getBoundingClientRect() ?? {
              top: 0,
              bottom: innerHeight,
            };
          const below = Math.min(frame.bottom, innerHeight) - box.bottom - 12,
            above = box.top - Math.max(frame.top, 0) - 12;
          setPlace({
            left: box.left,
            width: box.width,
            ...(below >= Math.min(320, above)
              ? { top: box.bottom + 4, maxHeight: Math.min(420, below) }
              : { bottom: innerHeight - box.top + 4, maxHeight: Math.min(420, above) }),
          });
          setIndex(Math.max(0, options.indexOf(current)));
          setOpen(true);
        }}
      >
        {face(current)}
        <Icon name="chevron-down" size={13} />
      </button>
      {open && (
        <div
          className="search-select-popup theme-select-popup"
          style={place}
          ref={list}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-label={t("settings.theme.label")}
          aria-activedescendant={`${listId}-${index}`}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setIndex((value) => nextItemIndex(value, options.length, event.key === "ArrowUp"));
            } else if (event.key === "Home" || event.key === "End") {
              event.preventDefault();
              setIndex(event.key === "Home" ? 0 : options.length - 1);
            } else if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              close(options[index].id);
            } else if (event.key === "Escape" || event.key === "Tab") {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
              }
              close();
            }
          }}
        >
          {options.map((entry, position) => (
            <Fragment key={entry.id}>
              {entry.group && entry.group !== options[position - 1]?.group && (
                <div className="theme-select-group" aria-hidden="true">
                  {entry.group}
                </div>
              )}
              <div
                id={`${listId}-${position}`}
                role="option"
                aria-selected={entry.id === selected}
                className={`theme-option${position === index ? " is-active" : ""}`}
                onMouseEnter={() => setIndex(position)}
                onClick={() => close(entry.id)}
              >
                {face(entry)}
                <span className="theme-swatches" aria-hidden="true">
                  {entry.swatches.map((color, swatch) => (
                    <i key={swatch} style={{ background: color }} />
                  ))}
                </span>
                <span className="theme-option-check">
                  {entry.id === selected && <Icon name="check" size={13} />}
                </span>
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/** The "Change theme" palette command: a list that previews each theme on the whole app while it is highlighted. */
export function themePaletteCommand(
  selected: ThemePreference,
  onChange: (id: ThemePreference) => void,
  t: (key: string) => string,
  group?: string,
): Command {
  const light = themes.find((theme) => theme.id === "github-light")!,
    dark = themes[0];
  const item = (
    id: ThemePreference,
    label: string,
    itemGroup: string,
    swatches: string[],
    detail?: string,
  ): Command => ({
    id: `theme:${id}`,
    label,
    detail,
    group: itemGroup,
    swatches,
    checked: selected === id,
    preview: () => applyTheme(id),
    run: () => onChange(id),
  });
  return {
    id: "theme",
    label: t("settings.theme.change"),
    group,
    icon: "palette",
    placeholder: t("settings.theme.search"),
    empty: t("settings.theme.empty"),
    cancel: () => applyTheme(selected),
    run: () => {},
    items: () => [
      item(
        "system",
        t("settings.theme.automatic"),
        t("settings.theme.label"),
        [`linear-gradient(135deg, ${light.bg} 50%, ${dark.bg} 50%)`, dark.accent],
        t("settings.theme.followsSystem"),
      ),
      ...themes
        .filter((theme) => theme.mode === "dark")
        .map((theme) =>
          item(theme.id, theme.name, t("settings.theme.darkThemes"), [
            theme.bg,
            theme.accent,
            ...themeLanes(theme),
          ]),
        ),
      ...themes
        .filter((theme) => theme.mode === "light")
        .map((theme) =>
          item(theme.id, theme.name, t("settings.theme.lightThemes"), [
            theme.bg,
            theme.accent,
            ...themeLanes(theme),
          ]),
        ),
    ],
  };
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = searchRanges(text, query);
  if (!ranges.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const [start, end] of ranges) {
    parts.push(text.slice(last, start), <mark key={start}>{text.slice(start, end)}</mark>);
    last = end;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

export default function ThemeSettings({
  open,
  onClose,
  selected,
  onChange,
  editorPreferences,
  onEditorPreferencesChange,
  panelPreferences = defaultPanelPreferences,
  onPanelPreferencesChange = () => {},
  gitAccounts = [],
  onGitAccountsChange = () => {},
  currentGitAccount = null,
  repositoryPaths = [],
  initialSection = "general",
  zoom = defaultZoom,
  onZoomChange = () => {},
  onOpenWhatsNew,
}: {
  open: boolean;
  onClose: () => void;
  selected: ThemePreference;
  onChange: (id: ThemePreference) => void;
  editorPreferences: EditorPreferences;
  onEditorPreferencesChange: (value: EditorPreferences) => void;
  panelPreferences?: PanelPreferences;
  onPanelPreferencesChange?: (value: PanelPreferences) => void;
  gitAccounts?: GitAccount[];
  onGitAccountsChange?: (accounts: GitAccount[]) => void;
  currentGitAccount?: RepositoryGitAccount | null;
  repositoryPaths?: string[];
  initialSection?: SettingsSection;
  zoom?: number;
  onZoomChange?: (value: number) => void;
  onOpenWhatsNew?: () => void;
}) {
  const { t, language, setLanguage, message } = useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = dialog.current;
    if (open) {
      setSection(initialSection);
      setQuery("");
      previousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      element?.showModal();
      search.current?.focus();
      return () => {
        if (element?.open) element.close();
        if (previousFocus.current?.isConnected) previousFocus.current.focus();
      };
    } else if (element?.open) {
      element.close();
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    }
  }, [open, initialSection]);

  const checkbox = (checked: boolean, onToggle: (value: boolean) => void, label: string) => (
    <input
      type="checkbox"
      aria-label={t(label)}
      checked={checked}
      onChange={(event) => onToggle(event.target.checked)}
    />
  );
  const panel = <K extends keyof PanelPreferences>(key: K, value: PanelPreferences[K]) =>
    onPanelPreferencesChange({ ...panelPreferences, [key]: value });
  const editor = <K extends keyof EditorPreferences>(key: K, value: EditorPreferences[K]) =>
    onEditorPreferencesChange({ ...editorPreferences, [key]: value });
  const editorRow = <K extends keyof EditorPreferences>(
    key: K,
    title: string,
    control: ReactNode,
  ): SettingRow => ({
    id: `editor-${key}`,
    section: "editor",
    title,
    description: `${title}Description`,
    keywords: `${title}Keywords`,
    modified: editorPreferences[key] !== defaultEditorPreferences[key],
    onReset: () => editor(key, defaultEditorPreferences[key]),
    control,
  });
  const fontSize = editorPreferences.fontSize;
  const graph = useGraphPreferences();
  const graphRow = (
    key: keyof GraphPreferences,
    title: string,
    description: string,
    keywords: string,
  ): SettingRow => ({
    id: `graph-${key}`,
    section: "graph",
    title,
    description,
    keywords,
    modified: graph[key] !== defaultGraphPreferences[key],
    onReset: () => setGraphPreferences({ [key]: defaultGraphPreferences[key] }),
    control: checkbox(graph[key], (value) => setGraphPreferences({ [key]: value }), title),
  });
  const gitOptions = useGitPreferences();
  const [aiModels, setAiModels] = useState<{
    provider: AiProvider;
    models: AiModel[];
    error: string;
  } | null>(null);
  const [keyStatus, setKeyStatus] = useState<{
    configured: boolean;
    fromEnvironment: boolean;
  } | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [keyError, setKeyError] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [cacheInfo, setCacheInfo] = useState<{ entries: number; bytes: number } | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheMessage, setCacheMessage] = useState("");
  const loadCacheInfo = () => {
    invoke<{ entries: number; bytes: number }>("commit_explanation_cache_info").then(
      setCacheInfo,
      () => setCacheInfo(null),
    );
  };
  useEffect(() => {
    if (open) {
      setCacheMessage("");
      loadCacheInfo();
    }
  }, [open]);
  const clearCache = () => {
    setCacheBusy(true);
    setCacheMessage("");
    invoke<number>("clear_commit_explanation_cache")
      .then(
        (removed) => {
          setCacheInfo({ entries: 0, bytes: 0 });
          setCacheMessage(t("settings.git.commitExplanationCacheCleared", { count: removed }));
        },
        () => {
          loadCacheInfo();
          setCacheMessage(t("settings.git.commitExplanationCacheClearFailed"));
        },
      )
      .finally(() => {
        setCacheBusy(false);
      });
  };
  const extendedLogging = useExtendedLogging();
  const appUpdate = useAppUpdate();
  useEffect(() => {
    if (open) void loadCurrentVersion();
  }, [open]);
  const [logInfo, setLogInfo] = useState<{ path: string; bytes: number } | null>(null);
  const [logMessage, setLogMessage] = useState<{ text: string; error: boolean } | null>(null);
  const loadLogInfo = () => {
    invoke<{ path: string; bytes: number }>("diagnostics_info").then(setLogInfo, () =>
      setLogInfo(null),
    );
  };
  useEffect(() => {
    if (open) {
      setLogMessage(null);
      loadLogInfo();
    }
  }, [open]);
  const logAction = (action: Promise<unknown>, done?: (result: unknown) => string) => {
    setLogMessage(null);
    action.then(
      (result) => {
        loadLogInfo();
        const text = done?.(result);
        if (text) setLogMessage({ text, error: false });
      },
      (error) => setLogMessage({ text: message(String(error)), error: true }),
    );
  };
  const refreshKeyStatus = () => {
    invoke<{ configured: boolean; fromEnvironment: boolean }>("ai_openrouter_key_status").then(
      setKeyStatus,
      () => setKeyStatus(null),
    );
  }; // A typed key must not survive closing the dialog or switching provider.
  useEffect(() => {
    setKeyDraft("");
    setKeyError("");
  }, [open, gitOptions.aiProvider]);
  useEffect(() => {
    if (open && gitOptions.aiProvider === "openrouter") refreshKeyStatus();
  }, [open, gitOptions.aiProvider]);
  // Models are fetched once per provider; saving or clearing the key refetches explicitly, so the
  // first call cannot flash "no key configured" before the status resolves.
  const loadModels = () => {
    const provider = gitOptions.aiProvider;
    invoke<AiModel[]>("ai_models", { provider }).then(
      (models) => setAiModels({ provider, models, error: "" }),
      (error) => setAiModels({ provider, models: [], error: String(error) }),
    );
  };
  useEffect(() => {
    if (!open) return;
    let current = true;
    const provider = gitOptions.aiProvider;
    invoke<AiModel[]>("ai_models", { provider }).then(
      (models) => {
        if (current) setAiModels({ provider, models, error: "" });
      },
      (error) => {
        if (current) setAiModels({ provider, models: [], error: String(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [open, gitOptions.aiProvider]);
  const saveKey = () => {
    setKeyBusy(true);
    setKeyError("");
    invoke("ai_set_openrouter_key", { key: keyDraft })
      .then(
        () => {
          setKeyDraft("");
          refreshKeyStatus();
          loadModels();
        },
        (error) => setKeyError(String(error)),
      )
      .finally(() => setKeyBusy(false));
  };
  const clearKey = () => {
    setKeyBusy(true);
    setKeyError("");
    invoke("ai_clear_openrouter_key")
      .then(
        () => {
          setKeyDraft("");
          refreshKeyStatus();
          loadModels();
        },
        (error) => setKeyError(String(error)),
      )
      .finally(() => setKeyBusy(false));
  };
  const providerName =
    aiProviders.find((item) => item.id === gitOptions.aiProvider)?.name ?? gitOptions.aiProvider;
  const models = aiModels?.provider === gitOptions.aiProvider ? aiModels.models : [];
  const selectedModel = models.find((model) => model.slug === gitOptions.aiModel);
  const reasoningLevels = selectedModel
    ? selectedModel.reasoning
    : [...new Set(models.flatMap((model) => model.reasoning))];
  const aiRow = (
    key: "aiProvider" | "aiModel" | "aiReasoning",
    title: string,
    control: ReactNode,
  ): SettingRow => ({
    id: `git-${key}`,
    section: "git",
    title,
    description: `${title}Description`,
    keywords: `${title}Keywords`,
    modified: gitOptions[key] !== defaultGitPreferences[key],
    onReset: () =>
      setGitPreferences(
        key === "aiProvider"
          ? { aiProvider: defaultGitPreferences.aiProvider, aiModel: "", aiReasoning: "" }
          : { [key]: defaultGitPreferences[key] },
      ),
    control,
  });
  const tools = useExternalTools();
  const showWhatsNew = useShowWhatsNewOnUpdate();
  const toolRow = (key: keyof ExternalTools, title: string): SettingRow => ({
    id: `external-${key}`,
    section: "general",
    title,
    description: `${title}Description`,
    keywords: `${title}Keywords`,
    modified: tools[key] !== defaultExternalTools[key],
    onReset: () => setExternalTools({ [key]: defaultExternalTools[key] }),
    control: (
      <input
        type="text"
        className="settings-command-input"
        aria-label={t(title)}
        value={tools[key]}
        placeholder={defaultExternalTools[key]}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setExternalTools({ [key]: event.target.value })}
      />
    ),
  });
  const rows: SettingRow[] = [
    {
      id: "gitlab",
      section: "gitlab",
      title: "settings.pipelines.label",
      description: "settings.pipelines.description",
      keywords: "settings.pipelines.keywords",
      control: (
        <button
          type="button"
          className="settings-button"
          onClick={() => {
            setQuery("");
            setSection("gitlab");
          }}
        >
          {t("settings.pipelines.manage")}
        </button>
      ),
    },
    {
      id: "language",
      section: "general",
      title: "settings.language.label",
      description: "settings.language.description",
      keywords: "settings.language.keywords",
      control: (
        <div
          className="dialog-segments settings-segments"
          role="group"
          aria-label={t("settings.language.label")}
        >
          {(
            [
              ["it", "Italiano"],
              ["en", "English"],
            ] as [Language, string][]
          ).map(([value, label]) => (
            <button
              type="button"
              key={value}
              lang={value}
              aria-pressed={language === value}
              onClick={() => setLanguage(value)}
            >
              {label}
            </button>
          ))}
        </div>
      ),
    },
    {
      id: "theme",
      section: "general",
      title: "settings.theme.label",
      description: "settings.theme.description",
      keywords: `${t("settings.theme.keywords")} ${themes.map((theme) => theme.name).join(" ")}`,
      control: <ThemeChoices selected={selected} onChange={onChange} />,
    },
    {
      id: "zoom",
      section: "general",
      title: "settings.zoom.label",
      description: t("settings.zoom.description", { modifier: modifierKey }),
      keywords: "settings.zoom.keywords",
      modified: zoom !== defaultZoom,
      onReset: () => onZoomChange(defaultZoom),
      control: (
        <div className="zoom-control" role="group" aria-label={t("settings.zoom.label")}>
          <button
            type="button"
            className="icon-button"
            disabled={zoom <= zoomLevels[0]}
            onClick={() => onZoomChange(stepZoom(zoom, -1))}
            aria-label={t("zoom.out")}
            title={t("zoom.out")}
          >
            <Icon name="minus" size={14} />
          </button>
          <output aria-live="polite">{Math.round(zoom * 100)}%</output>
          <button
            type="button"
            className="icon-button"
            disabled={zoom >= zoomLevels[zoomLevels.length - 1]}
            onClick={() => onZoomChange(stepZoom(zoom, 1))}
            aria-label={t("zoom.in")}
            title={t("zoom.in")}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
      ),
    },
    {
      id: "extended-logging",
      section: "general",
      title: "settings.diagnostics.extended",
      description: "settings.diagnostics.extendedDescription",
      keywords: "settings.diagnostics.extendedKeywords",
      modified: extendedLogging,
      onReset: () => logAction(saveExtendedLogging(false)),
      control: checkbox(
        extendedLogging,
        (value) => logAction(saveExtendedLogging(value)),
        "settings.diagnostics.extended",
      ),
    },
    {
      id: "diagnostic-log",
      section: "general",
      title: "settings.diagnostics.log",
      description: "settings.diagnostics.logDescription",
      keywords: "settings.diagnostics.logKeywords",
      wide: true,
      control: (
        <span className="setting-stack">
          <span className="openrouter-key-row">
            <button
              type="button"
              className="settings-button"
              disabled={!logInfo}
              onClick={() => logAction(openDiagnosticsLog())}
            >
              {t("diagnostics.openShort")}
            </button>
            <button
              type="button"
              className="settings-button"
              disabled={!logInfo}
              onClick={() => logAction(revealDiagnosticsLog())}
            >
              {t("diagnostics.revealShort")}
            </button>
            <button
              type="button"
              className="settings-button"
              disabled={!logInfo}
              onClick={() =>
                logAction(exportDiagnosticsLog(language), (path) =>
                  path ? t("diagnostics.exported", { path: String(path) }) : "",
                )
              }
            >
              {t("diagnostics.exportShort")}
            </button>
            <span className="setting-hint">
              {logInfo
                ? t("settings.diagnostics.logSize", { size: cacheSize(logInfo.bytes) })
                : t("settings.diagnostics.logUnavailable")}
            </span>
          </span>
          {logInfo && (
            <small className="setting-hint">
              <code>{logInfo.path}</code>
            </small>
          )}
          {logMessage && (
            <small
              className={logMessage.error ? "setting-error" : "setting-hint"}
              role={logMessage.error ? "alert" : "status"}
            >
              {logMessage.text}
            </small>
          )}
        </span>
      ),
    },
    {
      id: "app-updates",
      section: "about",
      title: "settings.updates.label",
      description: "settings.updates.description",
      keywords: "settings.updates.keywords",
      wide: true,
      control: (
        <span className="setting-stack">
          <span className="openrouter-key-row">
            {appUpdate.phase === "ready" ? (
              <button
                type="button"
                className="settings-button primary"
                onClick={() => void restartToUpdate()}
              >
                {t("updates.restartToUpdate")}
              </button>
            ) : appUpdate.phase === "available" && appUpdate.version ? (
              <button
                type="button"
                className="settings-button primary"
                onClick={() => void downloadAndInstallUpdate()}
              >
                {t("updates.updateTo", { version: formatVersion(appUpdate.version) })}
              </button>
            ) : (
              <button
                type="button"
                className="settings-button"
                disabled={appUpdate.phase === "checking" || appUpdate.phase === "downloading"}
                onClick={() => void checkForUpdate({ silent: false })}
              >
                {appUpdate.phase === "checking"
                  ? t("updates.checking")
                  : appUpdate.phase === "downloading"
                    ? appUpdate.percent !== null
                      ? t("updates.downloadingPercent", { percent: appUpdate.percent })
                      : t("updates.downloading")
                    : t("updates.checkForUpdates")}
              </button>
            )}
            <button
              type="button"
              className="settings-button"
              onClick={() => void openReleasesPage()}
            >
              {t("updates.openReleases")}
            </button>
            {appUpdate.currentVersion && (
              <span className="setting-hint">
                {t("updates.currentVersion", { version: formatVersion(appUpdate.currentVersion) })}
              </span>
            )}
          </span>
          {appUpdate.phase === "up-to-date" && (
            <small className="setting-hint" role="status">
              {t("updates.upToDate")}
            </small>
          )}
          {appUpdate.phase === "available" && appUpdate.version && (
            <small className="setting-hint" role="status">
              {t("updates.availableToast", { version: formatVersion(appUpdate.version) })}
            </small>
          )}
          {appUpdate.phase === "ready" && appUpdate.version && (
            <small className="setting-hint" role="status">
              {t("updates.readyToast", { version: formatVersion(appUpdate.version) })}
            </small>
          )}
          {appUpdate.phase === "error" && appUpdate.error && (
            <small className="setting-error" role="alert">
              {appUpdate.error}
            </small>
          )}
        </span>
      ),
    },
    {
      id: "update-check-interval",
      section: "about",
      title: "settings.updates.interval",
      description: "settings.updates.intervalDescription",
      keywords: "settings.updates.intervalKeywords",
      modified: appUpdate.checkInterval !== DEFAULT_UPDATE_CHECK_INTERVAL,
      onReset: () => setUpdateCheckInterval(DEFAULT_UPDATE_CHECK_INTERVAL),
      control: (
        <select
          className="settings-select"
          aria-label={t("settings.updates.interval")}
          value={appUpdate.checkInterval}
          onChange={(event) => setUpdateCheckInterval(event.target.value as UpdateCheckInterval)}
        >
          {UPDATE_CHECK_INTERVALS.map((interval) => (
            <option key={interval} value={interval}>
              {t(
                interval === "15m"
                  ? "settings.updates.intervalOption15m"
                  : interval === "30m"
                    ? "settings.updates.intervalOption30m"
                    : interval === "1h"
                      ? "settings.updates.intervalOption1h"
                      : interval === "6h"
                        ? "settings.updates.intervalOption6h"
                        : "settings.updates.intervalOptionManual",
              )}
            </option>
          ))}
        </select>
      ),
    },
    {
      id: "whats-new-on-update",
      section: "about",
      title: "settings.updates.showWhatsNew",
      description: "settings.updates.showWhatsNewDescription",
      keywords: "settings.updates.showWhatsNewKeywords",
      modified: showWhatsNew !== DEFAULT_SHOW_WHATS_NEW,
      onReset: () => setShowWhatsNewOnUpdate(DEFAULT_SHOW_WHATS_NEW),
      control: checkbox(showWhatsNew, setShowWhatsNewOnUpdate, "settings.updates.showWhatsNew"),
    },
    toolRow("editor", "settings.externalEditor"),
    toolRow("terminal", "settings.externalTerminal"),
    {
      id: "single-row-header",
      section: "layout",
      title: "settings.layout.singleRowHeader",
      description: "settings.layout.singleRowHeaderDescription",
      keywords: "settings.layout.singleRowHeaderKeywords",
      modified: panelPreferences.singleRowHeader !== defaultPanelPreferences.singleRowHeader,
      onReset: () => panel("singleRowHeader", defaultPanelPreferences.singleRowHeader),
      control: checkbox(
        panelPreferences.singleRowHeader,
        (value) => panel("singleRowHeader", value),
        "settings.layout.singleRowHeader",
      ),
    },
    {
      id: "group-worktree-tabs",
      section: "layout",
      title: "settings.layout.groupWorktreeTabs",
      description: "settings.layout.groupWorktreeTabsDescription",
      keywords: "settings.layout.groupWorktreeTabsKeywords",
      modified: panelPreferences.groupWorktreeTabs !== defaultPanelPreferences.groupWorktreeTabs,
      onReset: () => panel("groupWorktreeTabs", defaultPanelPreferences.groupWorktreeTabs),
      control: checkbox(
        panelPreferences.groupWorktreeTabs,
        (value) => panel("groupWorktreeTabs", value),
        "settings.layout.groupWorktreeTabs",
      ),
    },
    {
      id: "commit-panel-in-menu",
      section: "layout",
      title: "settings.layout.commitPanelInMenu",
      description: "settings.layout.commitPanelInMenuDescription",
      keywords: "settings.layout.commitPanelInMenuKeywords",
      modified: panelPreferences.commitPanelInMenu !== defaultPanelPreferences.commitPanelInMenu,
      onReset: () => panel("commitPanelInMenu", defaultPanelPreferences.commitPanelInMenu),
      control: checkbox(
        panelPreferences.commitPanelInMenu,
        (value) => panel("commitPanelInMenu", value),
        "settings.layout.commitPanelInMenu",
      ),
    },
    {
      id: "compact-graph",
      section: "graph",
      title: "settings.graph.compact",
      description: "settings.graph.compactDescription",
      keywords: "settings.graph.compactKeywords",
      modified: panelPreferences.compactGraph !== defaultPanelPreferences.compactGraph,
      onReset: () => panel("compactGraph", defaultPanelPreferences.compactGraph),
      control: checkbox(
        panelPreferences.compactGraph,
        (value) => panel("compactGraph", value),
        "settings.graph.compact",
      ),
    },
    graphRow(
      "timeSeparators",
      "settings.graph.timeSeparators",
      "settings.graph.timeSeparatorsDescription",
      "settings.graph.timeSeparatorsKeywords",
    ),
    graphRow(
      "hover",
      "settings.graph.hoverHighlight",
      "settings.graph.hoverHighlightDescription",
      "settings.graph.hoverHighlightKeywords",
    ),
    graphRow(
      "refLinks",
      "settings.graph.refLinks",
      "settings.graph.refLinksDescription",
      "settings.graph.refLinksKeywords",
    ),
    graphRow(
      "fuseRemotes",
      "settings.graph.fuseRemotes",
      "settings.graph.fuseRemotesDescription",
      "settings.graph.fuseRemotesKeywords",
    ),
    {
      id: "syntax-highlighting",
      section: "editor",
      title: "settings.editor.syntaxHighlighting",
      description: "settings.editor.syntaxHighlightingDescription",
      keywords: "settings.editor.syntaxHighlightingKeywords",
      modified:
        editorPreferences.syntaxHighlighting !== defaultEditorPreferences.syntaxHighlighting,
      onReset: () => editor("syntaxHighlighting", defaultEditorPreferences.syntaxHighlighting),
      control: checkbox(
        editorPreferences.syntaxHighlighting,
        (value) => editor("syntaxHighlighting", value),
        "settings.editor.syntaxHighlighting",
      ),
    },
    {
      id: "line-numbers",
      section: "editor",
      title: "settings.editor.lineNumbers",
      description: "settings.editor.lineNumbersDescription",
      keywords: "settings.editor.lineNumbersKeywords",
      modified: editorPreferences.lineNumbers !== defaultEditorPreferences.lineNumbers,
      onReset: () => editor("lineNumbers", defaultEditorPreferences.lineNumbers),
      control: checkbox(
        editorPreferences.lineNumbers,
        (value) => editor("lineNumbers", value),
        "settings.editor.lineNumbers",
      ),
    },
    editorRow(
      "fontFamily",
      "settings.editor.font",
      <select
        className="settings-select"
        aria-label={t("settings.editor.font")}
        value={editorPreferences.fontFamily}
        onChange={(event) => editor("fontFamily", event.target.value as CodeFont)}
      >
        {codeFonts.map((font) => (
          <option key={font} value={font} style={{ fontFamily: codeFontStack(font) }}>
            {font === "system" ? t("settings.editor.systemFont") : font}
          </option>
        ))}
      </select>,
    ),
    editorRow(
      "fontSize",
      "settings.editor.fontSize",
      <div className="zoom-control" role="group" aria-label={t("settings.editor.fontSize")}>
        <button
          type="button"
          className="icon-button"
          disabled={fontSize <= codeFontSizes[0]}
          onClick={() => editor("fontSize", stepCodeFontSize(fontSize, -1))}
          aria-label={t("settings.editor.smaller")}
          title={t("settings.editor.smaller")}
        >
          <Icon name="minus" size={14} />
        </button>
        <output aria-live="polite">{fontSize} px</output>
        <button
          type="button"
          className="icon-button"
          disabled={fontSize >= codeFontSizes[codeFontSizes.length - 1]}
          onClick={() => editor("fontSize", stepCodeFontSize(fontSize, 1))}
          aria-label={t("settings.editor.larger")}
          title={t("settings.editor.larger")}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>,
    ),
    editorRow(
      "tabWidth",
      "settings.editor.tabWidth",
      <div
        className="dialog-segments settings-segments"
        role="group"
        aria-label={t("settings.editor.tabWidth")}
      >
        {tabWidths.map((width) => (
          <button
            type="button"
            key={width}
            aria-pressed={editorPreferences.tabWidth === width}
            onClick={() => editor("tabWidth", width)}
          >
            {width}
          </button>
        ))}
      </div>,
    ),
    editorRow(
      "wordWrap",
      "settings.editor.wordWrap",
      checkbox(
        editorPreferences.wordWrap,
        (value) => editor("wordWrap", value),
        "settings.editor.wordWrap",
      ),
    ),
    editorRow(
      "splitConnectors",
      "settings.editor.splitConnectors",
      checkbox(
        editorPreferences.splitConnectors,
        (value) => editor("splitConnectors", value),
        "settings.editor.splitConnectors",
      ),
    ),
    {
      id: "auto-fetch",
      section: "git",
      title: "settings.git.autoFetch",
      description: "settings.git.autoFetchDescription",
      keywords: "settings.git.autoFetchKeywords",
      modified: gitOptions.autoFetchMinutes !== defaultGitPreferences.autoFetchMinutes,
      onReset: () =>
        setGitPreferences({ autoFetchMinutes: defaultGitPreferences.autoFetchMinutes }),
      control: (
        <select
          className="settings-select"
          aria-label={t("settings.git.autoFetch")}
          value={gitOptions.autoFetchMinutes}
          onChange={(event) => setGitPreferences({ autoFetchMinutes: Number(event.target.value) })}
        >
          {autoFetchIntervals.map((minutes) => (
            <option key={minutes} value={minutes}>
              {minutes
                ? t("settings.git.autoFetchEvery", { count: minutes })
                : t("settings.git.autoFetchOff")}
            </option>
          ))}
        </select>
      ),
    },
    {
      id: "auto-prune",
      section: "git",
      title: "settings.git.autoPrune",
      description: "settings.git.autoPruneDescription",
      keywords: "settings.git.autoPruneKeywords",
      modified: gitOptions.autoPrune !== defaultGitPreferences.autoPrune,
      onReset: () => setGitPreferences({ autoPrune: defaultGitPreferences.autoPrune }),
      control: checkbox(
        gitOptions.autoPrune,
        (value) => setGitPreferences({ autoPrune: value }),
        "settings.git.autoPrune",
      ),
    },
    {
      id: "skip-hooks",
      section: "git",
      title: "settings.git.skipHooks",
      description: "settings.git.skipHooksDescription",
      keywords: "settings.git.skipHooksKeywords",
      modified: gitOptions.skipHooks !== defaultGitPreferences.skipHooks,
      onReset: () => setGitPreferences({ skipHooks: defaultGitPreferences.skipHooks }),
      control: checkbox(
        gitOptions.skipHooks,
        (value) => setGitPreferences({ skipHooks: value }),
        "settings.git.skipHooks",
      ),
    },
    aiRow(
      "aiProvider",
      "settings.git.aiProvider",
      <select
        className="settings-select"
        aria-label={t("settings.git.aiProvider")}
        value={gitOptions.aiProvider}
        onChange={(event) =>
          setGitPreferences({
            aiProvider: event.target.value as AiProvider,
            aiModel: "",
            aiReasoning: "",
          })
        }
      >
        {aiProviders.map((provider) => (
          <option key={provider.id} value={provider.id}>
            {provider.name}
          </option>
        ))}
      </select>,
    ),
    ...(gitOptions.aiProvider === "openrouter"
      ? [
          {
            id: "git-aiOpenrouterKey",
            section: "git" as const,
            title: "settings.git.aiOpenrouterKey",
            description: "settings.git.aiOpenrouterKeyDescription",
            keywords: "settings.git.aiOpenrouterKeyKeywords",
            wide: true,
            control: (
              <span className="setting-stack">
                <span className="openrouter-key-row">
                  <input
                    type="password"
                    className="settings-input"
                    aria-label={t("settings.git.aiOpenrouterKey")}
                    value={keyDraft}
                    placeholder={
                      keyStatus?.configured ? t("settings.git.aiOpenrouterKeySaved") : "sk-or-v1-…"
                    }
                    autoComplete="new-password"
                    spellCheck={false}
                    disabled={keyBusy || keyStatus?.fromEnvironment}
                    onChange={(event) => setKeyDraft(event.target.value)}
                  />
                  <button
                    type="button"
                    className="settings-button"
                    disabled={keyBusy || keyStatus?.fromEnvironment || !keyDraft.trim()}
                    onClick={saveKey}
                  >
                    {t("settings.git.aiOpenrouterKeySave")}
                  </button>
                  <button
                    type="button"
                    className="settings-button"
                    disabled={keyBusy || keyStatus?.fromEnvironment || !keyStatus?.configured}
                    onClick={clearKey}
                  >
                    {t("settings.git.aiOpenrouterKeyClear")}
                  </button>
                </span>
                <small
                  className={keyError ? "setting-error" : "setting-hint"}
                  role={keyError ? "alert" : undefined}
                >
                  {keyError
                    ? message(keyError)
                    : keyStatus?.fromEnvironment
                      ? t("settings.git.aiOpenrouterKeyFromEnvironment")
                      : keyStatus?.configured
                        ? t("settings.git.aiOpenrouterKeyStored")
                        : t("settings.git.aiOpenrouterKeyMissing")}
                </small>
              </span>
            ),
          },
        ]
      : []),
    aiRow(
      "aiModel",
      "settings.git.aiModel",
      <span className="setting-stack">
        <SearchSelect
          label={t("settings.git.aiModel")}
          value={gitOptions.aiModel}
          placeholder={t("settings.git.aiModelSearch")}
          emptyLabel={t("settings.git.aiDefault", { provider: providerName })}
          noResultsLabel={t("settings.git.aiModelNoResults")}
          disabled={!models.length}
          options={[
            { value: "", label: t("settings.git.aiDefault", { provider: providerName }) },
            ...models.map((model) => ({
              value: model.slug,
              label: model.name,
              description: model.slug,
            })),
            ...(gitOptions.aiModel && !selectedModel
              ? [{ value: gitOptions.aiModel, label: gitOptions.aiModel }]
              : []),
          ]}
          onChange={(next) => setGitPreferences({ aiModel: next, aiReasoning: "" })}
        />
        {aiModels?.error && aiModels.provider === gitOptions.aiProvider && (
          <small className="setting-error" role="alert">
            {t("settings.git.aiModelsUnavailable", { error: message(aiModels.error) })}
          </small>
        )}
      </span>,
    ),
    ...(gitOptions.aiProvider === "codex"
      ? [
          aiRow(
            "aiReasoning",
            "settings.git.aiReasoning",
            <select
              className="settings-select"
              aria-label={t("settings.git.aiReasoning")}
              value={gitOptions.aiReasoning}
              onChange={(event) => setGitPreferences({ aiReasoning: event.target.value })}
            >
              <option value="">
                {selectedModel?.defaultReasoning
                  ? t("settings.git.aiDefaultLevel", { level: selectedModel.defaultReasoning })
                  : t("settings.git.aiDefault", { provider: providerName })}
              </option>
              {reasoningLevels.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
              {gitOptions.aiReasoning && !reasoningLevels.includes(gitOptions.aiReasoning) && (
                <option value={gitOptions.aiReasoning}>{gitOptions.aiReasoning}</option>
              )}
            </select>,
          ),
        ]
      : []),
    {
      id: "commit-message-prompt",
      section: "git",
      title: "settings.git.commitMessagePrompt",
      description: "settings.git.commitMessagePromptDescription",
      keywords: "settings.git.commitMessagePromptKeywords",
      wide: true,
      modified: gitOptions.commitMessagePrompt !== defaultGitPreferences.commitMessagePrompt,
      onReset: () =>
        setGitPreferences({ commitMessagePrompt: defaultGitPreferences.commitMessagePrompt }),
      control: (
        <textarea
          className="settings-textarea"
          aria-label={t("settings.git.commitMessagePrompt")}
          value={gitOptions.commitMessagePrompt}
          placeholder={defaultCommitMessagePrompt}
          rows={7}
          spellCheck={false}
          onChange={(event) => setGitPreferences({ commitMessagePrompt: event.target.value })}
        />
      ),
    },
    {
      id: "commit-explanation-prompt",
      section: "git",
      title: "settings.git.commitExplanationPrompt",
      description: "settings.git.commitExplanationPromptDescription",
      keywords: "settings.git.commitExplanationPromptKeywords",
      wide: true,
      modified:
        gitOptions.commitExplanationPrompt !== defaultGitPreferences.commitExplanationPrompt,
      onReset: () =>
        setGitPreferences({
          commitExplanationPrompt: defaultGitPreferences.commitExplanationPrompt,
        }),
      control: (
        <textarea
          className="settings-textarea"
          aria-label={t("settings.git.commitExplanationPrompt")}
          value={gitOptions.commitExplanationPrompt}
          placeholder={defaultCommitExplanationPrompt}
          rows={7}
          spellCheck={false}
          onChange={(event) => setGitPreferences({ commitExplanationPrompt: event.target.value })}
        />
      ),
    },
    {
      id: "commit-explanation-cache",
      section: "git",
      title: "settings.git.commitExplanationCache",
      description: "settings.git.commitExplanationCacheDescription",
      keywords: "settings.git.commitExplanationCacheKeywords",
      wide: true,
      control: (
        <span className="setting-stack">
          <span className="openrouter-key-row">
            <button
              type="button"
              className="settings-button"
              disabled={cacheBusy || !cacheInfo?.entries}
              onClick={clearCache}
            >
              {t("settings.git.commitExplanationCacheClear")}
            </button>
            <span className="setting-hint">
              {!cacheInfo
                ? t("settings.git.commitExplanationCacheUnavailable")
                : cacheInfo.entries
                  ? t("settings.git.commitExplanationCacheSize", {
                      count: cacheInfo.entries,
                      size: cacheSize(cacheInfo.bytes),
                    })
                  : t("settings.git.commitExplanationCacheEmpty")}
            </span>
          </span>
          {cacheMessage && (
            <small className="setting-hint" role="status">
              {cacheMessage}
            </small>
          )}
        </span>
      ),
    },
    {
      id: "accounts",
      section: "accounts",
      title: "accounts.title",
      description: "settings.accounts.description",
      keywords: "settings.accounts.keywords",
      control: (
        <button
          type="button"
          className="settings-button"
          onClick={() => {
            setQuery("");
            setSection("accounts");
          }}
        >
          {t("accounts.manage")}
        </button>
      ),
    },
    {
      id: "credentials",
      section: "credentials",
      title: "settings.credentials.label",
      description: "settings.credentials.description",
      keywords: "settings.credentials.keywords",
      control: (
        <button
          type="button"
          className="settings-button"
          onClick={() => {
            setQuery("");
            setSection("credentials");
          }}
        >
          {t("settings.credentials.manage")}
        </button>
      ),
    },
  ];
  const searching = query.trim() !== "";
  const matches = searching
    ? rows.filter((row) =>
        matchesSearch(query, [
          t(row.title),
          t(row.description),
          t(row.keywords),
          t(settingsSections.find((item) => item.id === row.section)!.label),
        ]),
      )
    : [];
  const count = (id: SettingsSection) => matches.filter((row) => row.section === id).length;

  const renderRow = (row: SettingRow) => (
    <div
      className={`setting-row${row.wide ? " setting-row-wide" : ""}${row.modified ? " is-modified" : ""}`}
      key={row.id}
      data-setting={row.id}
    >
      <span className="setting-text">
        <strong>
          <Highlighted text={t(row.title)} query={query} />
        </strong>
        <small>
          <Highlighted text={t(row.description)} query={query} />
        </small>
      </span>
      <span className="setting-control">
        {row.modified && row.onReset && (
          <button
            type="button"
            className="icon-button setting-reset"
            onClick={row.onReset}
            aria-label={t("settings.resetNamedToDefault", { name: t(row.title) })}
            title={t("settings.resetToDefault")}
          >
            <Icon name="undo-2" size={13} />
          </button>
        )}
        {row.control}
      </span>
    </div>
  );
  const current = settingsSections.find((item) => item.id === section)!;
  const choose = (id: SettingsSection) => {
    setQuery("");
    setSection(id);
  };

  return (
    <dialog
      ref={dialog}
      className="theme-settings"
      aria-labelledby="theme-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          search.current?.focus();
          search.current?.select();
        }
      }}
    >
      <header>
        <h2 id="theme-settings-title">
          <Icon name="settings-2" size={15} />
          {t("settings.title")}
        </h2>
        <button
          className="icon-button"
          onClick={onClose}
          aria-label={t("settings.close")}
          title={t("settings.close")}
        >
          <Icon name="x" />
        </button>
      </header>
      <div className="settings-body">
        <div className="settings-sidebar">
          <label className="settings-search">
            <Icon name="search" size={13} />
            <input
              ref={search}
              type="search"
              value={query}
              placeholder={t("settings.search")}
              aria-label={t("settings.search")}
              aria-controls="settings-section-panel"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                }
              }}
            />
          </label>
          <nav
            className="settings-navigation"
            role="tablist"
            aria-label={t("settings.sections")}
            aria-orientation="vertical"
            onKeyDown={(event) => {
              if (
                !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(
                  event.key,
                )
              )
                return;
              event.preventDefault();
              const tabs = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
              );
              const index = settingsSections.findIndex((item) => item.id === section);
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? tabs.length - 1
                    : Math.max(
                        0,
                        Math.min(
                          tabs.length - 1,
                          index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1),
                        ),
                      );
              choose(settingsSections[next].id);
              tabs[next]?.focus();
            }}
          >
            {settingsSections.map((item, index) => (
              <Fragment key={item.id}>
                {item.group !== settingsSections[index - 1]?.group && (
                  <span className="settings-nav-group" role="presentation">
                    {t(item.group)}
                  </span>
                )}
                <button
                  type="button"
                  id={`settings-tab-${item.id}`}
                  role="tab"
                  aria-selected={!searching && section === item.id}
                  aria-controls="settings-section-panel"
                  tabIndex={section === item.id ? 0 : -1}
                  className={searching && !count(item.id) ? "settings-tab-empty" : undefined}
                  onClick={() => choose(item.id)}
                >
                  <Icon name={item.icon} size={15} />
                  <span>{t(item.label)}</span>
                  {!searching &&
                    item.id === "about" &&
                    (appUpdate.phase === "available" || appUpdate.phase === "ready") && (
                      <span
                        className={`settings-tab-dot${appUpdate.phase === "ready" ? " is-ready" : ""}`}
                        aria-hidden="true"
                      />
                    )}
                  {searching && count(item.id) > 0 && (
                    <span className="settings-tab-count">{count(item.id)}</span>
                  )}
                </button>
              </Fragment>
            ))}
          </nav>
        </div>
        <section
          className="settings-content"
          id="settings-section-panel"
          role={searching ? "region" : "tabpanel"}
          aria-label={searching ? t("settings.searchResults") : undefined}
          aria-labelledby={searching ? undefined : `settings-tab-${section}`}
          tabIndex={0}
        >
          {searching ? (
            matches.length ? (
              settingsSections
                .filter((item) => count(item.id))
                .map((item) => (
                  <Fragment key={item.id}>
                    <h3 className="settings-result-heading">
                      <Icon name={item.icon} size={13} />
                      {t(item.label)}
                    </h3>
                    <div className="settings-group">
                      {matches.filter((row) => row.section === item.id).map(renderRow)}
                    </div>
                  </Fragment>
                ))
            ) : (
              <p className="settings-empty" role="status">
                {t("settings.noMatches", { query: query.trim() })}
              </p>
            )
          ) : section === "about" ? (
            <AboutSettings onOpenWhatsNew={onOpenWhatsNew} />
          ) : section === "gitlab" ? (
            open ? (
              <PipelineSettings />
            ) : null
          ) : section === "credentials" ? (
            open ? (
              <GitCredentialSettings repositoryPaths={repositoryPaths} />
            ) : null
          ) : section === "accounts" ? (
            <GitAccountSettings
              accounts={gitAccounts}
              onChange={onGitAccountsChange}
              current={currentGitAccount}
            />
          ) : (
            <>
              <div className="settings-page-heading">
                <h3>{t(current.label)}</h3>
                <p>{t(current.description)}</p>
              </div>
              <div className="settings-group">
                {rows.filter((row) => row.section === section).map(renderRow)}
              </div>
            </>
          )}
        </section>
      </div>
    </dialog>
  );
}

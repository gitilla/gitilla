import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { useForgejoPreferences } from "./forgejoPreferences";
import { Icon } from "./WorkspaceControls";
import {
  cloneProtocols,
  filterRepositories,
  matchesRepository,
  repositoryVisibility,
  type RemoteRepository,
} from "./cloneHelpers";

type Page = { items: RemoteRepository[]; nextPage: number | null };
type Connection = { provider: keyof typeof names; instance: string; username: string };
const names = { github: "GitHub", gitlab: "GitLab", forgejo: "Forgejo / Gitea" };
const icons = { github: "github", gitlab: "git-merge", forgejo: "git-fork" };

export function useCloneSources() {
  const connections: Connection[] = [
    ...useGitHubPreferences().connections.map((c) => ({ ...c, provider: "github" as const })),
    ...useGitLabPreferences().connections.map((c) => ({ ...c, provider: "gitlab" as const })),
    ...useForgejoPreferences().connections.map((c) => ({ ...c, provider: "forgejo" as const })),
  ];
  return connections.map(({ provider, instance, username }) => {
    const host = instance.replace(/^https?:\/\//, "").replace(/\/$/, "");
    const multiple = connections.some((c) => c.provider === provider && c.instance !== instance);
    return {
      provider,
      instance,
      username,
      id: [provider, instance, username].join(" "),
      icon: icons[provider],
      label: multiple ? host : names[provider],
      title: `${names[provider]} · ${host} · @${username}`,
    };
  });
}

export default function CloneBrowser({
  provider,
  instance,
  selected,
  onSelect,
}: Connection & {
  selected?: RemoteRepository;
  onSelect: (repo?: RemoteRepository) => void;
}) {
  const { t, locale } = useI18n();
  const [filters, setFilters] = useState({
    search: "",
    visibility: "",
    recent: true,
    membership: new URL(instance).hostname === "gitlab.com",
  });
  const { search, visibility, recent, membership } = filters;
  const [items, setItems] = useState<RemoteRepository[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [next, setNext] = useState<number | null>(null);
  const [limit, setLimit] = useState(50);
  const [request, setRequest] = useState({ page: 1 });
  // GitLab's project catalogue can include the entire public instance. Filter it server-side.
  const gitlab = provider === "gitlab";
  const serverFilters = gitlab ? filters : null;

  function changeFilters(change: Partial<typeof filters>) {
    const updated = { ...filters, ...change };
    setFilters(updated);
    setLimit(50);
    if (selected && (gitlab || !matchesRepository(selected, updated.search, updated.visibility))) {
      onSelect();
    }
    if (gitlab) {
      setItems([]);
      setLoading(true);
      setRequest({ page: 1 });
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailure("");
    setNext(null);
    if (request.page === 1) setItems([]);
    async function load() {
      let page = request.page;
      try {
        while (!cancelled) {
          const args = serverFilters
            ? { instance, pageNumber: page, ...serverFilters }
            : { instance, page };
          const result = await invoke<Page>(provider + "_repositories", args);
          if (cancelled) return;
          setItems((previous) => {
            const repos = new Map(previous.map((r) => [r.fullName, r]));
            for (const repo of result.items) repos.set(repo.fullName, repo);
            return [...repos.values()];
          });
          if (!result.items.length || !result.nextPage || result.nextPage <= page) break;
          if (gitlab) {
            setNext(result.nextPage);
            break;
          }
          page = result.nextPage;
        }
      } catch (error) {
        if (cancelled) return;
        const code =
          error && typeof error === "object" && "code" in error ? error.code : "internal";
        setFailure(provider + ".error." + code);
        setNext(page);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    const timer = window.setTimeout(load, gitlab && request.page === 1 ? 250 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [provider, instance, serverFilters, gitlab, request]);

  const results = useMemo(
    () => (gitlab ? items : filterRepositories(items, search, visibility, recent)),
    [gitlab, items, search, visibility, recent],
  );
  const date = useMemo(
    () => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }),
    [locale],
  );
  const today = new Date().toDateString();
  const visible = results.slice(0, limit);

  // Keep an explicit selection on retries, even if it came from a later page.
  useEffect(() => {
    if (selected) return;
    const first = results.find((repo) => cloneProtocols(repo).length);
    if (first) onSelect(first);
  }, [selected, results, onSelect]);

  return (
    <>
      <div className="clone-filters">
        <div className="clone-search">
          <Icon name="search" size={15} />
          <input
            type="text"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-label={t("clone.search")}
            placeholder={t("clone.search")}
            value={search}
            onChange={(e) => changeFilters({ search: e.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </div>
        <select
          aria-label={t("clone.visibility")}
          value={visibility}
          onChange={(e) => changeFilters({ visibility: e.target.value })}
        >
          <option value="">{t("clone.all")}</option>
          {["public", "internal", "private"].map((v) => (
            <option key={v} value={v}>
              {t(`clone.${v}`)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("clone.sort")}
          value={recent ? "updated" : "name"}
          onChange={(e) => changeFilters({ recent: e.target.value === "updated" })}
        >
          <option value="updated">{t("clone.recent")}</option>
          <option value="name">{t("clone.byName")}</option>
        </select>
        {gitlab && (
          <label className="clone-checkbox">
            <input
              type="checkbox"
              checked={membership}
              onChange={(e) => changeFilters({ membership: e.target.checked })}
            />
            {t("clone.membership")}
          </label>
        )}
      </div>
      <div className="clone-results" aria-busy={loading}>
        {visible.map((repo) => {
          const updated = new Date(repo.updatedAt ?? "");
          const available = cloneProtocols(repo).length > 0;
          const access = repositoryVisibility(repo);
          const separator = repo.fullName.lastIndexOf("/");
          const label = `${repo.fullName} · ${t(`clone.${access}`)}`;
          return (
            <button
              type="button"
              key={repo.fullName}
              disabled={!available}
              aria-pressed={selected?.fullName === repo.fullName}
              title={available ? label : t("clone.noProtocol")}
              aria-label={label}
              onClick={() => onSelect(repo)}
            >
              <Icon name="folder-git-2" size={15} />
              <span className="clone-repo-name">
                <strong>{repo.fullName.slice(separator + 1)}</strong>
                {separator >= 0 && <small>{repo.fullName.slice(0, separator)}</small>}
              </span>
              {!available ? (
                <small>{t("clone.noProtocol")}</small>
              ) : access === "private" ? (
                <Icon name="lock" size={12} />
              ) : (
                access !== "public" && <small>{t(`clone.${access}`)}</small>
              )}
              {repo.updatedAt && Number.isFinite(updated.getTime()) && (
                <time dateTime={repo.updatedAt} title={updated.toLocaleString(locale)}>
                  {updated.toDateString() === today
                    ? t("graph.period.today")
                    : date.format(updated)}
                </time>
              )}
            </button>
          );
        })}
        {loading && <span role="status">{t("common.loading")}</span>}
        {!loading && !failure && !results.length && (
          <span role="status">{t("clone.noResults")}</span>
        )}
        {failure && (
          <span role="alert">
            {t(failure) === failure ? t(provider + ".error.internal") : t(failure)}
          </span>
        )}
        {results.length > limit && (
          <button type="button" onClick={() => setLimit(limit + 50)}>
            {t("clone.more")}
          </button>
        )}
        {next && results.length <= limit && (
          <button
            type="button"
            onClick={() => {
              setLimit(limit + 50);
              setRequest({ page: next });
            }}
          >
            {t(failure ? "common.retry" : "clone.more")}
          </button>
        )}
      </div>
    </>
  );
}

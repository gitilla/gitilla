import type { GitLabPreferences, GitLabUser } from "./gitlab";

// All three pipeline providers store the same connection and repository fields.
// Keep provider-specific notification preferences intact when changing either.
type PipelinePreferences = Pick<GitLabPreferences, "connections" | "repositories">;

export function selectPipelineRemote(path: string, remote: string) {
  return <T extends PipelinePreferences>(value: T): T => {
    const entry = value.repositories[path];
    return {
      ...value,
      repositories: {
        ...value.repositories,
        [path]: { ...entry, remote, bindings: entry?.bindings ?? {} },
      },
    };
  };
}

export function bindPipelineRemote(path: string, remote: string, instance: string) {
  return <T extends PipelinePreferences>(value: T): T => ({
    ...value,
    repositories: {
      ...value.repositories,
      [path]: { remote, bindings: { ...value.repositories[path]?.bindings, [remote]: instance } },
    },
  });
}

export function unbindPipelineRemote(path: string, remote: string) {
  return <T extends PipelinePreferences>(value: T): T => {
    const entry = value.repositories[path];
    if (!entry) return value;
    const bindings = { ...entry.bindings };
    delete bindings[remote];
    return {
      ...value,
      repositories: { ...value.repositories, [path]: { ...entry, bindings } },
    };
  };
}

export function connectPipelineAccount(
  path: string,
  remote: string | null,
  activeInstance: string | undefined,
  instance: string,
  user: GitLabUser,
) {
  return <T extends PipelinePreferences>(value: T): T => {
    const next =
      remote && activeInstance !== instance
        ? bindPipelineRemote(path, remote, instance)(value)
        : value;
    return {
      ...next,
      connections: [
        ...value.connections.filter((connection) => connection.instance !== instance),
        { instance, ...user },
      ],
    };
  };
}

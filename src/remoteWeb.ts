import type { GitLabRemote } from "./gitlab";

export type RemoteLocation = Pick<GitLabRemote, "host" | "project" | "instance"> & {
  origin?: string | null;
};

// The repository's page on its hosting service: an HTTPS remote keeps its own origin (port and URL prefix included), SSH falls back to HTTPS on the same host.
export function remoteWebUrl(remote: RemoteLocation, branch?: string | null): string | null {
  const base =
    remote.origin ??
    (/^[a-z0-9.-]+$/.test(remote.host) && remote.host.includes(".")
      ? `https://${remote.host}`
      : null);
  if (!base?.startsWith("https://")) return null;
  const project = remote.project.split("/").map(encodeURIComponent).join("/");
  const page = `${base}/${project}`;
  if (!branch) return page;
  const path = branch.split("/").map(encodeURIComponent).join("/");
  if (remote.host === "github.com") return `${page}/tree/${path}`;
  if (remote.host === "bitbucket.org") return `${page}/src/${path}`;
  if (remote.instance || remote.host.includes("gitlab")) return `${page}/-/tree/${path}`;
  return page;
}

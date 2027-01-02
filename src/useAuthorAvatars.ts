import { useEffect, useMemo, useState } from "react";
import { authorAvatar } from "./commitAvatars";
import type { History } from "./historyTypes";

export function useAuthorAvatars(
  repositoryPath: string,
  history: History | null,
  avatars: boolean,
) {
  const [authorAvatars, setAuthorAvatars] = useState<Record<string, string>>({});
  const emails = useMemo(() => {
    const stashes = new Set(
      history?.refs.filter((ref) => ref.kind === "stash").map((ref) => ref.target),
    );
    return JSON.stringify(
      [
        ...new Set(
          avatars
            ? history?.commits
                .filter((commit) => !stashes.has(commit.id))
                .map((commit) => commit.authorEmail?.trim().toLowerCase())
                .filter(Boolean)
            : [],
        ),
      ].sort(),
    );
  }, [avatars, history]);
  const githubRepository = history?.githubRepository;
  useEffect(() => {
    setAuthorAvatars({});
    if (!avatars) return;
    let current = true;
    const pending = JSON.parse(emails) as string[];
    void Promise.all(
      pending.map(
        async (email) =>
          [email, await authorAvatar(email, !!githubRepository).catch(() => null)] as const,
      ),
    ).then((entries) => {
      if (current) {
        setAuthorAvatars(
          Object.fromEntries(
            entries.filter((entry): entry is readonly [string, string] => entry[1] !== null),
          ),
        );
      }
    });
    return () => {
      current = false;
    };
  }, [avatars, emails, githubRepository, repositoryPath]);

  return authorAvatars;
}

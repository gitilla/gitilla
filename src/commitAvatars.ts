export async function authorAvatar(email: string, github = false): Promise<string | null> {
  email = email.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (github) {
    const url = new URL("https://avatars.githubusercontent.com/u/e");
    url.searchParams.set("email", email);
    url.searchParams.set("s", "48");
    return url.href;
  }
  // shortcut: other Git hosting services use Gravatar until their own avatar lookup is needed.
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  return `https://www.gravatar.com/avatar/${hash}?s=48&d=404`;
}

export type CommitPerson = { name: string; email: string };
const coAuthorTrailer = /^\s*co-authored-by:\s*(.*?)\s*<([^<>\s]+)>\s*$/i;

// Co-authored-by trailers become people; the remaining text is the description to show.
export function splitCoAuthors(
  description: string,
  authorEmail = "",
): { coAuthors: CommitPerson[]; description: string } {
  const seen = new Set([authorEmail.trim().toLowerCase()]);
  const coAuthors: CommitPerson[] = [];
  const lines = description.split("\n").filter((line) => {
    const match = coAuthorTrailer.exec(line);
    if (!match) return true;
    const email = match[2].toLowerCase();
    if (!seen.has(email)) {
      seen.add(email);
      coAuthors.push({ name: match[1] || match[2], email: match[2] });
    }
    return false;
  });
  return { coAuthors, description: lines.join("\n").trim() };
}

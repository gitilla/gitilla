export async function authorAvatar(email: string, githubRepository?: string | null): Promise<string | null> {
  email = email.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (githubRepository && /^[\w.-]+\/[\w.-]+$/.test(githubRepository)) {
    const url = new URL("https://avatars.githubusercontent.com/u/e");
    url.searchParams.set("email", email);
    url.searchParams.set("s", "48");
    return url.href;
  }
  // shortcut: other Git hosting services use Gravatar until their own avatar lookup is needed.
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email))), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `https://www.gravatar.com/avatar/${hash}?s=48&d=404`;
}

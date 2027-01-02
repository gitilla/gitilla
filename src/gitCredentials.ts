// HTTPS credentials Git could not find (see src-tauri/src/credentials.rs). The backend reports
// them as a coded message, possibly nested inside the command's own error; the dialog asks the
// user for them and the command runs again.
export type CredentialRequest = { origin: string; username: string; rejected: boolean };
type Prompt = (request: CredentialRequest) => Promise<boolean>;

const codedMessages = /\u0001([^\u0001\u0002]*)\u0002/g;

export function credentialRequest(error: unknown, depth = 0): CredentialRequest | null {
  if (depth > 8) return null;
  for (const match of String(error).matchAll(codedMessages)) {
    let value: { key?: unknown; params?: Record<string, unknown> };
    try {
      value = JSON.parse(match[1]);
    } catch {
      continue;
    }
    const params = value.params && typeof value.params === "object" ? value.params : {};
    if (
      (value.key === "credentials.error.required" || value.key === "credentials.error.rejected") &&
      params.origin
    ) {
      return {
        origin: String(params.origin),
        username: String(params.username ?? ""),
        rejected: value.key === "credentials.error.rejected",
      };
    }
    for (const param of Object.values(params)) {
      const found = credentialRequest(param, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

let prompt: Prompt | null = null;
// Parallel commands that hit the same server share one dialog.
let pending: Promise<boolean> | null = null;

/** Registers the dialog that asks for credentials; `null` when it unmounts. */
export function setCredentialPrompt(next: Prompt | null) {
  prompt = next;
}

const maxAttempts = 5;

/** Runs `command`, asking for credentials and running it again while Git needs them. */
export async function withCredentials<T>(command: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await command();
    } catch (error) {
      const request = attempt < maxAttempts ? credentialRequest(error) : null;
      if (!request || !prompt) throw error;
      pending ??= prompt(request).finally(() => {
        pending = null;
      });
      // Cancelled: the original error explains what failed.
      if (!(await pending)) throw error;
    }
  }
}

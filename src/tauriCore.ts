// Every `@tauri-apps/api/core` import in the app resolves here (see vite.config.ts), so each
// backend command can be timed for the diagnostics log without touching its call sites.
// Tauri defines `__TAURI_INTERNALS__.invoke` as read-only, so it cannot be wrapped in place.
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { recordCommand } from "./diagnostics";
export * from "@tauri-apps/api/core";

export async function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  const started = performance.now();
  try {
    const value = await tauriInvoke<T>(command, args, options);
    recordCommand(command, performance.now() - started);
    return value;
  } catch (error) {
    recordCommand(command, performance.now() - started, error ?? "unknown error");
    throw error;
  }
}

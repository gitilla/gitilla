import type { HighlightedDiff } from "./syntax.ts";
import {
  computeDiffHighlighting,
  type DiffHighlightRequest,
  type DiffHighlightResponse,
} from "./diffHighlight.worker.ts";

export const SYNC_HIGHLIGHT_LINE_LIMIT = 250;

let sharedWorker: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (value: HighlightedDiff) => void; reject: (reason: unknown) => void }
>();

function getWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined") return null;
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL("./diffHighlight.worker.ts", import.meta.url), {
        type: "module",
      });
      sharedWorker.onmessage = (event: MessageEvent<DiffHighlightResponse>) => {
        const { id, oldEntries, newEntries } = event.data;
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        entry.resolve({ old: new Map(oldEntries), new: new Map(newEntries) });
      };
      sharedWorker.onerror = (error) => {
        workerUnavailable = true;
        sharedWorker?.terminate();
        sharedWorker = null;
        for (const [id, entry] of pending) {
          pending.delete(id);
          entry.reject(error);
        }
      };
    } catch {
      workerUnavailable = true;
      return null;
    }
  }
  return sharedWorker;
}

export function requestDiffHighlighting(
  request: Omit<DiffHighlightRequest, "id">,
  signal?: AbortSignal,
): Promise<HighlightedDiff> {
  const worker = getWorker();
  if (!worker) {
    return new Promise((resolve) => {
      const run = () => {
        if (signal?.aborted) return;
        resolve(computeDiffHighlighting(request));
      };
      if (typeof queueMicrotask === "function") queueMicrotask(run);
      else setTimeout(run, 0);
    });
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return;
    const id = nextRequestId++;
    const onAbort = () => {
      pending.delete(id);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(id, {
      resolve: (value) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      },
      reject: (reason) => {
        signal?.removeEventListener("abort", onAbort);
        // If the worker crashed mid-flight, fall back cleanly on the main thread.
        if (!signal?.aborted) {
          try {
            resolve(computeDiffHighlighting(request));
            return;
          } catch {
            // fall through to reject
          }
        }
        reject(reason);
      },
    });
    worker.postMessage({ ...request, id } satisfies DiffHighlightRequest);
  });
}

export { computeDiffHighlighting };

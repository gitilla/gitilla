import type { JobLog, PipelineDetail } from "./gitlab";

const MAX_FINISHED_DETAILS = 25;
const MAX_FINISHED_LOGS = 6;
const MAX_FINISHED_LOG_CHARS = 4 * 1024 * 1024;

export function touchLru<T>(map: Map<string, T>, key: string): T | undefined {
  const value = map.get(key);
  if (value !== undefined) {
    map.delete(key);
    map.set(key, value);
  }
  return value;
}

export function setBoundedDetails(
  map: Map<string, PipelineDetail>,
  key: string,
  value: PipelineDetail,
) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_FINISHED_DETAILS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function setBoundedLogs(map: Map<string, JobLog>, key: string, value: JobLog) {
  map.delete(key);
  if (value.text.length > MAX_FINISHED_LOG_CHARS) return;
  map.set(key, value);
  let total = 0;
  for (const entry of map.values()) total += entry.text.length;
  while (map.size > MAX_FINISHED_LOGS || (total > MAX_FINISHED_LOG_CHARS && map.size > 1)) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    total -= map.get(oldest)?.text.length ?? 0;
    map.delete(oldest);
  }
}

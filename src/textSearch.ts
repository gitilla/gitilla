// Plain, case-insensitive substring search used by the find bar of file views.
export function findInText(text: string, query: string): number[] {
  if (!query) return [];
  const haystack = text.toLowerCase(),
    needle = query.toLowerCase();
  const starts: number[] = [];
  for (
    let index = haystack.indexOf(needle);
    index !== -1;
    index = haystack.indexOf(needle, index + needle.length)
  )
    starts.push(index);
  return starts;
}

// Enter and Shift+Enter walk the matches and wrap around at either end.
export function nextMatchIndex(current: number, count: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return backwards ? count - 1 : 0;
  return (current + (backwards ? count - 1 : 1)) % count;
}

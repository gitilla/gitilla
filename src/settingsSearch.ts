// Settings search: every word of the query must appear somewhere in the row's texts,
// ignoring case and accents ("densita" finds "Densità").
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const words = (query: string) => fold(query).split(/\s+/).filter(Boolean);

export function matchesSearch(query: string, texts: string[]) {
  const haystack = fold(texts.join(" "));
  return words(query).every((word) => haystack.includes(word));
}

// Ranges of `text` to highlight for `query`, merged and in order. Folding works per
// character so the offsets stay those of the original text.
export function searchRanges(text: string, query: string): [number, number][] {
  const starts: number[] = [];
  let joined = "";
  for (const char of text)
    for (let unit = 0; unit < char.length; unit++) {
      starts.push(joined.length);
      if (!unit) joined += fold(char);
    }
  // Index of the original character whose folded text contains `offset`.
  const toIndex = (offset: number) => {
    let index = starts.length - 1;
    while (index > 0 && starts[index] > offset) index--;
    return index;
  };
  const ranges: [number, number][] = [];
  for (const word of words(query)) {
    for (let at = joined.indexOf(word); at !== -1; at = joined.indexOf(word, at + word.length))
      ranges.push([toIndex(at), toIndex(at + word.length - 1) + 1]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

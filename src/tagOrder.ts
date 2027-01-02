// Tags are ordered by the numbers in their names only: "v1.10.0", "release-1.10" and "1.10" all sort as 1.10,
// so letters, prefixes and separators never decide the order. Tags without numbers always go at the end.
const nameCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function tagNumbers(name: string) {
  return (name.match(/\d+/g) ?? []).map((part) => BigInt(part));
}

function compareNumbers(a: bigint[], b: bigint[]) {
  for (let index = 0; index < Math.min(a.length, b.length); index++)
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  return a.length - b.length;
}

export function compareTagNames(a: string, b: string, descending = false) {
  const left = tagNumbers(a),
    right = tagNumbers(b);
  if (!left.length || !right.length)
    return left.length ? -1 : right.length ? 1 : nameCollator.compare(a, b);
  return (descending ? -1 : 1) * (compareNumbers(left, right) || nameCollator.compare(a, b));
}

export function sortTagNames<T>(tags: readonly T[], name: (tag: T) => string, descending = false) {
  return [...tags].sort((a, b) => compareTagNames(name(a), name(b), descending));
}

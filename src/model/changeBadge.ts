/** Number of distinct paths: a staged file that was edited again is in two lists. */
export function countDistinct(lists: readonly (readonly string[])[]): number {
  return new Set(lists.flat()).size;
}

/** Total for the Activity Bar icon; `breakdown` has a line per changed repository when there are several. */
export function changeBadge(
  repos: readonly { name: string; count: number }[],
): { value: number; breakdown: string[] } | undefined {
  const value = repos.reduce((sum, r) => sum + r.count, 0);
  if (value === 0) {
    return undefined;
  }
  const breakdown = repos.length > 1 ? repos.filter((r) => r.count > 0).map((r) => `${r.name}: ${r.count}`) : [];
  return { value, breakdown };
}

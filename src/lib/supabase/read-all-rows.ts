/** Below PostgREST's `max_rows` (1,000), which silently truncates larger responses. */
const READ_PAGE_SIZE = 500;

/**
 * Reads a list that can outgrow one PostgREST response. `readPage` must order by
 * a unique key and, when given the last row read, return only rows after its
 * key. Unlike an offset, that neither repeats nor skips a row when another
 * writer adds or removes rows between pages.
 */
export async function readAllRows<T>(
  readPage: (
    limit: number,
    after: T | undefined,
  ) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await readPage(READ_PAGE_SIZE, rows.at(-1));
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < READ_PAGE_SIZE) return rows;
  }
}

/** Pages arrive in key order, so a list shown by name is sorted once it is whole. */
export function sortByFullName<T extends { full_name: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.full_name.localeCompare(b.full_name, "en"));
}

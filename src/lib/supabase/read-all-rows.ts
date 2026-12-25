/** Below PostgREST's `max_rows` (1,000), which silently truncates larger responses. */
const READ_PAGE_SIZE = 500;

/**
 * Reads a list that can outgrow one PostgREST response. `readPage` must order by
 * a unique key, so that pages neither repeat nor skip rows.
 */
export async function readAllRows<T>(
  readPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += READ_PAGE_SIZE) {
    const { data, error } = await readPage(from, from + READ_PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < READ_PAGE_SIZE) return rows;
  }
}

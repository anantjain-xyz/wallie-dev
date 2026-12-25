import "server-only";

const PAGE_SIZE = 500;

/**
 * Every row of a read. The Data API cuts a longer response off without saying
 * so, so the query must set a total order and pass both bounds to `range`.
 */
export async function readPages<T>(
  query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await query(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

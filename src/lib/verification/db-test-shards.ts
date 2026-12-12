// Pure rules behind `pnpm check:db-tests --shard <index>/<count>`, which CI uses
// to spread the pgTAP suite over several jobs, each with its own isolated local
// Supabase. scripts/check-db-tests.ts owns the file system and the Supabase CLI.
//
// Shards are balanced by recorded per-file seconds (scripts/db-test-timings.json,
// refreshed with `pnpm check:db-tests --record-timings`). Every file lands in
// exactly one shard whatever the weights say. A file without a recorded weight
// counts as the median weight, so stale weights only cost balance, never coverage.

export type DbTestShard = { index: number; count: number };

/** Parses `<index>/<count>`, 1-based like `vitest --shard`. */
export function parseDbTestShard(spec: string): DbTestShard {
  const match = /^(\d+)\/(\d+)$/.exec(spec.trim());
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || count < 1 || index < 1 || index > count) {
    throw new Error(
      `Invalid --shard "${spec}". Use <index>/<count> with 1 <= index <= count, e.g. --shard 2/4.`,
    );
  }
  return { index, count };
}

function median(values: readonly number[]): number {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * Splits `files` (keys of `weights`, e.g. `approver_eligibility.sql`) into
 * `count` groups with greedy longest-first assignment to the least-loaded group.
 * Deterministic for the same inputs; each group keeps the files' sorted order.
 */
export function partitionDbTests(
  files: readonly string[],
  weights: Readonly<Record<string, number>>,
  count: number,
): string[][] {
  const known = Object.values(weights).filter((value) => Number.isFinite(value) && value > 0);
  const fallback = median(known);
  const weightOf = (file: string) => {
    const value = weights[file];
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const unique = [...new Set(files)].sort();
  const groups = Array.from({ length: count }, () => ({ load: 0, files: [] as string[] }));
  const heaviestFirst = [...unique].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b));
  for (const file of heaviestFirst) {
    let target = groups[0]!;
    for (const group of groups) if (group.load < target.load) target = group;
    target.load += weightOf(file);
    target.files.push(file);
  }
  return groups.map((group) => group.files.sort());
}

/** The files of one shard. */
export function selectDbTestShard(
  files: readonly string[],
  weights: Readonly<Record<string, number>>,
  shard: DbTestShard,
): string[] {
  return partitionDbTests(files, weights, shard.count)[shard.index - 1]!;
}

// `<path> ...... ok`; NOTICE output can push the verdict onto a later line.
const resultLine = /^(\S+\.(?:sql|pg)) \.+/;

/**
 * Reads approximate per-file durations from `pg_prove` output lines stamped
 * with the time each line completed. A file's duration runs from the previous
 * result line (or `startedAt`) to its own. Paths are returned relative to
 * `root`; good enough to balance shards, not a benchmark.
 */
export function measureDbTestDurations(
  lines: readonly { at: number; text: string }[],
  startedAt: number,
  root: string,
): Record<string, number> {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  const durations: Record<string, number> = {};
  let previous = startedAt;
  for (const { at, text } of lines) {
    const match = resultLine.exec(text);
    if (!match?.[1]?.startsWith(prefix)) continue;
    durations[match[1].slice(prefix.length)] = Math.max(
      0.1,
      Math.round((at - previous) / 100) / 10,
    );
    previous = at;
  }
  return durations;
}

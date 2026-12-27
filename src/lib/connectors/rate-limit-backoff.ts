const extraSecondsPerLimit = 30;
const maxExtraSeconds = 120;

const limitsInARow = new Map<string, number>();

/**
 * Records one provider answer for an installation and returns the wait to store
 * after a rate limit. The first limit keeps the provider's own delay. Each
 * further limit in a row waits at least 30 s longer (0, 30, 60, 90, 120), so a
 * message's six attempts last about five minutes even when the provider keeps
 * answering with a delay of a few seconds. The count lives in this process.
 */
export function rateLimitBackoff(
  installation: string,
  limited: boolean,
  retryAfterSeconds?: number,
): number | undefined {
  if (!limited) {
    limitsInARow.delete(installation);
    return retryAfterSeconds;
  }
  const previous = limitsInARow.get(installation) ?? 0;
  limitsInARow.set(installation, previous + 1);
  if (previous === 0) return retryAfterSeconds;
  return Math.max(
    retryAfterSeconds ?? 0,
    Math.min(previous * extraSecondsPerLimit, maxExtraSeconds),
  );
}

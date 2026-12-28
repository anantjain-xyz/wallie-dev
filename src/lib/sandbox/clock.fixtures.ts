export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What `promise` came to, and when, on the fake clock. */
export function observe<T>(promise: Promise<T>) {
  const startedAt = Date.now();
  const seen: { error?: unknown; settledAfter?: number; value?: T } = {};
  void promise.then(
    (value) => Object.assign(seen, { settledAfter: Date.now() - startedAt, value }),
    (error: unknown) => Object.assign(seen, { error, settledAfter: Date.now() - startedAt }),
  );
  return seen;
}

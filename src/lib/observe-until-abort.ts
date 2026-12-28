/** Settles with `operation`, or rejects with the signal's reason as soon as it aborts. */
export async function observeUntilAbort<T>(
  signal: AbortSignal,
  operation: () => PromiseLike<T>,
): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void;
  const abort = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const work = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return operation();
  });

  try {
    const result = await Promise.race([work, abort]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

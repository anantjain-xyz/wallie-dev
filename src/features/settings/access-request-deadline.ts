export const ACCESS_REQUEST_TIMEOUT_MS = 15_000;
/** Route handlers may run for up to 300 s, so an answer can’t arrive after this. */
export const LONGEST_ROUTE_TIMEOUT_MS = 305_000;

/** The server didn’t answer in time, so whether the request took effect is unknown. */
export class RequestDeadlineError extends Error {}

export async function withAccessDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs = ACCESS_REQUEST_TIMEOUT_MS,
) {
  const controller = new AbortController();
  let timer: number | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        controller.abort();
        reject(
          new RequestDeadlineError(
            "Couldn’t confirm the result. Refresh the page to check it before trying again.",
          ),
        );
      }, timeoutMs);
    });
    return await Promise.race([deadline, request(controller.signal)]);
  } finally {
    window.clearTimeout(timer);
  }
}

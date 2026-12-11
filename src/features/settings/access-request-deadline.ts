export const ACCESS_REQUEST_TIMEOUT_MS = 15_000;

export async function withAccessDeadline<T>(request: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let timer: number | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        controller.abort();
        reject(new Error("Access request timed out."));
      }, ACCESS_REQUEST_TIMEOUT_MS);
    });
    return await Promise.race([deadline, request(controller.signal)]);
  } finally {
    window.clearTimeout(timer);
  }
}

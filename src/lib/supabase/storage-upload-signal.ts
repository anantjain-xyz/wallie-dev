import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

const uploadSignal = new AsyncLocalStorage<AbortSignal>();

export function withStorageUploadSignal<T>(signal: AbortSignal | undefined, upload: () => T): T {
  return signal ? uploadSignal.run(signal, upload) : upload();
}

export const fetchWithStorageUploadSignal: typeof fetch = (request, init) => {
  const signal = uploadSignal.getStore();
  if (!signal) return fetch(request, init);
  const previous = init?.signal ?? (request instanceof Request ? request.signal : undefined);
  return fetch(request, {
    ...init,
    signal: previous ? AbortSignal.any([previous, signal]) : signal,
  });
};

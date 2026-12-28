import { useEffect, useRef } from "react";

/**
 * Reads one part of the bot's Details when it mounts (or each time `active` turns true) and
 * again on demand. A newer read, `active` turning false or unmounting abandons the one in
 * flight, which then reports nothing. Returns the reload; it never throws.
 */
export function useBotDetailsLoad<Payload, ErrorCode extends string>({
  active = true,
  errorFromResponse,
  onFailed,
  onLoaded,
  onStarted,
  path,
}: {
  active?: boolean;
  errorFromResponse: (status: number, body: unknown) => ErrorCode;
  onFailed: (error: ErrorCode | "network") => void;
  onLoaded: (payload: Payload) => void;
  onStarted: () => void;
  path: string;
}) {
  const controllerRef = useRef<AbortController | null>(null);

  async function load() {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    onStarted();
    try {
      const response = await fetch(path, { cache: "no-store", signal: controller.signal });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (response.ok) onLoaded(body as Payload);
      else onFailed(errorFromResponse(response.status, body));
    } catch {
      if (!controller.signal.aborted) onFailed("network");
    }
  }

  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
  });
  useEffect(() => {
    if (!active) return;
    void latestLoad.current();
    return () => controllerRef.current?.abort();
  }, [active]);

  return () => void load();
}

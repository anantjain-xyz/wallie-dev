/** How long a manager waits on a qualification or pull request POST before the controls return. */
export const IMPROVEMENT_REQUEST_DEADLINE_MS = 30_000;

export class ImprovementRequestStalled extends Error {}

/**
 * POSTs and reads the JSON body under one deadline, so a stalled request or
 * response body cannot leave a dialog locked. A stall says nothing about the
 * server: it may still have accepted the request, so callers retry with the
 * same idempotent command rather than assuming it failed.
 */
export async function postImprovementCommand(
  endpoint: string,
  init: RequestInit,
  deadlineMs = IMPROVEMENT_REQUEST_DEADLINE_MS,
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  try {
    const response = await fetch(endpoint, { ...init, method: "POST", signal: controller.signal });
    const body: unknown = await response.json().catch((failure: unknown) => {
      if (controller.signal.aborted) throw failure;
      return null;
    });
    return { status: response.status, ok: response.ok, body };
  } catch (failure) {
    if (controller.signal.aborted) throw new ImprovementRequestStalled();
    throw failure;
  } finally {
    clearTimeout(timer);
  }
}

export function routeError(body: unknown) {
  const message = body && typeof body === "object" && "error" in body && body.error;
  return typeof message === "string" ? message : null;
}

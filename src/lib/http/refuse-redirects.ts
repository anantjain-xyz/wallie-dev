/**
 * Fetch that never follows a redirect and never hands one to the caller.
 *
 * Node accepts `redirect: "error"` for this, but workerd throws on that value
 * while building the request, before anything is sent. Both accept
 * `redirect: "manual"`, which returns the 3xx unfollowed, so that response is
 * refused here with the TypeError `redirect: "error"` would have raised.
 * Use this in any module the Cloudflare worker can load.
 */
export async function fetchRefusingRedirects(
  input: Parameters<typeof fetch>[0],
  init: Omit<RequestInit, "redirect"> = {},
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const response = await fetcher(input, { ...init, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => undefined);
    throw new TypeError("The request was redirected.");
  }
  return response;
}

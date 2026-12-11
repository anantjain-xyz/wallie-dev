import { expect, it, vi } from "vitest";

import { fetchRefusingRedirects } from "./refuse-redirects";

it("asks for the redirect unfollowed and returns any other response", async () => {
  const response = Response.json({ ok: true });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
  const signal = new AbortController().signal;

  await expect(
    fetchRefusingRedirects("https://example.test/a", { method: "POST", signal }, fetcher),
  ).resolves.toBe(response);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("https://example.test/a", {
    method: "POST",
    signal,
    redirect: "manual",
  });
});

it.each([300, 301, 302, 303, 304, 307, 308, 399])(
  "refuses a %i without reading it or fetching its destination",
  async (status) => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue({
      status,
      headers: new Headers({ Location: "https://elsewhere.example.test/" }),
      body: { cancel },
    } as never);

    await expect(fetchRefusingRedirects("https://example.test/a", {}, fetcher)).rejects.toThrow(
      TypeError,
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

it("uses the global fetch at call time and cannot be given another redirect mode", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetcher);
  try {
    // @ts-expect-error The redirect mode is fixed.
    await fetchRefusingRedirects("https://example.test/a", { redirect: "follow" });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(fetcher.mock.calls[0]?.[1]).toEqual({ redirect: "manual" });
});

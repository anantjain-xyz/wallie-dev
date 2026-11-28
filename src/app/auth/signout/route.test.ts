import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { sessionSearchCookieName } from "@/lib/session-search-continuation";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { signOut } }),
}));

import { POST } from "./route";

const next = "/oauth/authorize?client_id=synthetic";

function requestWith(form: Record<string, string>) {
  return new NextRequest("https://wallie.dev/auth/signout", {
    method: "POST",
    body: new URLSearchParams(form),
  });
}

beforeEach(() => {
  signOut.mockReset();
});

it("switches only this browser session before continuing back to consent", async () => {
  signOut.mockResolvedValue({ error: null });
  const response = await POST(requestWith({ next, switchAccount: "1" }));
  const location = new URL(response.headers.get("location")!);
  expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  expect(response.status).toBe(303);
  expect(location.pathname).toBe("/login");
  expect(location.searchParams.get("next")).toBe(next);
  expect(response.cookies.get(sessionSearchCookieName)).toMatchObject({ value: "", maxAge: 0 });
});

it.each(["returned", "thrown"])(
  "keeps the exact invite and local scope after a %s provider error",
  async (method) => {
    const error = new Error("private provider details");
    if (method === "returned") signOut.mockResolvedValue({ error });
    else signOut.mockRejectedValue(error);
    const invite = "/invite/example%2Btoken";
    const response = await POST(requestWith({ next: invite, switchAccount: "1" }));
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/recovery");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      signOut: "failed",
      switchAccount: "1",
      next: invite,
    });
    expect(location.href).not.toContain("private");
    expect(response.cookies.get(sessionSearchCookieName)).toBeUndefined();

    signOut.mockResolvedValue({ error: null });
    const retried = await POST(requestWith(Object.fromEntries(location.searchParams)));
    const login = new URL(retried.headers.get("location")!);
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("next")).toBe(invite);
    expect(signOut.mock.calls).toEqual([[{ scope: "local" }], [{ scope: "local" }]]);
  },
);

it("keeps ordinary sign-out global and discards a nonlocal return on failure", async () => {
  signOut.mockResolvedValue({ error: new Error("Auth unavailable") });
  const response = await POST(
    requestWith({ next: "https://elsewhere.example.test/invite/sample" }),
  );
  const location = new URL(response.headers.get("location")!);
  expect(signOut).toHaveBeenCalledExactlyOnceWith();
  expect(Object.fromEntries(location.searchParams)).toEqual({
    signOut: "failed",
    switchAccount: "0",
  });
});

import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { sessionSearchCookieName } from "@/lib/session-search-continuation";

const { createSupabaseServerClient, signOut } = vi.hoisted(() => {
  const signOut = vi.fn();
  return { signOut, createSupabaseServerClient: vi.fn(async () => ({ auth: { signOut } })) };
});
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient }));

import { POST } from "./route";

const next = "/oauth/authorize?client_id=synthetic";

function requestWith(form: Record<string, string> | URLSearchParams) {
  return new NextRequest("https://wallie.dev/auth/signout", {
    method: "POST",
    body: new URLSearchParams(form),
  });
}

beforeEach(() => {
  createSupabaseServerClient.mockClear();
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

it("keeps the current Account form global without a switch flag", async () => {
  signOut.mockResolvedValue({ error: null });
  const response = await POST(requestWith({}));
  expect(signOut).toHaveBeenCalledExactlyOnceWith();
  expect(response.status).toBe(303);
  expect(new URL(response.headers.get("location")!).pathname).toBe("/login");
});

it("hands an ordinary sign-out failure back to Account without a continuation", async () => {
  signOut.mockResolvedValue({ error: new Error("Auth unavailable") });
  const response = await POST(requestWith({ next }));
  expect(response.status).toBe(303);
  const location = new URL(response.headers.get("location")!);
  expect(signOut).toHaveBeenCalledExactlyOnceWith();
  expect(location.pathname + location.search).toBe("/recovery?signOut=failed");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.cookies.get(sessionSearchCookieName)).toBeUndefined();
});

it.each([
  "switchAccount=0",
  "switchAccount=",
  "switchAccount=unexpected",
  "switchAccount=1&switchAccount=0",
  "switchAccount=1&switchAccount=1",
])("rejects a stale or ambiguous scope (%s) before reaching auth", async (form) => {
  const response = await POST(requestWith(new URLSearchParams(form)));
  expect(response.status).toBe(303);
  expect(new URL(response.headers.get("location")!).search).toBe("?signOut=failed");
  expect(createSupabaseServerClient).not.toHaveBeenCalled();
});

it("does not treat a missing form as the current Account action", async () => {
  const response = await POST(
    new NextRequest("https://wallie.dev/auth/signout", { method: "POST" }),
  );
  expect(response.status).toBe(303);
  expect(new URL(response.headers.get("location")!).search).toBe("?signOut=failed");
  expect(createSupabaseServerClient).not.toHaveBeenCalled();
});

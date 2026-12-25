import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/factory-oauth/browser-auth", async (load) => ({
  ...(await load<typeof import("@/lib/factory-oauth/browser-auth")>()),
  authenticateFactoryOAuthBrowser: mocks.actor,
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc: mocks.rpc }) }));

import { POST } from "./route";

const origin = "https://wallie.example.test";
const authorizationId = "56800000-0000-4000-8000-000000000001";
const factoryId = "56800000-0000-4000-8000-000000000004";
const callback = "https://client.example.test/callback";
const authorizeUrl = `${origin}/oauth/authorize?${new URLSearchParams({
  response_type: "code",
  client_id: authorizationId,
  redirect_uri: callback,
  scope: "sessions:read",
  code_challenge: "a".repeat(43),
  code_challenge_method: "S256",
})}`;

type Cause = {
  form?: [string, string][];
  body?: string;
  contentType?: string;
  actor?: { id: string; sessionId?: string } | null;
  /** Reading the signed-in user fails. */
  authError?: Error;
  rpc?: { data: unknown; error: { code: string } | null };
};
const allow: [string, string][] = [
  ["authorizationId", authorizationId],
  ["decision", "allow"],
  ["factoryIds", factoryId],
];
const receipt = { redirect_uri: callback, state: null, approved: true };
const refusedBy = (code: string): Cause => ({ rpc: { data: null, error: { code } } });

// Every branch that rejects a same-origin post, one entry per distinct cause.
const causes: Record<string, Cause> = {
  "no factory selected": { form: allow.slice(0, 2) },
  "empty body": { form: [] },
  "wrong content type": { body: "{}", contentType: "application/json" },
  "repeated decision": { form: [...allow, ["decision", "deny"]] },
  "unknown field": { form: [...allow, ["redirect_uri", callback]] },
  "malformed authorization": { form: [["authorizationId", "nope"], ...allow.slice(1)] },
  "unknown decision": { form: [allow[0], ["decision", "maybe"], allow[2]] },
  "repeated factory": { form: [...allow, allow[2]] },
  "expired login": { actor: null },
  "login without a session": { actor: { id: "user" } },
  "sign-in service unavailable": { authError: new Error("fetch failed") },
  "authority refused": refusedBy("42501"),
  "request gone": refusedBy("P0002"),
  "request invalid": refusedBy("22023"),
  "request already decided": refusedBy("PT409"),
  "database failure": refusedBy("57014"),
  "no receipt": { rpc: { data: null, error: null } },
  "unusable callback": { rpc: { data: { ...receipt, redirect_uri: "javascript:x" }, error: null } },
  "contradicting receipt": { rpc: { data: { ...receipt, approved: false }, error: null } },
};

// What browsers send for a page navigation: text/html anywhere, with or without parameters.
const htmlAccept = fc
  .tuple(
    fc.subarray(["application/xhtml+xml", "application/xml;q=0.9", "image/avif", "*/*;q=0.8"]),
    fc.constantFrom("text/html", "text/html;q=0.9", "text/html;level=1"),
    fc.nat(4),
    fc.constantFrom(",", ", "),
  )
  .map(([others, html, at, comma]) => others.toSpliced(at, 0, html).join(comma));
const referer = fc.constantFrom(
  undefined,
  authorizeUrl,
  `${origin}/oauth/authorize?client_id=broken`,
  `${origin}/settings`,
  authorizeUrl.replace(origin, "https://evil.example.test"),
  "not a url",
);

function submit(cause: Cause, headers: Record<string, string | undefined>) {
  mocks.actor
    .mockReset()
    .mockResolvedValue(cause.actor === undefined ? { id: "user", sessionId: "s" } : cause.actor);
  if (cause.authError) mocks.actor.mockRejectedValue(cause.authError);
  const result = cause.rpc ?? { data: receipt, error: null };
  mocks.rpc.mockReset().mockReturnValue({ single: async () => result });
  const sent = new Headers({
    "content-type": cause.contentType ?? "application/x-www-form-urlencoded",
  });
  for (const [name, value] of Object.entries(headers)) if (value) sent.set(name, value);
  return POST(
    new Request(`${origin}/oauth/authorize/decision`, {
      method: "POST",
      headers: sent,
      body: cause.body ?? new URLSearchParams(cause.form ?? allow).toString(),
    }),
  );
}

describe("OAuth consent decision", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  // Fix: 75b009e3 (#816)
  it("sends every rejected same-origin browser post to a local recovery or login page", async () => {
    for (const [name, cause] of Object.entries(causes)) {
      await fc.assert(
        fc.asyncProperty(htmlAccept, referer, async (accept, from) => {
          const response = await submit(cause, { origin, accept, referer: from });
          expect(response.status, name).toBe(303);
          const location = new URL(response.headers.get("location")!, origin);
          expect(location.origin, name).toBe(origin);
          const loggedOut = cause.actor !== undefined;
          expect(location.pathname, name).toBe(
            loggedOut && from === authorizeUrl ? "/login" : "/oauth/authorize/recover",
          );
          expect(await response.text()).toBe("");
        }),
        { numRuns: 15 },
      );
    }
  });

  // Fix: 75b009e3 (#816)
  it("answers every cross-origin post with 403 and no redirect", async () => {
    const foreign = fc.oneof(
      fc.constantFrom(undefined, "null", "http://wallie.example.test", `${origin}:8443`),
      fc.webUrl().map((url) => new URL(url).origin),
    );
    for (const cause of [{}, ...Object.values(causes)]) {
      await fc.assert(
        fc.asyncProperty(htmlAccept, referer, foreign, async (accept, from, source) => {
          const response = await submit(cause, { origin: source, accept, referer: from });
          expect(response.status).toBe(403);
          expect(response.headers.get("location")).toBeNull();
          expect(mocks.rpc).not.toHaveBeenCalled();
        }),
        { numRuns: 15 },
      );
    }
  });

  it("answers an API caller with a generic server error when the signed-in user cannot be read", async () => {
    const response = await submit(
      { authError: new Error("auth host 10.0.0.1 refused") },
      { origin, accept: "application/json" },
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "server_error" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

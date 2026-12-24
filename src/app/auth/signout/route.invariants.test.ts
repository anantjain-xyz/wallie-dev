import fc from "fast-check";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ client: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.client }));

import RecoveryPage from "@/app/recovery/page";

import { POST } from "./route";

const origin = "https://wallie.example.test";

// Local paths already in the form the browser's URL parser gives them.
const word = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_~.-]{0,11}$/);
const slug = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/);
const segment = fc.oneof(
  word,
  fc.tuple(word, fc.string({ unit: "grapheme" })).map(([a, b]) => a + encodeURIComponent(b)),
);
const query = fc
  .array(fc.tuple(word, fc.string({ unit: "grapheme" })), { minLength: 1, maxLength: 4 })
  .map((pairs) => `?${new URLSearchParams(pairs)}`);
// Any other local path. Only the sessions area rewrites its query, so it has its own generator.
const localPath = fc
  .tuple(fc.array(segment, { minLength: 1, maxLength: 4 }), fc.option(query, { nil: "" }))
  .map(([segments, search]) => `/${segments.join("/")}${search}`)
  .filter((next) => !/^\/w\/[a-z0-9-]+\/sessions(?:[/?#]|$)/.test(next));
const sessionsNext = fc
  .tuple(slug, fc.constantFrom("/sessions", "/sessions/7", "/sessions/42"), query)
  .map(([workspace, page, search]) => ({ page: `/w/${workspace}${page}`, search }));
const outside = fc
  .tuple(
    fc.domain(),
    fc.constantFrom("https://", "http://", "//", "/\\", "/.//", "javascript:"),
    segment,
  )
  .map(([host, prefix, rest]) => `${prefix}${host}/${rest}`);
const safeNext = fc.oneof(
  localPath,
  segment.map((token) => `/invite/${token}`),
  query.map((search) => `/oauth/authorize${search}`),
  fc
    .tuple(slug, fc.constantFrom("", "/settings", "/runs", "/wallie", "/sessions/7"))
    .map(([workspace, page]) => `/w/${workspace}${page}`),
  fc
    .tuple(slug, query, fc.constantFrom("", "#details"))
    .map(([workspace, search, hash]) => `/w/${workspace}/settings${search}${hash}`),
);

function post(body?: BodyInit, headers?: HeadersInit) {
  return new NextRequest(`${origin}/auth/signout`, { method: "POST", body, headers });
}

function form(next: string | undefined, switchAccount: boolean) {
  const body = new URLSearchParams();
  if (next !== undefined) body.set("next", next);
  if (switchAccount) body.set("switchAccount", "1");
  return post(body);
}

async function send(request: NextRequest) {
  const response = await POST(request).catch((error: unknown) => String(error));
  if (typeof response === "string") return { escaped: response };
  const location = new URL(response.headers.get("location")!);
  return {
    status: response.status,
    origin: location.origin,
    pathname: location.pathname,
    params: Object.fromEntries(location.searchParams),
  };
}

const decode = (html: string) =>
  html
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** The fields a browser would post from the page's sign-out form, or null when it has none. */
function signOutFields(html: string) {
  const markup = /<form action="\/auth\/signout" method="post">([\s\S]*?)<\/form>/.exec(html)?.[1];
  if (markup === undefined) return null;
  return Object.fromEntries(
    [...markup.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)"\/>/g)].map(
      ([, name, value]) => [name, decode(value)],
    ),
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  mocks.signOut.mockReset().mockResolvedValue({ error: null });
  mocks.client.mockReset().mockResolvedValue({ auth: { signOut: mocks.signOut } });
});

describe("POST /auth/signout", () => {
  // Fix: 292fcf7e (#165)
  it("carries every safe next path to the login page, a sessions link at least to its page, and never an outside address", async () => {
    await fc.assert(
      fc.asyncProperty(safeNext, fc.boolean(), async (next, switchAccount) => {
        expect(await send(form(next, switchAccount))).toEqual({
          status: 303,
          origin,
          pathname: "/login",
          params: { next },
        });
      }),
    );
    await fc.assert(
      fc.asyncProperty(sessionsNext, async ({ page, search }) => {
        const seen = await send(form(page + search, false));
        expect(seen).toMatchObject({ status: 303, origin, pathname: "/login" });
        expect(new URL(seen.params!.next, origin).pathname).toBe(page);
      }),
    );
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.constantFrom(undefined, "", "/"), outside), async (next) => {
        expect(await send(form(next, false))).toMatchObject({ origin, params: { next: "/" } });
      }),
    );
  });

  // Fix: 75b009e3 (#816)
  it("sends every returned or thrown sign-out error to recovery and only a success to login", async () => {
    const failure = fc.oneof(
      fc.string().map((message) => new Error(message)),
      fc.record({ message: fc.string(), status: fc.constantFrom(401, 403, 429, 500, 503) }),
    );
    for (const kind of ["success", "returned", "thrown", "no client"]) {
      await fc.assert(
        fc.asyncProperty(failure, safeNext, fc.boolean(), async (error, next, switchAccount) => {
          mocks.signOut.mockReset().mockResolvedValue({ error: null });
          mocks.client.mockReset().mockResolvedValue({ auth: { signOut: mocks.signOut } });
          if (kind === "returned") mocks.signOut.mockResolvedValue({ error });
          if (kind === "thrown") mocks.signOut.mockRejectedValue(error);
          if (kind === "no client") mocks.client.mockRejectedValue(error);

          const seen = await send(form(next, switchAccount));
          expect(seen, kind).toMatchObject({
            status: 303,
            origin,
            pathname: kind === "success" ? "/login" : "/recovery",
          });
          if (kind !== "success") expect(seen.params).toMatchObject({ signOut: "failed" });
        }),
        { numRuns: 25 },
      );
    }
  });

  // Fix: a38e7ac1 (#924)
  it("signs out everywhere only for a parsed form without switchAccount, locally only for a single 1, and nobody otherwise", async () => {
    const value = fc.oneof(
      { weight: 3, arbitrary: fc.constant("1") },
      { weight: 1, arbitrary: fc.constantFrom("", "0", "true", " 1", "01", "local") },
      { weight: 1, arbitrary: fc.string() },
    );
    const check = async (request: NextRequest, calls: unknown[][]) => {
      mocks.signOut.mockClear();
      const seen = await send(request);
      expect(mocks.signOut.mock.calls).toEqual(calls);
      expect(seen.pathname).toBe(calls.length ? "/login" : "/recovery");
    };
    await fc.assert(
      fc.asyncProperty(
        fc.array(value, { maxLength: 3 }),
        fc.option(safeNext, { nil: undefined }),
        fc.boolean(),
        async (values, next, multipart) => {
          const body = multipart ? new FormData() : new URLSearchParams();
          if (next !== undefined) body.append("next", next);
          for (const entry of values) body.append("switchAccount", entry);
          const local = values.length === 1 && values[0] === "1";
          await check(post(body), values.length === 0 ? [[]] : local ? [[{ scope: "local" }]] : []);
        },
      ),
      { numRuns: 200 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.string(),
        fc.constantFrom("application/json", "text/plain", "multipart/form-data", ""),
        async (body, type) => check(post(body, { "content-type": type }), []),
      ),
      { numRuns: 50 },
    );
    await check(post(), []);
  });

  // Fix: a38e7ac1 (#924)
  it("offers a retry after a failed account switch that posts the same next path and switchAccount=1", async () => {
    await fc.assert(
      fc.asyncProperty(safeNext, async (next) => {
        mocks.signOut.mockResolvedValue({ error: new Error("Auth unavailable") });
        const seen = await send(form(next, true));
        expect(seen.pathname).toBe("/recovery");
        const page = await RecoveryPage({ searchParams: Promise.resolve(seen.params ?? {}) });
        expect(signOutFields(renderToStaticMarkup(page))).toEqual({ next, switchAccount: "1" });
      }),
    );
  });
});

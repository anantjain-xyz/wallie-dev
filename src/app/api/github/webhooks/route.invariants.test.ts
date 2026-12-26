import { createHmac } from "node:crypto";

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ from: mocked.from, rpc: mocked.rpc }),
}));

import { POST } from "./route";

const SECRET = "webhook-secret";
const DELIVERY_ID = "50600000-0000-4000-8000-000000000001";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

/** A valid body per event, and the fields the event cannot be handled without. */
const EVENTS: Record<string, { body: JsonObject; required: string[] }> = {
  installation: {
    body: { action: "deleted", installation: { id: 123 } },
    required: ["action", "installation", "installation.id"],
  },
  installation_repositories: {
    body: { action: "added", installation: { id: 123 } },
    required: ["action", "installation", "installation.id"],
  },
  pull_request: {
    body: {
      action: "synchronize",
      installation: { id: 123 },
      pull_request: {
        draft: false,
        head: { ref: "wallie/build-1", repo: { id: 456 } },
        html_url: "https://github.com/acme/app/pull/42",
        merged: false,
        number: 42,
        state: "open",
        updated_at: "2026-10-11T00:00:00Z",
      },
      repository: { id: 456 },
    },
    required: [
      "action",
      "pull_request",
      "pull_request.draft",
      "pull_request.head",
      "pull_request.head.ref",
      "pull_request.html_url",
      "pull_request.merged",
      "pull_request.number",
      "pull_request.state",
      "pull_request.updated_at",
      "repository",
      "repository.id",
    ],
  },
};
const EVENT_NAMES = Object.keys(EVENTS);

/** The body with one field removed, or replaced by a value of a type no field accepts. */
function damage(body: JsonObject, path: string, replacement: Json | undefined) {
  const damaged = structuredClone(body);
  const keys = path.split(".");
  const last = keys.pop() as string;
  const parent = keys.reduce((node, key) => node[key] as JsonObject, damaged);
  if (replacement === undefined) delete parent[last];
  else parent[last] = replacement;
  return damaged;
}

const damagedArbitrary = fc.constantFrom(...EVENT_NAMES).chain((event) =>
  fc
    .tuple(
      fc.constantFrom(...EVENTS[event].required),
      fc.constantFrom<Json | undefined>(undefined, undefined, null, {}, [], [1], -1.5),
    )
    .map(([path, replacement]) => ({
      event,
      rawBody: JSON.stringify(damage(EVENTS[event].body, path, replacement)),
    })),
);
const unrelatedArbitrary = fc.record({
  event: fc.constantFrom(...EVENT_NAMES),
  rawBody: fc.jsonValue().map((value) => JSON.stringify(value)),
});
const unparsableArbitrary = fc.record({
  // An unreadable body is refused before the event name matters.
  event: fc.constantFrom(...EVENT_NAMES, "issues", "issue_comment", "push", "ping"),
  rawBody: fc.oneof(
    fc.constantFrom("", " ", "{", "undefined", '{"action":"deleted"', "payload=%7B%7D"),
    fc.string().map((text) => `{${text}`),
  ),
});

function isJson(text: string) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The status GitHub sees; an exception becomes Next.js's 500. */
function deliver(event: string, rawBody: string) {
  const signature = `sha256=${createHmac("sha256", SECRET).update(rawBody).digest("hex")}`;
  return POST(
    new Request("https://wallie.test/api/github/webhooks", {
      body: rawBody,
      headers: {
        "x-github-delivery": DELIVERY_ID,
        "x-github-event": event,
        "x-hub-signature-256": signature,
      },
      method: "POST",
    }),
  ).then(
    (response) => response.status,
    (error: unknown) => `500 (${error instanceof Error ? error.message : "unknown"})`,
  );
}

function databaseCalls() {
  return [...mocked.from.mock.calls, ...mocked.rpc.mock.calls];
}

beforeEach(() => {
  for (const [name, value] of Object.entries({
    GITHUB_APP_ID: "12345",
    GITHUB_APP_PRIVATE_KEY: "private-key",
    GITHUB_WEBHOOK_SECRET: SECRET,
    NEXT_PUBLIC_APP_URL: "https://wallie.test",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "secret-key",
    WALLIE_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  })) {
    vi.stubEnv(name, value);
  }
  const result = { data: [], error: null };
  const query = {
    abortSignal: () => query,
    delete: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: null, error: null }),
    order: () => query,
    select: () => query,
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
    update: () => query,
  };
  mocked.from.mockReset().mockReturnValue(query);
  mocked.rpc.mockReset().mockReturnValue(query);
});

afterEach(() => vi.unstubAllEnvs());

describe("POST /api/github/webhooks", () => {
  it.each(EVENT_NAMES)("handles a complete signed %s event", async (event) => {
    expect(await deliver(event, JSON.stringify(EVENTS[event].body))).toBe(200);
    expect(databaseCalls()).not.toEqual([]);
  });

  // Fix: 6ad52846 (#561)
  it("answers 400 without touching the database for a signed installation or pull_request event with a required field missing or of the wrong type", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          { arbitrary: damagedArbitrary, weight: 3 },
          { arbitrary: unrelatedArbitrary, weight: 1 },
        ),
        async ({ event, rawBody }) => {
          mocked.from.mockClear();
          mocked.rpc.mockClear();
          expect(await deliver(event, rawBody)).toBe(400);
          expect(databaseCalls()).toEqual([]);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: 6ad52846 (#561)
  it("answers 400 without touching the database for every signed body that is not JSON, empty included", async () => {
    await fc.assert(
      fc.asyncProperty(
        unparsableArbitrary.filter(({ rawBody }) => !isJson(rawBody)),
        async ({ event, rawBody }) => {
          mocked.from.mockClear();
          mocked.rpc.mockClear();
          expect(await deliver(event, rawBody)).toBe(400);
          expect(databaseCalls()).toEqual([]);
        },
      ),
      { examples: EVENT_NAMES.map((event) => [{ event, rawBody: "" }]) },
    );
  });

  it("answers 400 for a signed pull_request event whose URL is any text that is not an https URL", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .oneof(fc.string(), fc.webUrl({ validSchemes: ["http", "ftp"] }))
          .filter((url) => URL.parse(url)?.protocol !== "https:"),
        async (url) => {
          const rawBody = JSON.stringify(
            damage(EVENTS.pull_request.body, "pull_request.html_url", url),
          );
          expect(await deliver("pull_request", rawBody)).toBe(400);
          expect(databaseCalls()).toEqual([]);
        },
      ),
      { examples: [["not a url"]] },
    );
  });
});

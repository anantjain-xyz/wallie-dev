import { generateKeyPairSync } from "node:crypto";

import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { mintSandboxRepositoryToken } from "@/features/github/sandbox-token";

beforeEach(() => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  for (const [key, value] of Object.entries({
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    NEXT_PUBLIC_APP_URL: "https://example.test",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    SUPABASE_SECRET_KEY: "synthetic-service-key",
    WALLIE_ENCRYPTION_KEY: "a".repeat(64),
    WALLIE_DEPLOY_ENV: "development",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Every final status that can carry a body. */
const status = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.integer({ min: 200, max: 299 }).filter((code) => ![204, 205].includes(code)),
  },
  { weight: 2, arbitrary: fc.integer({ min: 300, max: 399 }).filter((code) => code !== 304) },
  { weight: 2, arbitrary: fc.integer({ min: 400, max: 599 }) },
);
const token = fc.oneof(
  { weight: 3, arbitrary: fc.stringMatching(/^[A-Za-z0-9_]{1,60}$/) },
  { weight: 2, arbitrary: fc.constantFrom("", null, undefined, 42) },
);

// Fix: 2d983439 (#1035)
it("sends every token request on workerd and returns a token only for a success response that has one", async () => {
  await fc.assert(
    fc.asyncProperty(
      status,
      token,
      fc.boolean(),
      fc.constantFrom<Parameters<typeof mintSandboxRepositoryToken>[0]["purpose"]>(
        "checkout",
        "execution",
        "capability-check",
        "read-context",
        "benchmark-checkout",
        "pull-request-read",
      ),
      async (code, issued, signalled, purpose) => {
        const sent: Request[] = [];
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          // workerd validates the options here, as its own fetch does.
          const request = new Request(input, init);
          sent.push(request);
          return Response.json(
            { token: issued },
            {
              status: code,
              headers: code < 400 && code >= 300 ? { Location: "https://example.test/" } : {},
            },
          );
        });

        const outcome = await mintSandboxRepositoryToken({
          installationId: 456,
          repositoryId: 789,
          repositoryFullName: "example/repo",
          purpose,
          ...(signalled ? { signal: new AbortController().signal } : {}),
        }).then(
          (value) => ({ value }),
          (error: Error) => ({ refused: error.message }),
        );

        expect(sent.length, JSON.stringify(outcome)).toBe(1);
        // Following a redirect would send the App's credential to another URL.
        if (signalled) expect(sent[0]?.redirect).toBe("manual");
        if (code < 300 && typeof issued === "string" && issued)
          expect(outcome).toEqual({ value: issued });
        else expect(outcome).toHaveProperty("refused");
      },
    ),
    { numRuns: 60 },
  );
});

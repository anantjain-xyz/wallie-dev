import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeNextPath } from "@/lib/auth";

const host = fc.stringMatching(/^[a-z][a-z0-9]{0,6}(-[a-z0-9]{1,3})?\.(example|test)$/);
const origin = fc
  .tuple(fc.constantFrom("https", "http"), host, fc.constantFrom("", ":3000", ":8443"))
  .map(([scheme, name, port]) => `${scheme}://${name}${port}`);
const plainPath = fc
  .tuple(
    fc.array(fc.stringMatching(/^[a-z0-9-]{1,6}$/), { maxLength: 4 }),
    fc.constantFrom("", "?a=1&b=%2F", "#part", "?next=https://evil.test/#x"),
  )
  .map(([segments, suffix]) => `/${segments.join("/")}${suffix}`);
/** Paths that URL parsing rewrites: dot segments, empty segments, backslashes and tabs. */
const trickyPath = fc
  .array(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom(".", "..", "", "%2e", "%2E.") },
      { weight: 2, arbitrary: fc.constantFrom("evil.test", "w", "@evil.test", "evil.test:80") },
      { weight: 1, arbitrary: fc.constantFrom("\\", "\\evil.test", "\t", "a b") },
    ),
    { minLength: 1, maxLength: 6 },
  )
  .chain((segments) =>
    fc.constantFrom("/", "", "//", "\\").map((start) => start + segments.join("/")),
  );

afterEach(() => vi.unstubAllEnvs());

describe("normalizeNextPath", () => {
  // Fix: 75b009e3 (#816)
  it("returns a path that stays on the app origin for every input", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
    fc.assert(
      fc.property(
        fc.oneof(
          { weight: 6, arbitrary: trickyPath },
          { weight: 1, arbitrary: fc.tuple(origin, trickyPath).map((parts) => parts.join("")) },
          { weight: 1, arbitrary: plainPath },
          { weight: 1, arbitrary: fc.string() },
          { weight: 1, arbitrary: fc.constantFrom("javascript:alert(1)", "data:,x", "blob:x") },
        ),
        (input) => {
          const next = normalizeNextPath(input);
          expect(new URL(next, "https://app.example.test").origin, next).toBe(
            "https://app.example.test",
          );
          expect(next).toMatch(/^\/(?![/\\])/);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  // Fix: 3e2dc560 (#181)
  it("keeps an absolute URL's path exactly when its origin is the configured app origin", () => {
    fc.assert(
      fc.property(origin, origin, plainPath, (appOrigin, otherOrigin, path) => {
        fc.pre(appOrigin !== otherOrigin);
        vi.stubEnv("NEXT_PUBLIC_APP_URL", appOrigin);
        expect(normalizeNextPath(`${appOrigin}${path}`, "/fallback")).toBe(path);
        expect(normalizeNextPath(path, "/fallback")).toBe(path);
        expect(normalizeNextPath(`${otherOrigin}${path}`, "/fallback")).toBe("/fallback");
      }),
      { numRuns: 200 },
    );
  });
});

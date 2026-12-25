import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateSessionTitle } from "./generate-title";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENROUTER_API_KEY", "synthetic-key");
  vi.stubEnv("WALLIE_TITLE_MODEL", "provider/model");
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Fake timers run a 0ms timer set during a tick 1ms later, so no delay has to mean no timer.
const after = async <T>(ms: number, value: T) => {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  return value;
};
const words = fc
  .array(fc.stringMatching(/^[a-zé]{1,8}$/), { maxLength: 6, minLength: 1 })
  .map((parts) => parts.join(" "));
const completion = (content: unknown, finishReason = "stop") => ({
  choices: [{ finish_reason: finishReason, message: { content } }],
});

describe("generateSessionTitle", () => {
  // Fix: 170bcff5 (#1116)
  it("uses a valid title whenever the provider finishes its answer in under 5 seconds, and gives up after that", async () => {
    await fc.assert(
      fc.asyncProperty(
        words,
        fc.oneof(
          { weight: 2, arbitrary: fc.integer({ max: 4_999, min: 2_001 }) },
          { weight: 1, arbitrary: fc.integer({ max: 2_000, min: 0 }) },
          { weight: 1, arbitrary: fc.integer({ max: 60_000, min: 5_001 }) },
        ),
        fc.double({ max: 1, min: 0, noNaN: true }),
        async (title, duration, headersShare) => {
          const headersAt = Math.floor(duration * headersShare);
          fetchMock.mockImplementation(async () => {
            await after(headersAt, null);
            const response = Response.json(null);
            response.json = () => after(duration - headersAt, completion(title));
            return response;
          });
          const generated = generateSessionTitle("Build it");
          await vi.advanceTimersByTimeAsync(duration + 5_001);
          expect(await generated).toBe(duration < 5_000 ? title : null);
        },
      ),
      { numRuns: 60 },
    );
  });

  const reasons = {
    finish_reason: fc
      .tuple(words, fc.constantFrom("length", "content_filter", "tool_calls", "error"))
      .map(([title, reason]) => completion(title, reason)),
    format: fc
      .tuple(words, words, fc.constantFrom("# ", "- ", "1. ", "`", "\n", "\u2028", "\x07"))
      .map(([first, second, mark]) =>
        completion(
          /^\S+ $/.test(mark) ? mark + first : first.slice(0, 20) + mark + second.slice(0, 20),
        ),
      ),
    length: fc
      .oneof(
        fc.constantFrom("", "  ", '""'),
        fc.integer({ max: 90, min: 61 }).map((length) => "é".repeat(length)),
      )
      .map((title) => completion(title)),
    schema: fc.oneof(
      fc.constantFrom<unknown>(null, {}, [], "text", { choices: [] }),
      fc.constantFrom<unknown>(null, 5, ["title"]).map((content) => completion(content)),
      words.map((title) => ({
        choices: [{ finish_reason: "stop", message: { content: title, refusal: "No." } }],
      })),
    ),
  };
  type Failure = { answer: () => Response; logged: Record<string, unknown> };
  const failure: fc.Arbitrary<Failure> = fc.oneof(
    fc.oneof(fc.integer({ max: 599, min: 400 }), fc.constantFrom(301, 304)).map((status) => ({
      answer: () => new Response(null, { status }),
      logged: { failureCategory: "http", httpStatus: status },
    })),
    fc.constantFrom("", "<html>", '{"choices":').map((text) => ({
      answer: () => new Response(text),
      logged: { failureCategory: "response", responseReason: "json" },
    })),
    ...Object.entries(reasons).map(([responseReason, body]) =>
      (body as fc.Arbitrary<unknown>).map((value) => ({
        answer: () => Response.json(value),
        logged: { failureCategory: "response", responseReason },
      })),
    ),
  );

  // Fix: 170bcff5 (#1116)
  it("logs the HTTP status or the exact reason the answer was unusable for every refused or invalid answer", async () => {
    await fc.assert(
      fc.asyncProperty(failure, async ({ answer, logged }) => {
        fetchMock.mockImplementation(async () => answer());
        vi.mocked(console.info).mockClear();
        expect(await generateSessionTitle("Build it")).toBeNull();
        expect(vi.mocked(console.info).mock.calls).toEqual([
          ["[session-title]", { durationMs: expect.any(Number), outcome: "fallback", ...logged }],
        ]);
      }),
    );
  });
});

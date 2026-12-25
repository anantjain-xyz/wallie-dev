import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { withServerTiming } from "./server-timing";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("logs the message of a thrown database error for the segment and the operation", async () => {
  vi.stubEnv("WALLIE_TIMING_LOGS", "1");
  vi.stubEnv("WALLIE_TIMING_LOG_PATH", "");
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  // supabase-js returns plain objects, which callers throw as they are.
  const error = { code: "57014", details: null, hint: null, message: "statement timeout" };
  const failed = withServerTiming("load sessions", {}, (timing) =>
    timing.segment("read", async () => {
      throw error;
    }),
  );
  await expect(failed).rejects.toBe(error);
  expect(log).toHaveBeenCalledExactlyOnceWith(
    "[server-timing]",
    expect.objectContaining({
      error: "statement timeout",
      segments: [expect.objectContaining({ metadata: { error: "statement timeout" } })],
    }),
  );
});

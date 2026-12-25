import { afterEach, beforeEach, describe, vi } from "vitest";

// Fix: b86893ed (#1221)
// The whole receiver suite, run in a process whose clock disagrees with the receiver's.
describe.each([-200, -1, 1, 200])(
  "event receiver suite with its own clock %i seconds off",
  async (seconds) => {
    beforeEach(() => {
      const now = Date.now.bind(Date);
      vi.spyOn(Date, "now").mockImplementation(() => now() + seconds * 1_000);
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    // The query makes each import a fresh module, which registers its tests here.
    const suite = `./event-receiver.test.ts?seconds=${String(seconds)}`;
    await import(suite);
  },
);

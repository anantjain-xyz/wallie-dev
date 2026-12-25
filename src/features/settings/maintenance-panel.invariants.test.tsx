// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MaintenancePanel } from "@/features/settings/maintenance-panel";
import type { MaintenanceTickResponse } from "@/lib/maintenance/contracts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const failures = {
  "server error": () => Response.json({ error: "Failed." }, { status: 500 }),
  "rate limit": () =>
    Response.json({ error: "Slow down." }, { headers: { "Retry-After": "30" }, status: 429 }),
  refused: () => Response.json({ error: "Not allowed." }, { status: 403 }),
  "unknown receipt": () => Response.json({ cleanup: "done" }),
  "empty receipt": () => new Response(null, { status: 200 }),
  "lost connection": () => Promise.reject(new TypeError("Failed to fetch")),
};

const count = fc.nat({ max: 5 });
const run = fc.oneof(
  { weight: 2, arbitrary: fc.array(count, { minLength: 9, maxLength: 9 }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom(...(Object.keys(failures) as (keyof typeof failures)[])),
  },
);
const ids = (length: number) => Array.from({ length }, (_, index) => `id-${index}`);
const receipt = (counts: number[]): MaintenanceTickResponse => ({
  cleanup: {
    stalledRunIds: ids(counts[0]!),
    retriedJobIds: ids(counts[1]!),
    terminalErroredJobIds: ids(counts[2]!),
    stoppedSandboxIds: ids(counts[3]!),
  },
  reconciliation: { checked: counts[4]!, canceled: counts[5]!, rateLimited: false },
  githubVerification: { checked: counts[6]!, refreshed: counts[7]!, failed: counts[8]! },
});

describe("maintenance panel", () => {
  // Fix: 68c67523 (#814)
  it("shows only the latest run's counts, and none while it is running or after it failed", async () => {
    const zeros = Array<number>(9).fill(0);
    await fc.assert(
      fc.asyncProperty(fc.array(run, { minLength: 2, maxLength: 5 }), async (runs) => {
        cleanup();
        let answer: (response: Response | Promise<Response>) => void = () => undefined;
        vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
        const { container } = render(
          <MaintenancePanel workspaceId="w" workspaceName="Northwind" />,
        );
        const shown = () =>
          [...container.querySelectorAll("dd")].map((cell) => Number(cell.textContent));
        for (const outcome of runs) {
          fireEvent.click(screen.getByRole("button", { name: "Run maintenance" }));
          expect(screen.getByRole("button", { name: "Running…" })).toBeDisabled();
          expect(shown()).toEqual([]);
          await act(async () => {
            answer(
              typeof outcome === "string" ? failures[outcome]() : Response.json(receipt(outcome)),
            );
            await new Promise((resolve) => setImmediate(resolve));
          });
          expect(shown()).toEqual(typeof outcome === "string" ? [] : outcome);
        }
        cleanup();
      }),
      { examples: [[[zeros, "server error"]]], numRuns: 25 },
    );
  });
});

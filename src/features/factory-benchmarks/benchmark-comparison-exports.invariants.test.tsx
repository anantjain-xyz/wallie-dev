// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fixtureId } from "./benchmark-comparison.fixtures";
import { BenchmarkComparisonExports } from "./benchmark-comparison-exports";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const serverNow = Date.parse("2026-11-28T13:00:00Z");
const hour = 3_600_000;
const receipt = (lifetime: number) => ({
  exportId: fixtureId(1),
  capturedAt: new Date(serverNow - hour).toISOString(),
  expiresAt: new Date(serverNow + lifetime).toISOString(),
  trialCount: 2,
  pageCount: 1,
  candidateCount: 2,
  candidatePageCount: 1,
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("benchmark snapshot downloads", () => {
  // Time spent asleep moves the clock without running timers.
  const visit = fc
    .oneof(
      { weight: 5, arbitrary: fc.integer({ min: 1, max: 24 * hour }) },
      { weight: 1, arbitrary: fc.integer({ min: -hour, max: 0 }) },
    )
    .chain((lifetime) => {
      const left = Math.max(lifetime, 0);
      const span = fc.oneof(
        fc.constantFrom(0, Math.max(left - 1, 0), left, left + 1),
        fc.nat({ max: 2 * left }),
      );
      return fc.record({
        lifetime: fc.constant(lifetime),
        asleep: fc.oneof(fc.constant(0), span),
        awake: span,
        clientSkew: fc.integer({ min: -48 * hour, max: 48 * hour }),
        link: fc.nat({ max: 2 }),
      });
    });

  // Fix: 1c52a740 (#928)
  it("are offered only until the server's expiry by elapsed time, whatever the client clock says, and refused on click after a sleep", () => {
    fc.assert(
      fc.property(visit, ({ lifetime, asleep, awake, clientSkew, link }) => {
        vi.useFakeTimers();
        vi.setSystemTime(serverNow + clientSkew);
        let clock = 5_000;
        const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
        let allowed: boolean | null = null;
        const onClick = (event: MouseEvent) => {
          allowed = !event.defaultPrevented;
          event.preventDefault();
        };
        document.addEventListener("click", onClick);
        try {
          render(
            <BenchmarkComparisonExports
              endpoint="/exports"
              initialNow={new Date(serverNow).toISOString()}
              initialReceipts={[receipt(lifetime)]}
            />,
          );
          for (const details of document.querySelectorAll("details")) {
            details.open = true;
            fireEvent(details, new Event("toggle"));
          }
          clock += asleep + awake;
          act(() => void vi.advanceTimersByTime(awake));

          const links = screen.queryAllByRole("link", { name: /^Download/ });
          expect(links).toHaveLength(awake < lifetime ? 3 : 0);
          if (links.length) {
            fireEvent.click(links[link]);
            const inTime = asleep + awake < lifetime;
            expect(allowed).toBe(inTime);
            expect(screen.queryAllByRole("link", { name: /^Download/ })).toHaveLength(
              inTime ? 3 : 0,
            );
          }
        } finally {
          document.removeEventListener("click", onClick);
          cleanup();
          now.mockRestore();
          vi.useRealTimers();
        }
      }),
      {
        endOnFailure: true,
        // Asleep exactly until the deadline: its timer has not run yet.
        examples: [[{ lifetime: hour, asleep: hour, awake: 0, clientSkew: 0, link: 0 }]],
        numRuns: 60,
      },
    );
  });

  it("of a snapshot created on an open page end with that snapshot, however long the page had been open", async () => {
    const creation = fc.record({
      open: fc.oneof(
        { weight: 4, arbitrary: fc.integer({ min: 1, max: 48 * hour }) },
        fc.constant(0),
      ),
      lifetime: fc.integer({ min: 1, max: 24 * hour }),
      refreshed: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(creation, async ({ open, lifetime, refreshed }) => {
        vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
        vi.stubGlobal("fetch", async () =>
          Response.json(receipt(open + lifetime), { status: 201 }),
        );
        const page = (now: number) => (
          <BenchmarkComparisonExports
            endpoint="/exports"
            initialNow={new Date(now).toISOString()}
            initialReceipts={now === serverNow ? [] : [receipt(open + lifetime)]}
          />
        );
        const downloads = () => screen.queryAllByRole("link", { name: /^Download manifest/ });
        try {
          const { rerender } = render(page(serverNow));
          act(() => void vi.advanceTimersByTime(open));
          fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
          await act(async () => {});
          // The refresh after creating it may not land.
          if (refreshed) rerender(page(serverNow + open));
          act(() => void vi.advanceTimersByTime(lifetime - 1));
          expect(downloads()).toHaveLength(1);
          act(() => void vi.advanceTimersByTime(1));
          expect(downloads()).toHaveLength(0);
        } finally {
          cleanup();
          vi.useRealTimers();
        }
      }),
      { numRuns: 40 },
    );
  });
});

describe("benchmark snapshot requests", () => {
  const json = (body: unknown, status: number) => () => Response.json(body, { status });
  const lost = [
    (): Response => {
      throw new TypeError("Failed to fetch");
    },
    ...[500, 502, 503, 504].map((status) => json({ error: "Raw diagnostic" }, status)),
    () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
    json({ exportId: "unreadable" }, 201),
    json({ ...receipt(hour), pageCount: 7 }, 201),
  ];
  const unanswered = fc.constantFrom(...lost).map((reply) => ({ kind: "unconfirmed", reply }));
  const refused = fc
    .constantFrom(403, 409, 429)
    .map((status) => ({ kind: "refused", reply: json({ error: "Refused." }, status) }));
  const expired = fc.constant({ kind: "expired", reply: json({ error: "Expired." }, 410) });
  const replies = fc.array(
    fc.oneof(
      { weight: 5, arbitrary: unanswered },
      { weight: 1, arbitrary: refused },
      { weight: 1, arbitrary: expired },
    ),
    { minLength: 1, maxLength: 4 },
  );

  // Fix: 1c52a740 (#928)
  it("say they are unconfirmed after a lost or unreadable answer, and offer to retry under the same id until a receipt or an expiry settles it", async () => {
    await fc.assert(
      fc.asyncProperty(replies, async (sequence) => {
        const ids: string[] = [];
        let reply = json({}, 500);
        vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
          ids.push(JSON.parse(String(init.body)).requestId);
          return reply();
        });
        render(
          <BenchmarkComparisonExports
            endpoint="/exports"
            initialNow={new Date(serverNow).toISOString()}
            initialReceipts={[]}
          />,
        );
        const request = async (label: string, next: () => Response) => {
          reply = next;
          const sent = ids.length;
          fireEvent.click(screen.getByRole("button", { name: label }));
          await waitFor(() => {
            expect(ids).toHaveLength(sent + 1);
            expect(screen.getByRole("button")).toHaveProperty("disabled", false);
          });
        };
        try {
          let pending: string | null = null;
          const settled = new Set<string>();
          for (const { kind, reply: next } of [
            ...sequence,
            { kind: "receipt", reply: json(receipt(hour), 201) },
          ]) {
            await request(pending ? "Retry snapshot request" : "Create snapshot", next);
            const id = ids.at(-1)!;
            if (pending) expect(id).toBe(pending);
            else expect(settled.has(id)).toBe(false);
            pending = kind === "expired" || kind === "receipt" ? null : id;
            if (!pending) settled.add(id);
            if (kind === "unconfirmed") {
              expect(screen.getByRole("alert").textContent).toBe(
                "Couldn’t confirm the snapshot was saved. Retry the same request.",
              );
            }
            screen.getByRole("button", {
              name: pending ? "Retry snapshot request" : "Create snapshot",
            });
          }
          expect(screen.getByText("Snapshot saved.")).toBeTruthy();
        } finally {
          cleanup();
        }
      }),
      { endOnFailure: true, numRuns: 25 },
    );
  });
});

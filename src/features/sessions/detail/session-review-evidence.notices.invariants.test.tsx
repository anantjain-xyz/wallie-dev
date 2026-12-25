// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";

import { reviewDelivery } from "./review-delivery.fixtures";
import { SessionReviewEvidenceView } from "./session-review-evidence";

vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

type Delivery = ReturnType<typeof reviewDelivery>;
type Evidence = Parameters<typeof SessionReviewEvidenceView>[0]["evidence"];

const panel = (evidence: Partial<Evidence>, historical = false) => (
  <SessionReviewEvidenceView
    evidence={{ error: null, loading: false, refresh: async () => null, value: null, ...evidence }}
    historical={historical}
    initialNow="2026-12-10T10:00:00Z"
    sessionId="11111111-1111-4111-8111-111111111111"
  />
);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("delivery readiness notices", () => {
  const observation = (index: number) => `4000000${index}-0000-4000-8000-000000000000`;

  // Fix: 602aa53a (#925)
  it("keeps polling after Refresh verification exactly when a receipt or the reloaded evidence says it is queued, and reports only what is known", async () => {
    const receipt = fc.oneof(
      { arbitrary: fc.constant({ body: '{"queued":true}', status: 200 }), weight: 2 },
      {
        // Accepted, but no receipt: the write may or may not have been queued.
        arbitrary: fc.record({
          body: fc.constantFrom('{"queued":false}', '{"queued":"yes"}', "{}", "null", "not json"),
          status: fc.constantFrom(200, 202),
        }),
        weight: 3,
      },
      {
        arbitrary: fc.record({
          body: fc.constant("{}"),
          status: fc.constantFrom(500, 502, 504, 408),
        }),
        weight: 2,
      },
      {
        arbitrary: fc.record({
          body: fc.constant("{}"),
          status: fc.constantFrom(400, 403, 409, 429),
        }),
        weight: 1,
      },
      { arbitrary: fc.constant("lost" as const), weight: 3 },
    );
    await fc.assert(
      fc.asyncProperty(
        receipt,
        fc.constantFrom("pending", "claimed", "current", "error"),
        fc.boolean(),
        async (response, status, observed) => {
          cleanup();
          vi.stubGlobal("fetch", async () => {
            if (response === "lost") throw new TypeError("Failed to fetch");
            return new Response(response.body, { status: response.status });
          });
          let reloads = 0;
          const latest = reviewDelivery({
            refresh: { canRefresh: true, lastErrorCode: null, status, updatedAt: null },
            sourceObservationId: observation(observed ? 2 : 1),
          });
          function Harness() {
            const [value, setValue] = useState<Delivery>(() =>
              reviewDelivery({ sourceObservationId: observation(1) }),
            );
            const refresh = useCallback(async () => {
              reloads += 1;
              setValue(latest);
              return latest;
            }, []);
            return panel({ refresh, value });
          }
          render(<Harness />);
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Refresh verification" }));
            await vi.advanceTimersByTimeAsync(0);
          });
          const confirmed =
            response !== "lost" && response.status === 200 && response.body === '{"queued":true}';
          const rejected =
            response !== "lost" &&
            response.status >= 400 &&
            response.status < 500 &&
            response.status !== 408;
          const queued = confirmed || (!rejected && ["pending", "claimed"].includes(status));
          const alert = screen.queryByRole("alert")?.textContent ?? null;
          if (queued) expect(alert).toBeNull();
          else if (rejected) expect(alert).not.toBeNull();
          else if (observed) expect(alert).toBeNull();
          else expect(alert).toMatch(/not confirmed/);

          const settledReloads = reloads;
          await act(async () => void (await vi.advanceTimersByTimeAsync(1_500)));
          expect(reloads > settledReloads).toBe(queued);
        },
      ),
      { numRuns: 120 },
    );
  });

  // Fix: f25a4fd9 (#1120)
  it("drops the early-review note once every recorded item has cleared, unless a repair was started", () => {
    const outcomes = [
      "not_waiting",
      "timed_out",
      "fail_open",
      "repair_skipped",
      "released_by_member",
      "repair_started",
    ] as const;
    // All cleared, all open and mixed lists are equally likely.
    const blockers = fc.nat({ max: 4 }).chain((length) =>
      fc
        .oneof(
          fc.constant(Array<boolean>(length).fill(true)),
          fc.array(fc.boolean(), { maxLength: length, minLength: length }),
        )
        .map((flags) =>
          flags.map((resolved, index) => ({
            class: "repairable",
            code: "github_required_check_failed",
            requirement: `check-${index}`,
            resolved,
          })),
        ),
    );
    fc.assert(
      fc.property(blockers, fc.constantFrom(...outcomes), (recorded, outcome) => {
        cleanup();
        const time = "2026-12-10T09:30:00Z";
        render(
          panel({
            value: reviewDelivery({
              reviewHold: {
                blockers: recorded,
                deadlineAt: time,
                observedAt: time,
                outcome,
                releasedAt: time,
                startedAt: time,
                status: "released",
              },
            }),
          }),
        );
        const cleared = recorded.length > 0 && recorded.every(({ resolved }) => resolved);
        expect(screen.queryAllByRole("note")).toHaveLength(
          cleared && outcome !== "repair_started" ? 0 : 1,
        );
      }),
      { numRuns: 100 },
    );
  });

  // Fix: 7580ee7b (#1099)
  it("takes no space until delivery evidence is known, so a stage without any looks the same loading and loaded", () => {
    const html = (evidence: Partial<Evidence>, historical: boolean) => {
      const { container, unmount } = render(panel(evidence, historical));
      const markup = container.innerHTML;
      unmount();
      return markup;
    };
    const analysis = reviewDelivery();
    const absent = [
      null,
      {
        ...analysis,
        requirements: { ...analysis.requirements, deliveryMode: "analysis" as const },
      },
    ];
    for (const historical of [false, true])
      for (const value of absent)
        for (const error of [null, "Couldn’t load."])
          expect(html({ error, loading: true }, historical)).toBe(html({ value }, historical));
  });

  // Fix: e369454f (#1123)
  it("lays out its columns by its own width, never by the viewport's", async () => {
    const styleOf = await createClassStyler();
    const { container } = render(panel({ value: reviewDelivery() }));
    const elements = [...container.querySelectorAll("[class]")];
    const columns = (widthRem: number) =>
      elements.map((element) => {
        const screenSize = { coarsePointer: false, widthRem };
        const style = styleOf(element.getAttribute("class")!, screenSize);
        return style.display === "grid" ? style["grid-template-columns"] : null;
      });
    const phone = columns(20);
    for (const widthRem of [40, 48, 64, 80, 96]) expect(columns(widthRem)).toEqual(phone);
    expect(container.querySelector("#review-evidence")!.classList).toContain("@container");
  });
});

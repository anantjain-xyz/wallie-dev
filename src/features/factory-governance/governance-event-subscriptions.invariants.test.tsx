// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { loadFactoryEventDeliveries } from "@/lib/factory-event-subscriptions/management";

import { GovernanceEventSubscriptions } from "./governance-event-subscriptions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

type Page = Awaited<ReturnType<typeof loadFactoryEventDeliveries>>;
type Delivery = Page["deliveries"][number];

const statuses: Record<Delivery["status"], true> = {
  claimed: true,
  delivered: true,
  failed: true,
  queued: true,
  revoked: true,
  sending: true,
  unknown: true,
};
const delivery = (status: Delivery["status"], has_unknown_outcome: boolean): Delivery => ({
  attempt_count: 2,
  created_at: "2026-05-16T18:00:00.000Z",
  delivered_at: "2026-05-16T18:05:00.000Z",
  event_id: "event-1",
  event_type: "session.created",
  has_unknown_outcome,
  id: "delivery-1",
  last_attempt_at: "2026-05-16T18:05:00.000Z",
  last_http_status: 503,
  last_outcome: "retryable_failure",
  next_attempt_at: "2026-05-16T19:00:00.000Z",
  retryable: true,
  status,
});

const click = (name: string | RegExp, scope = within(document.body)) =>
  act(async () => void fireEvent.click(scope.getByRole("button", { name })));

/** Opens the delivery history of the only subscription. */
async function openHistory() {
  render(
    <OverlayProvider>
      <GovernanceEventSubscriptions
        data={{
          authorizations: [],
          subscriptions: [
            {
              authorized: true,
              credentialLabel: "Release job",
              credential_id: "credential-1",
              credential_kind: "machine_token",
              endpoint_url: "https://receiver.example.test/events",
              event_types: ["session.created"],
              id: "subscription-1",
              name: "Receiver",
              status: "active",
            },
          ],
        }}
        endpoint="/subscriptions"
      />
    </OverlayProvider>,
  );
  await click(/^View deliveries/);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("GovernanceEventSubscriptions", () => {
  const outcomes = (Object.keys(statuses) as Delivery["status"][]).flatMap((status) =>
    [false, true].map((earlier) => ({ earlier, status })),
  );

  // Fix: 96a1e40e (#830)
  it.each([
    [
      "with only its own status unknown",
      (status: string, earlier: boolean) => !earlier && status === "unknown",
    ],
    ["with an earlier unknown attempt", (_status: string, earlier: boolean) => earlier],
    [
      "with no unknown outcome",
      (status: string, earlier: boolean) => !earlier && status !== "unknown",
    ],
  ])(
    "asks before replaying a delivery exactly when an outcome is unknown: %s",
    async (_group, belongs) => {
      const cases = outcomes.filter(({ earlier, status }) => belongs(status, earlier));
      expect(cases.length).toBeGreaterThan(0);
      for (const { earlier, status } of cases) {
        const sent: unknown[] = [];
        vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
          if (init?.method !== "POST")
            return Response.json({ deliveries: [delivery(status, earlier)], nextCursor: null });
          sent.push(JSON.parse(String(init.body)));
          return Response.json({ queued: true });
        });
        await openHistory();
        const mustAsk = earlier || status === "unknown";
        await click(/for event-1$/);
        expect({ status, earlier, sent: sent.length }).toEqual({
          status,
          earlier,
          sent: mustAsk ? 0 : 1,
        });
        if (mustAsk) await click("Queue replay", within(screen.getByRole("alertdialog")));
        expect(sent).toEqual([{ action: "retry", deliveryId: "delivery-1" }]);
        cleanup();
      }
    },
  );

  // Fix: 1dc0e119 (#931)
  it("reloads the delivery page last asked for, whether that request failed or succeeded", async () => {
    const step = fc.record({
      go: fc.constantFrom("older", "older", "newest", "reload"),
      answer: fc.constantFrom("page", "page", "offline", "unavailable", "malformed"),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 7 }), async (steps) => {
        const requested: (string | null)[] = [];
        let answer = "page";
        vi.stubGlobal("fetch", async (url: string) => {
          const cursor = new URL(url, "https://wallie.test").searchParams.get("cursor");
          requested.push(cursor);
          if (answer === "offline") throw new TypeError("Failed to fetch");
          if (answer === "unavailable") return Response.json({ error: "Busy." }, { status: 503 });
          if (answer === "malformed") return Response.json({ deliveries: null });
          return Response.json({ deliveries: [], nextCursor: `page-${requested.length}` });
        });
        await openHistory();
        try {
          for (const step of steps) {
            answer = step.answer;
            const wanted = { newest: "Newest deliveries", older: "Older deliveries", reload: "" };
            const button =
              screen.queryByRole("button", { name: wanted[step.go] || /^(Refresh|Load) del/ }) ??
              screen.getByRole("button", { name: /^(Refresh|Load) deliveries$/ });
            const last = requested.at(-1);
            const reloads = /^(Refresh|Load) deliveries$/.test(button.textContent ?? "");
            await act(async () => void fireEvent.click(button));
            if (reloads) expect(requested.at(-1)).toBe(last);
          }
          const last = requested.at(-1);
          const reads = requested.length;
          await click(/^(Refresh|Load) deliveries$/);
          expect(requested.slice(reads)).toEqual([last]);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40, examples: [[[{ go: "older", answer: "unavailable" }]]] },
    );
  });
});

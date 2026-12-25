// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import {
  button,
  minute,
  openPage,
  reviewableSession,
  serve,
  settle,
  stages,
} from "./session-detail-page.fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: () => () => undefined,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = { on: () => channel };
    return { channel: () => channel, removeChannel: () => undefined };
  },
}));

setUpOverlayDom();

const phases: SessionPhaseStatus[] = ["approved", "awaiting_review", "in_progress", "rejected"];
const word = fc.stringMatching(/^[A-Z][a-z]{2,9}$/);

describe("session page header", () => {
  // Fix: 07e81610 (#1077)
  it("always names the current stage on the phone status line and gives its state there, unless the stage status block below already leads with those words", async () => {
    await import("./session-stage-status");
    await fc.assert(
      fc.asyncProperty(word, fc.nat({ max: 2 }), async (name, current) => {
        for (const phaseStatus of phases)
          for (const archivedAt of [null, minute(1)]) {
            serve(() => new Response(null, { status: 500 }));
            const named = stages.map((stage, index) =>
              index === current ? { ...stage, name } : stage,
            );
            await openPage({
              ...reviewableSession,
              archivedAt,
              currentStageId: named[current]!.id,
              currentStageSlug: named[current]!.slug,
              phaseStatus,
              pipeline: { stages: named },
            });
            await settle();
            const line = screen.getByText("#7", { selector: "p > span" }).parentElement!;
            const [, stage, state] = line.textContent!.split(" · ");
            expect(stage).toBe(name);
            const block = screen.queryByRole("region", { name: "Stage status" });
            const lead = block?.querySelector('[role="status"]')?.textContent ?? "";
            if (lead) expect(lead.startsWith(`${name} · `)).toBe(true);
            // The timeline states what every stage is at, whatever the header says.
            const known = button(new RegExp(`^${name}: `))?.getAttribute("aria-label") ?? "";
            const expected = known.slice(`${name}: `.length).split(".")[0]!;
            expect(state).toBe(lead === `${name} · ${expected}` ? undefined : expected);
          }
      }),
      { numRuns: 4 },
    );
  });

  // Fix: 4484a772 (#324)
  it("lets a creator name of any length wrap instead of overflowing the session context", async () => {
    const styleOf = await createClassStyler();
    /** The value an inherited property has on an element. */
    const inherited = (
      from: Element,
      property: string,
      screenSize: Parameters<typeof styleOf>[1],
    ) => {
      for (let element: Element | null = from; element; element = element.parentElement) {
        const value = styleOf(element.className.toString(), screenSize)[property];
        if (value) return value;
      }
      return undefined;
    };
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z0-9@.-]{40,200}$/),
        fc.integer({ max: 100, min: 20 }),
        async (creatorDisplayName, widthRem) => {
          serve(() => new Response(null, { status: 500 }));
          await openPage(reviewableSession, {
            initialData: { creatorDisplayName, session: reviewableSession, workspaceSlug: "acme" },
          });
          const names = screen.getAllByText(creatorDisplayName);
          expect(names).toHaveLength(1);
          for (const element of names) {
            const size = { coarsePointer: false, widthRem };
            expect(inherited(element, "overflow-wrap", size)).toBe("anywhere");
            expect(inherited(element, "white-space", size) ?? "normal").not.toBe("nowrap");
            expect(lengthInRem(styleOf(element.className, size)["min-width"])).toBe(0);
          }
        },
      ),
      { numRuns: 5 },
    );
  });
});

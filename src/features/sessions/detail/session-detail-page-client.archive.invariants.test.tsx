// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { StageExecution } from "@/features/sessions/detail/stage-execution";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import {
  button,
  minute,
  openPage,
  reviewableSession,
  serve,
  sessionId,
  settle,
  stages,
} from "./session-detail-page.fixtures";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => router,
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
const runs = ["queued", "started", "running", "success", "error", "canceled", null] as const;
const latestRun = (status: (typeof runs)[number]): StageExecution | null =>
  status && {
    createdAt: minute(0),
    id: "run",
    stageId: stages[0]!.id,
    status,
    updatedAt: minute(0),
  };
const archived = (archivedAt: string | null, phaseStatus: SessionPhaseStatus, at: number) =>
  Response.json({ archivedAt, id: sessionId, phaseStatus, updatedAt: minute(at) });

describe("archiving from the session page", () => {
  // Fix: bd0903ad (#822)
  it.each(phases.flatMap((phase) => runs.map((run) => [phase, run] as const)))(
    "archives at once only when nothing would be stopped, and otherwise waits for confirmation: %s with latest run %s",
    async (phaseStatus, run) => {
      const sent = serve(() => archived(minute(1), phaseStatus, 1));
      await openPage({ ...reviewableSession, phaseStatus }, { latestRun: latestRun(run) });
      fireEvent.click(button("Archive session")!);
      await settle();
      const stopsWork =
        phaseStatus === "in_progress" || run === "queued" || run === "started" || run === "running";
      expect(sent).toHaveLength(stopsWork ? 0 : 1);
      const confirm = button("Stop work and archive");
      expect(confirm !== null).toBe(stopsWork);
      if (confirm) fireEvent.click(confirm);
      await settle();
      expect(sent.map(({ method, path }) => [method, path])).toEqual([
        ["POST", `/api/sessions/${sessionId}/archive`],
      ]);
    },
  );

  // Fix: 81e9da9a (#424)
  it("refreshes the route once after each successful Undo and only when the page has settled, also after the page was left, and never after a failed Undo", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<SessionPhaseStatus>("approved", "awaiting_review", "rejected"),
        fc.constantFrom("stay", "leave while undoing", "leave before undoing"),
        fc.boolean(),
        async (phaseStatus, visit, succeeds) => {
          // The shape of the bug, always present: a successful Undo while the page is still open.
          for (const [leaves, undone] of [
            [visit, succeeds],
            ["stay", true],
          ] as const) {
            let answerUndo: (response: Response) => void = () => {};
            serve(({ method }) =>
              method === "POST"
                ? archived(minute(1), phaseStatus, 1)
                : new Promise<Response>((resolve) => (answerUndo = resolve)),
            );
            const view = await openPage({ ...reviewableSession, phaseStatus });
            const leave = () => view.rerender(<OverlayProvider>{null}</OverlayProvider>);
            const settledAt: boolean[] = [];
            router.refresh.mockReset().mockImplementation(() => {
              const control = button("Archive session");
              settledAt.push(control === null || !control.disabled);
            });
            fireEvent.click(button("Archive session")!);
            await settle();
            if (leaves === "leave before undoing") leave();
            fireEvent.click(button(/^Undo/)!);
            await settle();
            if (leaves === "stay") expect(button("Archive session")?.disabled).toBe(true);
            if (leaves === "leave while undoing") leave();
            expect(settledAt).toEqual([]);
            answerUndo(
              undone ? archived(null, phaseStatus, 2) : new Response(null, { status: 409 }),
            );
            await settle(2);
            expect(settledAt).toEqual(undone ? [true] : []);
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});

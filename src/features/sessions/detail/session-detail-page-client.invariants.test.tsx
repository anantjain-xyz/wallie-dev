// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { SessionActivityPlaceholder } from "@/features/sessions/detail/session-activity-presentation";
import {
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

/** Opens the session while its first stage runs; `answer` replies to its writes. */
async function open(answer: () => Response, title = reviewableSession.title) {
  serve(answer);
  await openPage(
    {
      ...reviewableSession,
      artifacts: [],
      currentArtifactId: null,
      currentArtifactVersion: 0,
      phaseStatus: "in_progress",
      title,
    },
    {
      activity: <SessionActivityPlaceholder>Loading</SessionActivityPlaceholder>,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
      latestRun: {
        createdAt: minute(0),
        id: "run-1",
        stageId: stages[0]!.id,
        status: "running",
        updatedAt: minute(0),
      },
    },
  );
}

describe("session page", () => {
  // Fix: 602aa53a (#925)
  it("treats a run as stopped only when the answer to Stop names the open session", async () => {
    const answeredId = fc.oneof(fc.constant(sessionId), fc.uuid(), fc.string());
    await fc.assert(
      fc.asyncProperty(answeredId, fc.uuid(), fc.nat({ max: 9 }), async (id, other, rejections) => {
        for (const named of [id, sessionId, other]) {
          await open(() =>
            Response.json({
              archivedAt: null,
              artifactVersion: 0,
              currentStage: stages[0],
              currentStageId: stages[0]!.id,
              id: named,
              phaseStatus: "rejected",
              rejectionCount: rejections,
              updatedAt: minute(9),
            }),
          );
          fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
          await settle();
          const running = screen.queryByRole("button", { name: "Stop run" }) !== null;
          expect(running).toBe(named !== sessionId);
        }
      }),
      { numRuns: 5 },
    );
  });

  // Fix: 1673699c (#262)
  it("names every title error, whether the title is empty or refused, in the description of the title field and announces it", async () => {
    const word = fc.stringMatching(/^[a-z]{3,10}$/);
    const title = fc.oneof(fc.constantFrom("", " ", "\t "), word);
    await fc.assert(
      fc.asyncProperty(fc.array(title, { maxLength: 3 }), word, async (titles, refused) => {
        await open(() => Response.json({ error: "Refused" }, { status: 422 }), "Original title");
        fireEvent.click(screen.getByRole("button", { name: /Original title/ }));
        for (const value of [...titles, " ", refused]) {
          const field = screen.getByRole("textbox", { name: "Session #7 title" });
          fireEvent.change(field, { target: { value } });
          fireEvent.blur(field);
          await settle();
          const edited = screen.getByRole("textbox", { name: "Session #7 title" });
          const described = document.getElementById(edited.getAttribute("aria-describedby") ?? "");
          expect(described?.getAttribute("role")).toBe("alert");
          expect(described?.textContent).not.toBe("");
        }
      }),
      { numRuns: 10 },
    );
  });
});

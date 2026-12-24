// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionReviewData } from "@/features/sessions/detail/data";
import { SessionActivityPlaceholder } from "@/features/sessions/detail/session-activity-presentation";
import { SessionDetailPageClient } from "@/features/sessions/detail/session-detail-page-client";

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

const stage = { description: "", id: "stage-1", name: "Plan", position: 0, slug: "plan" };
const at = "2026-06-07T10:00:00.000Z";
const sessionId = "11111111-1111-4111-8111-111111111111";
const session: SessionReviewData["session"] = {
  archivedAt: null,
  artifacts: [],
  attachments: [],
  createdAt: at,
  currentArtifactId: null,
  currentArtifactVersion: 0,
  currentStageId: stage.id,
  currentStageSlug: stage.slug,
  id: sessionId,
  linearIssueId: null,
  linearIssueUrl: null,
  number: 7,
  phaseCompletions: [],
  phaseStatus: "in_progress",
  pipeline: { stages: [stage] },
  promptMd: "Build it",
  pullRequests: [],
  rejectionCount: 0,
  title: "Session",
  updatedAt: at,
};

const settle = () => act(async () => void (await new Promise(setImmediate)));

/** Opens the session; `answer` replies to its writes and every read stays empty. */
async function open(answer: () => Response, title = session.title) {
  cleanup();
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method && init.method !== "GET" ? answer() : Response.json({}),
  );
  render(
    <OverlayProvider>
      <SessionDetailPageClient
        activity={<SessionActivityPlaceholder>Loading</SessionActivityPlaceholder>}
        canReview
        initialData={{
          creatorDisplayName: null,
          session: { ...session, title },
          workspaceSlug: "acme",
        }}
        initialFormattedArtifact={null}
        initialFormattedArtifactKey={null}
        latestRun={{
          createdAt: at,
          id: "run-1",
          stageId: stage.id,
          status: "running",
          updatedAt: at,
        }}
      />
    </OverlayProvider>,
  );
  await settle();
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
              currentStage: stage,
              currentStageId: stage.id,
              id: named,
              phaseStatus: "rejected",
              rejectionCount: rejections,
              updatedAt: "2026-06-07T12:00:00.000Z",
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

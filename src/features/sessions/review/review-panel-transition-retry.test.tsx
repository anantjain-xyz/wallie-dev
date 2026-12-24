// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const realtime = vi.hoisted(() => ({ threadsChanged: () => {} }));
vi.mock("@/lib/supabase/public-config-provider", () => ({
  useSupabasePublicConfig: () => config,
}));
const config = vi.hoisted(() => ({}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = {
      on: (_event: string, _filter: unknown, handler: () => void) => {
        realtime.threadsChanged = handler;
        return channel;
      },
      subscribe: () => channel,
    };
    return { channel: () => channel, removeChannel: () => {} };
  },
}));

import { createArtifactSourceAnchor } from "./source-anchor";
import { ArtifactReviewPanel } from "./review-panel";
import type { ArtifactReviewThread, ReviewThreadListPayload } from "./types";

type Transition = {
  requestId: string;
  expectedRevision: number;
  status: ArtifactReviewThread["status"];
  reason: string;
};

let thread: ArtifactReviewThread;
let receipts: Map<string, ArtifactReviewThread>;
let loseNextResponse: boolean;

beforeEach(() => {
  window.history.replaceState({}, "", "/w/acme/sessions/session-1");
  receipts = new Map();
  loseNextResponse = false;
  thread = {
    id: "thread-1",
    workspace_id: "workspace-1",
    session_id: "session-1",
    artifact_id: "artifact-1",
    stage_id: "stage-1",
    stage_slug: "plan",
    artifact_version: 1,
    anchor: createArtifactSourceAnchor("Review this paragraph with a clear retry policy.", 0, 21),
    kind: "blocking",
    status: "open",
    author_member_id: "member-1",
    author_label: "Alex",
    revision: 1,
    created_at: "2026-11-05T00:00:00Z",
    updated_at: "2026-11-05T00:00:00Z",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "https://wallie.test");
      if (init?.method === "PATCH") {
        // transition_artifact_review_thread_once: a known request returns its
        // stored receipt; a new one needs the current revision.
        const body = JSON.parse(String(init.body)) as Transition;
        let receipt = receipts.get(body.requestId);
        if (!receipt) {
          if (body.expectedRevision !== thread.revision)
            return Response.json({ error: "stale" }, { status: 409 });
          thread = { ...thread, status: body.status, revision: thread.revision + 1 };
          receipt = thread;
          receipts.set(body.requestId, receipt);
        }
        if (loseNextResponse) {
          loseNextResponse = false;
          throw new TypeError("Network connection lost.");
        }
        return Response.json({ thread: receipt });
      }
      if (url.pathname.endsWith("/comments"))
        return Response.json({ comments: [], nextCursor: null });
      if (/\/reviews\/[^/]+$/.test(url.pathname))
        return Response.json({ thread, submittedThreadRevision: null });
      const open = thread.status === "open" ? 1 : 0;
      return Response.json({
        reviewRevision: thread.revision,
        submittedThreadRevisions: {},
        threads: [thread],
        nextCursor: null,
        counts: { total: 1, open, blocking: open },
        viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
      } satisfies ReviewThreadListPayload);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("resolves a reopened thread again when an earlier identical resolve lost its response", async () => {
  const user = userEvent.setup();
  render(
    <ArtifactReviewPanel
      anchor={null}
      artifactId="artifact-1"
      artifactVersion={1}
      historical={false}
      onClearAnchor={() => {}}
      sessionId="session-1"
    />,
  );
  await user.click(await screen.findByRole("button", { name: /Blocking request · open/ }));

  loseNextResponse = true;
  await user.type(await screen.findByLabelText("Reason (required)"), "Fixed in v2");
  await user.click(screen.getByRole("button", { name: "Resolve thread" }));
  await screen.findByText(/Thread change not confirmed/);
  expect(thread.status).toBe("resolved");

  // Realtime delivers the committed change; the reviewer sees it resolved and reopens it.
  await act(async () => realtime.threadsChanged());
  const reopen = await screen.findByRole("button", { name: "Reopen thread" });
  await user.clear(screen.getByLabelText("Reason (required)"));
  await user.type(screen.getByLabelText("Reason (required)"), "Regressed");
  await user.click(reopen);
  await waitFor(() => expect(thread.status).toBe("open"));

  await user.type(await screen.findByLabelText("Reason (required)"), "Fixed in v2");
  await user.click(await screen.findByRole("button", { name: "Resolve thread" }));
  await screen.findByText("Thread resolved.");
  await waitFor(() => expect(screen.getByLabelText("Reason (required)")).toHaveValue(""));

  // The panel reported success, so the blocking request must be resolved.
  expect(thread.status).toBe("resolved");
});

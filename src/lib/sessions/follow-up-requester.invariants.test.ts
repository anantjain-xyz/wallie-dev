import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("@/lib/wallie/service", () => ({
  resolveQueuedRunConfig: async () => ({
    modelName: "gpt-5.5",
    modelProvider: "codex",
    runType: "project",
  }),
}));

import { followUpSessionCommand } from "./follow-up-command";

const FOLLOW_UP = "/rest/v1/rpc/submit_session_follow_up_once";

describe("followUpSessionCommand", () => {
  // Fix: cfa1705e (#125)
  it("queues the rerun in the name of the member who rejected, for a plain rejection, a keyed one and its retry", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.option(fc.record({ alreadyStored: fc.boolean(), requestId: fc.uuid() }), {
          nil: undefined,
        }),
        fc.string({ minLength: 1 }),
        async (reviewer, keyed, feedbackText) => {
          const requesters: unknown[] = [];
          const admin = createClient<Database>("http://localhost:9999", "test-key", {
            global: {
              fetch: async (request: string | URL | Request, init) => {
                const url = new URL(request instanceof Request ? request.url : request);
                if (url.pathname !== FOLLOW_UP) {
                  return Response.json(keyed?.alreadyStored ? [{ id: "batch" }] : []);
                }
                const args = JSON.parse(String(init?.body)) as Record<string, unknown>;
                requesters.push(args.p_requested_by_member_id);
                return Response.json([{ job_id: "job", run_id: "run" }]);
              },
            },
          });
          const result = await followUpSessionCommand({
            admin,
            expectedArtifactId: "artifact",
            expectedStageId: "stage",
            expectedWorkspaceId: "workspace",
            factoryId: "factory",
            feedbackText,
            ...(keyed
              ? {
                  feedbackSubmission: {
                    expectedReviewRevision: 1,
                    requestId: keyed.requestId,
                    selectedThreadIds: [],
                  },
                }
              : {}),
            requestedByMemberId: reviewer,
            sessionId: "session",
            version: 1,
          });
          expect(result.success).toBe(true);
          expect(requesters).toEqual([reviewer]);
        },
      ),
    );
  });
});

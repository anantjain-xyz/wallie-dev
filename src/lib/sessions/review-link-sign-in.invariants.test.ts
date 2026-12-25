import fc from "fast-check";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { normalizeNextPath } from "@/lib/auth";
import { loginPath } from "@/lib/routes";
import { sanitizeAuthSessionNext, workspaceReturnPath } from "@/lib/workspace-return-path";

const edge = vi.hoisted(() => ({ forwarded: undefined as string | undefined }));
vi.mock("@/lib/supabase/middleware", () => ({
  updateSupabaseSession: async (_request: unknown, returnPath?: string) => {
    edge.forwarded = returnPath;
  },
}));

import { proxy } from "@/proxy";

import { exactSessionReviewHref, parseSessionReviewTarget } from "./review-link";

const slug = fc.stringMatching(/^[a-z0-9]{1,12}(-[a-z0-9]{1,8}){0,2}$/);
const target = fc.record({
  artifactId: fc.uuid(),
  artifactVersion: fc.oneof(
    fc.integer({ max: 9, min: 1 }),
    fc.integer({ max: 2_147_483_647, min: 1 }),
  ),
  clarificationId: fc.option(fc.uuid(), { nil: null }),
  reviewRevision: fc.oneof(fc.nat(9), fc.maxSafeNat()),
  stageId: fc.uuid(),
  stageSlug: slug,
});
const ORIGIN = "https://wallie.test";

describe("an exact review link opened while signed out", () => {
  // Fix: 20e13186 (#681)
  it("leads back to the same session and the same review target after sign-in", async () => {
    await fc.assert(
      fc.asyncProperty(
        slug,
        fc.integer({ max: 2_147_483_647, min: 1 }),
        target,
        async (workspace, session, review) => {
          const link = exactSessionReviewHref(workspace, session, review);
          await proxy(new NextRequest(new URL(link, ORIGIN)));
          // The page checks the path it was forwarded and redirects; sign-in checks it again.
          const login = new URL(loginPath(workspaceReturnPath(edge.forwarded, workspace)), ORIGIN);
          const landing = new URL(
            sanitizeAuthSessionNext(normalizeNextPath(login.searchParams.get("next"))),
            ORIGIN,
          );
          expect(landing.origin + landing.pathname).toBe(
            `${ORIGIN}/w/${workspace}/sessions/${session}`,
          );
          expect(parseSessionReviewTarget(Object.fromEntries(landing.searchParams))).toEqual({
            kind: "exact",
            target: review,
          });
        },
      ),
    );
  });
});

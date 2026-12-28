import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting } from "@/lib/rate-limit";

const mocked = vi.hoisted(() => ({ access: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));

import { POST as resend } from "./[invitationId]/resend/route";
import { POST as invite } from "./route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const memberId = "11111111-1111-4111-8111-111111111111";
const invitationId = "22222222-2222-4222-8222-222222222222";
const email = "new@example.com";
const pending = {
  accepted_at: null,
  accepted_by_member_id: null,
  created_at: "2026-06-05T12:00:00.000Z",
  email,
  expires_at: "2026-06-12T12:00:00.000Z",
  full_name: "New Person",
  id: invitationId,
  invited_by_member_id: memberId,
  last_sent_at: "2026-06-05T12:00:00.000Z",
  revoked_at: null,
  role: "member",
  status: "pending",
  token_hash: "hash",
  updated_at: "2026-06-05T12:00:00.000Z",
  workspace_id: workspaceId,
};

type Delivery = {
  /** Whether the provider's failure is returned or thrown. */
  failure: "returned" | "thrown";
  /** The email that fails: the invitation, or the sign-in link an existing user gets instead. */
  step: "invitation" | "sign-in link";
};

function databaseAndEmail(existing: typeof pending | null, delivery: Delivery, error: unknown) {
  // Undoing the invitation fails too, so a second error can't replace the answer.
  const undone = { data: null, error: { code: "57014", message: "smtp-internal timeout" } };
  const fail = async () => {
    if (delivery.failure === "thrown") throw error;
    return { error };
  };
  return {
    auth: {
      admin: {
        inviteUserByEmail:
          delivery.step === "invitation"
            ? fail
            : async () => ({ error: { code: "email_exists", message: "already registered" } }),
      },
      signInWithOtp: fail,
    },
    from(table: string) {
      let row = table === "workspace_invitations" ? existing : null;
      const query = {
        delete: () => query,
        eq: () => query,
        insert: () => {
          row = pending;
          return query;
        },
        maybeSingle: async () => ({ data: row, error: null }),
        select: () => query,
        single: async () => ({ data: row, error: null }),
        then: (resolve: (value: typeof undone) => void) => resolve(undone),
        update: () => query,
      };
      return query;
    },
  };
}

const routes = {
  "creating an invitation": () =>
    invite(
      new Request("http://localhost/invitations", {
        body: JSON.stringify({ email, fullName: "New Person", role: "member" }),
        method: "POST",
      }),
      { params: Promise.resolve({ workspaceId }) },
    ),
  "resending an invitation": () =>
    resend(new Request("http://localhost/resend", { method: "POST" }), {
      params: Promise.resolve({ invitationId, workspaceId }),
    }),
};

beforeEach(() => {
  mocked.access.mockResolvedValue({
    context: {
      currentMember: { id: memberId, is_active: true, kind: "human", role: "owner" },
      workspace: { id: workspaceId, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
});

describe("invitation email failures", () => {
  // Fix: 7781c717 (#926)
  it.each(Object.keys(routes) as Array<keyof typeof routes>)(
    "%s never shows the email provider's error text",
    async (route) => {
      const text = fc.string({ maxLength: 60 }).map((detail) => `smtp-internal ${detail}`);
      const error = fc
        .tuple(text, fc.constantFrom("Error", "AuthApiError", "plain object"), fc.nat(599))
        .map(([message, kind, status]) =>
          kind === "plain object"
            ? { message, name: "AuthRetryableFetchError", status: status === 422 ? 500 : status }
            : Object.assign(new Error(message), { name: kind }),
        );
      const answers = new Set<string>();
      await fc.assert(
        fc.asyncProperty(
          error,
          fc.record<Delivery>({
            failure: fc.constantFrom("returned", "thrown"),
            step: fc.constantFrom("invitation", "sign-in link"),
          }),
          fc.boolean(),
          async (failure, delivery, alreadyPending) => {
            clearRateLimitsForTesting();
            const existing = route === "resending an invitation" || alreadyPending ? pending : null;
            mocked.admin.mockReturnValue(databaseAndEmail(existing, delivery, failure));

            const response = await routes[route]();

            expect(response.status).toBe(502);
            const body = await response.text();
            expect(body).not.toContain("smtp-internal");
            expect(JSON.parse(body)).toEqual({ error: expect.stringMatching(/invitation email/) });
            answers.add(body);
            expect([...answers]).toHaveLength(1);
          },
        ),
      );
    },
  );
});

import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({ variable: "font-mono" }),
  Inter: () => ({ variable: "font-sans" }),
}));
vi.mock("next/server", async (load) => ({
  ...(await load<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { POST as invite } from "@/app/api/workspaces/[workspaceId]/invitations/route";
import { POST as resend } from "@/app/api/workspaces/[workspaceId]/invitations/[invitationId]/resend/route";
import { POST as sendSignInEmail } from "@/app/auth/email/route";
import { generateMetadata } from "@/app/layout";
import { clearRateLimitsForTesting } from "@/lib/rate-limit";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const invitationId = "22222222-2222-4222-8222-222222222222";

const origin = fc
  .tuple(
    fc.constantFrom("https", "http"),
    fc.stringMatching(/^[a-z][a-z0-9]{0,6}(-[a-z0-9]{1,3})?\.(example|test)$/),
    fc.constantFrom("", ":3000", ":8443"),
  )
  .map(([scheme, name, port]) => `${scheme}://${name}${port}`);
/** The origin links must have, one way to configure it, and the host the request came in on. */
const deployment = fc.record({
  appOrigin: origin,
  suffix: fc.constantFrom("", "/", "/base/", "/?preview=1#top", " "),
  requestOrigin: origin,
});

/** The Supabase edge: every query resolves to the next queued row, and emails record their link. */
function supabaseWith(rows: unknown[], links: string[], registered = false) {
  const queue = [...rows];
  const query: Record<string, () => unknown> = {};
  for (const step of ["select", "insert", "update", "eq"]) query[step] = () => query;
  for (const end of ["single", "maybeSingle"]) {
    query[end] = async () => ({ data: queue.shift() ?? null, error: null });
  }
  return {
    from: () => query,
    auth: {
      admin: {
        inviteUserByEmail: async (_email: string, options: { redirectTo: string }) => {
          if (registered) return { error: { code: "email_exists", message: "already registered" } };
          links.push(options.redirectTo);
          return { error: null };
        },
      },
      signInWithOtp: async ({ options }: { options: { emailRedirectTo: string } }) => {
        links.push(options.emailRedirectTo);
        return { error: null };
      },
    },
  };
}

const invitation = {
  created_at: "2026-06-05T12:00:00.000Z",
  email: "new@example.test",
  expires_at: "2026-06-12T12:00:00.000Z",
  full_name: null,
  id: invitationId,
  invited_by_member_id: "11111111-1111-4111-8111-111111111111",
  last_sent_at: "2026-06-05T12:00:00.000Z",
  role: "member",
  status: "pending",
  token_hash: "hash",
  workspace_id: workspaceId,
};

beforeEach(() => {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: {
      currentMember: { id: invitation.invited_by_member_id },
      workspace: { id: workspaceId },
    },
  });
});
afterEach(() => vi.unstubAllEnvs());

function expectConfirmLink(links: string[], appOrigin: string) {
  expect(links).toHaveLength(1);
  const link = new URL(links[0]!);
  expect(link.origin).toBe(appOrigin);
  expect(link.pathname).toBe("/auth/confirm");
}

describe("the configured app address", () => {
  // Fix: 3e2dc560 (#181)
  it("is the origin of every sign-in email link, whatever host served the request", async () => {
    await fc.assert(
      fc.asyncProperty(deployment, async ({ appOrigin, suffix, requestOrigin }) => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", appOrigin + suffix);
        const links: string[] = [];
        mocked.createSupabaseServerClient.mockResolvedValue(supabaseWith([], links));
        const body = new FormData();
        body.set("email", "member@example.test");
        body.set("next", "/w/acme");
        await sendSignInEmail(
          new NextRequest(`${requestOrigin}/auth/email`, { body, method: "POST" }),
        );
        expectConfirmLink(links, appOrigin);
      }),
    );
  });

  // Fix: 3e2dc560 (#181)
  it("is the origin of every new invitation link, whatever host served the request", async () => {
    await fc.assert(
      fc.asyncProperty(
        deployment,
        fc.boolean(),
        async ({ appOrigin, suffix, requestOrigin }, registered) => {
          clearRateLimitsForTesting();
          vi.stubEnv("NEXT_PUBLIC_APP_URL", appOrigin + suffix);
          const links: string[] = [];
          mocked.createSupabaseAdminClient.mockReturnValue(
            supabaseWith([null, null, invitation], links, registered),
          );
          const response = await invite(
            new Request(`${requestOrigin}/api/workspaces/${workspaceId}/invitations`, {
              body: JSON.stringify({
                email: invitation.email,
                fullName: "New Person",
                role: "member",
              }),
              method: "POST",
            }),
            { params: Promise.resolve({ workspaceId }) },
          );
          expect(response.status).toBe(201);
          expectConfirmLink(links, appOrigin);
        },
      ),
    );
  });

  // Fix: 3e2dc560 (#181)
  it("is the origin of every resent invitation link, whatever host served the request", async () => {
    await fc.assert(
      fc.asyncProperty(
        deployment,
        fc.boolean(),
        async ({ appOrigin, suffix, requestOrigin }, registered) => {
          clearRateLimitsForTesting();
          vi.stubEnv("NEXT_PUBLIC_APP_URL", appOrigin + suffix);
          const links: string[] = [];
          mocked.createSupabaseAdminClient.mockReturnValue(
            supabaseWith([invitation, invitation], links, registered),
          );
          const response = await resend(
            new Request(`${requestOrigin}/api/resend`, { method: "POST" }),
            { params: Promise.resolve({ invitationId, workspaceId }) },
          );
          expect(response.status).toBe(200);
          expectConfirmLink(links, appOrigin);
        },
      ),
    );
  });

  // Fix: 3e2dc560 (#181)
  it("is the base of every page's metadata links", async () => {
    await fc.assert(
      fc.asyncProperty(deployment, async ({ appOrigin, suffix }) => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", appOrigin + suffix);
        const { metadataBase } = await generateMetadata();
        expect(new URL("/og-image.png", metadataBase!).href).toBe(`${appOrigin}/og-image.png`);
      }),
    );
  });
});

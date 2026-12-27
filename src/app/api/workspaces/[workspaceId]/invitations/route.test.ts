import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  buildWorkspaceInvitationAcceptUrl: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  createWorkspaceInvitationToken: vi.fn(),
  enforceRateLimit: vi.fn(),
  from: vi.fn(),
  hashWorkspaceInvitationToken: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  sendWorkspaceInvitationEmail: vi.fn(),
  workspaceInvitationExpiresAt: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: mocked.enforceRateLimit,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

vi.mock("@/lib/workspace-invitations/server", () => ({
  buildWorkspaceInvitationAcceptUrl: mocked.buildWorkspaceInvitationAcceptUrl,
  createWorkspaceInvitationToken: mocked.createWorkspaceInvitationToken,
  hashWorkspaceInvitationToken: mocked.hashWorkspaceInvitationToken,
  sendWorkspaceInvitationEmail: mocked.sendWorkspaceInvitationEmail,
  workspaceInvitationExpiresAt: mocked.workspaceInvitationExpiresAt,
}));

import { POST as resendInvitation } from "./[invitationId]/resend/route";
import { POST } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const MEMBER_ID = "11111111-1111-4111-8111-111111111111";

const savedInvitation = {
  accepted_at: null,
  accepted_by_member_id: null,
  created_at: "2026-06-05T12:00:00.000Z",
  email: "new@example.com",
  expires_at: "2026-06-12T12:00:00.000Z",
  full_name: "New Person",
  id: "22222222-2222-4222-8222-222222222222",
  invited_by_member_id: MEMBER_ID,
  last_sent_at: "2026-06-05T12:00:00.000Z",
  revoked_at: null,
  role: "member",
  status: "pending",
  token_hash: "hashed-token",
  updated_at: "2026-06-05T12:00:00.000Z",
  workspace_id: WORKSPACE_ID,
};

function routeContext(workspaceId = WORKSPACE_ID) {
  return {
    params: Promise.resolve({ workspaceId }),
  };
}

function requestWith(body: unknown) {
  return new Request(`http://localhost/api/workspaces/${WORKSPACE_ID}/invitations`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

function grantAccess() {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: MEMBER_ID, is_active: true, kind: "human", role: "owner" },
      workspace: { id: WORKSPACE_ID, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
}

function setupDefaults() {
  grantAccess();
  mocked.createSupabaseAdminClient.mockReturnValue({ from: mocked.from, auth: {} });
  mocked.enforceRateLimit.mockResolvedValue({ response: null, result: { success: true } });
  mocked.createWorkspaceInvitationToken.mockReturnValue("raw-token");
  mocked.hashWorkspaceInvitationToken.mockReturnValue("hashed-token");
  mocked.workspaceInvitationExpiresAt.mockReturnValue(new Date("2026-06-12T12:00:00.000Z"));
  mocked.buildWorkspaceInvitationAcceptUrl.mockReturnValue(
    "https://wallie.dev/auth/confirm?next=%2Finvite%2Fraw-token",
  );
  mocked.sendWorkspaceInvitationEmail.mockResolvedValue(undefined);
}

function selectMaybeQuery(result: unknown) {
  const query = {
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    select: vi.fn(() => query),
  };
  return query;
}

function mutationQuery(result: unknown) {
  const query = {
    delete: vi.fn(() => query),
    eq: vi.fn(() => query),
    insert: vi.fn(() => query),
    select: vi.fn(() => query),
    single: vi.fn(() => Promise.resolve(result)),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
    update: vi.fn(() => query),
  };
  return query;
}

function wireFrom(...queries: unknown[]) {
  mocked.from.mockImplementation(() => {
    const query = queries.shift();
    if (!query) {
      throw new Error("Unexpected Supabase query");
    }
    return query;
  });
}

describe("POST /api/workspaces/[workspaceId]/invitations", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("creates a pending invitation and sends an email without returning the token", async () => {
    setupDefaults();
    const activeMemberQuery = selectMaybeQuery({ data: null, error: null });
    const existingInviteQuery = selectMaybeQuery({ data: null, error: null });
    const insertQuery = mutationQuery({ data: savedInvitation, error: null });
    wireFrom(activeMemberQuery, existingInviteQuery, insertQuery);

    const response = await POST(
      requestWith({ email: "New@Example.com", fullName: "  New Person  " }),
      routeContext(),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      invitation: {
        createdAt: "2026-06-05T12:00:00.000Z",
        email: "new@example.com",
        expiresAt: "2026-06-12T12:00:00.000Z",
        fullName: "New Person",
        id: "22222222-2222-4222-8222-222222222222",
        lastSentAt: "2026-06-05T12:00:00.000Z",
        role: "member",
        status: "pending",
        updatedAt: "2026-06-05T12:00:00.000Z",
        workspaceId: WORKSPACE_ID,
      },
    });
    expect(insertQuery.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "new@example.com",
        full_name: "New Person",
        role: "member",
        status: "pending",
        token_hash: "hashed-token",
        workspace_id: WORKSPACE_ID,
      }),
    );
    expect(mocked.buildWorkspaceInvitationAcceptUrl).toHaveBeenCalledWith("raw-token");
    expect(mocked.sendWorkspaceInvitationEmail).toHaveBeenCalledWith({
      acceptUrl: "https://wallie.dev/auth/confirm?next=%2Finvite%2Fraw-token",
      admin: { from: mocked.from, auth: {} },
      email: "new@example.com",
    });
  });

  it("resends an existing pending invite by rotating the token and role", async () => {
    setupDefaults();
    const activeMemberQuery = selectMaybeQuery({ data: null, error: null });
    const existingInviteQuery = selectMaybeQuery({ data: savedInvitation, error: null });
    const updateQuery = mutationQuery({
      data: { ...savedInvitation, role: "admin" },
      error: null,
    });
    wireFrom(activeMemberQuery, existingInviteQuery, updateQuery);

    const response = await POST(
      requestWith({ email: "new@example.com", fullName: "Renamed Person", role: "admin" }),
      routeContext(),
    );

    expect(response.status).toBe(200);
    expect(updateQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        full_name: "Renamed Person",
        role: "admin",
        token_hash: "hashed-token",
      }),
    );
  });

  it.each([false, true])(
    "returns conflict without email after a concurrent mutation (create: %s)",
    async (create) => {
      setupDefaults();
      wireFrom(
        selectMaybeQuery({ data: null, error: null }),
        selectMaybeQuery({ data: create ? null : savedInvitation, error: null }),
        mutationQuery({ data: null, error: create ? { code: "23505" } : null }),
      );
      const response = await POST(
        requestWith({ email: "new@example.com", fullName: "New Person" }),
        routeContext(),
      );
      expect(response.status).toBe(409);
      expect(mocked.sendWorkspaceInvitationEmail).not.toHaveBeenCalled();
    },
  );

  it("rejects inviting an already active member", async () => {
    setupDefaults();
    const activeMemberQuery = selectMaybeQuery({ data: { id: "member-2" }, error: null });
    wireFrom(activeMemberQuery);

    const response = await POST(
      requestWith({ email: "new@example.com", fullName: "New Person" }),
      routeContext(),
    );

    expect(response.status).toBe(409);
    expect(mocked.sendWorkspaceInvitationEmail).not.toHaveBeenCalled();
  });

  it("cleans up a new pending invite if email delivery fails", async () => {
    setupDefaults();
    mocked.sendWorkspaceInvitationEmail.mockRejectedValue(new Error("SMTP unavailable"));
    const activeMemberQuery = selectMaybeQuery({ data: null, error: null });
    const existingInviteQuery = selectMaybeQuery({ data: null, error: null });
    const insertQuery = mutationQuery({ data: savedInvitation, error: null });
    const cleanupQuery = mutationQuery({ data: null, error: null });
    wireFrom(activeMemberQuery, existingInviteQuery, insertQuery, cleanupQuery);

    const response = await POST(
      requestWith({ email: "new@example.com", fullName: "New Person" }),
      routeContext(),
    );

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Couldn’t confirm the invitation email. Check Invitations before trying again.",
    });
    expect(cleanupQuery.delete).toHaveBeenCalled();
    expect(cleanupQuery.eq).toHaveBeenCalledWith("id", savedInvitation.id);
  });

  it("restores an existing invitation name when delivery fails", async () => {
    setupDefaults();
    mocked.sendWorkspaceInvitationEmail.mockRejectedValue(new Error("SMTP unavailable"));
    const activeMemberQuery = selectMaybeQuery({ data: null, error: null });
    const existingInviteQuery = selectMaybeQuery({ data: savedInvitation, error: null });
    const updateQuery = mutationQuery({
      data: { ...savedInvitation, full_name: "Renamed Person" },
      error: null,
    });
    const restoreQuery = mutationQuery({ data: null, error: null });
    wireFrom(activeMemberQuery, existingInviteQuery, updateQuery, restoreQuery);

    const response = await POST(
      requestWith({ email: "new@example.com", fullName: "Renamed Person" }),
      routeContext(),
    );

    expect(response.status).toBe(502);
    expect(restoreQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({ full_name: "New Person", token_hash: "hashed-token" }),
    );
  });

  it("returns the configured rate-limit response before parsing the invite body", async () => {
    setupDefaults();
    const rateLimitResponse = Response.json({ error: "Rate limit exceeded." }, { status: 429 });
    mocked.enforceRateLimit.mockResolvedValue({
      response: rateLimitResponse,
      result: { success: false },
    });

    const response = await POST(
      requestWith({ email: "new@example.com", fullName: "New Person" }),
      routeContext(),
    );

    expect(response.status).toBe(429);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("requires a nonblank member name", async () => {
    setupDefaults();

    const response = await POST(
      requestWith({ email: "new@example.com", fullName: "   " }),
      routeContext(),
    );

    expect(response.status).toBe(400);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });
});

describe("POST /api/workspaces/[workspaceId]/invitations/[invitationId]/resend", () => {
  const pendingInvitation = { ...savedInvitation, role: "admin", token_hash: "old-hash" };
  const resend = () =>
    resendInvitation(new Request("http://localhost/resend", { method: "POST" }), {
      params: Promise.resolve({ invitationId: savedInvitation.id, workspaceId: WORKSPACE_ID }),
    });

  beforeEach(() => {
    setupDefaults();
    mocked.createWorkspaceInvitationToken.mockReturnValue("new-token");
    mocked.hashWorkspaceInvitationToken.mockReturnValue("new-hash");
    mocked.buildWorkspaceInvitationAcceptUrl.mockReturnValue(
      "https://wallie.dev/auth/confirm?next=%2Finvite%2Fnew-token",
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("rotates the token and sends the invitation email", async () => {
    const lookupQuery = selectMaybeQuery({ data: pendingInvitation, error: null });
    const updateQuery = mutationQuery({
      data: { ...pendingInvitation, token_hash: "new-hash" },
      error: null,
    });
    wireFrom(lookupQuery, updateQuery);

    const response = await resend();

    expect(response.status).toBe(200);
    expect(updateQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({ token_hash: "new-hash" }),
    );
    expect(mocked.buildWorkspaceInvitationAcceptUrl).toHaveBeenCalledWith("new-token");
    expect(mocked.sendWorkspaceInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        acceptUrl: "https://wallie.dev/auth/confirm?next=%2Finvite%2Fnew-token",
        email: "new@example.com",
      }),
    );
  });

  it("returns a conflict without sending email when the pending version changed", async () => {
    wireFrom(
      selectMaybeQuery({ data: pendingInvitation, error: null }),
      mutationQuery({ data: null, error: null }),
    );
    const response = await resend();
    expect(response.status).toBe(409);
    expect(mocked.sendWorkspaceInvitationEmail).not.toHaveBeenCalled();
  });

  it("restores the previous token fields when email delivery fails", async () => {
    mocked.sendWorkspaceInvitationEmail.mockRejectedValue(new Error("email failed"));
    const lookupQuery = selectMaybeQuery({ data: pendingInvitation, error: null });
    const updateQuery = mutationQuery({
      data: { ...pendingInvitation, token_hash: "new-hash" },
      error: null,
    });
    const restoreQuery = mutationQuery({ data: null, error: null });
    wireFrom(lookupQuery, updateQuery, restoreQuery);

    const response = await resend();

    expect(response.status).toBe(502);
    expect(restoreQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({ full_name: "New Person", token_hash: "old-hash" }),
    );
  });
});

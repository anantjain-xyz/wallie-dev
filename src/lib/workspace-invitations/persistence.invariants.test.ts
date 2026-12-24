import { AsyncLocalStorage } from "node:async_hooks";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const edge = vi.hoisted(() => ({ admin: vi.fn(), send: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: edge.admin }));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: async () => ({}) }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async (id: string) => ({
    ok: true,
    context: { currentMember: { id: "member" }, workspace: { id, name: "Acme", slug: "acme" } },
  }),
}));
vi.mock("@/lib/workspace-invitations/server", () => ({
  buildWorkspaceInvitationAcceptUrl: (token: string) => token,
  createWorkspaceInvitationToken: edge.token,
  hashWorkspaceInvitationToken: (token: string) => `hash of ${token}`,
  sendWorkspaceInvitationEmail: edge.send,
  workspaceInvitationExpiresAt: () => new Date("2026-06-12T12:00:00Z"),
}));

import { DELETE as revoke } from "@/app/api/workspaces/[workspaceId]/invitations/[invitationId]/route";
import { POST as resend } from "@/app/api/workspaces/[workspaceId]/invitations/[invitationId]/resend/route";
import { POST as invite } from "@/app/api/workspaces/[workspaceId]/invitations/route";

type Row = Record<string, unknown>;
interface Query extends PromiseLike<unknown> {
  select(): Query;
  update(values: Row): Query;
  insert(values: Row): Query;
  delete(): Query;
  eq(key: string, value: unknown): Query;
  single(): Promise<unknown>;
  maybeSingle(): Promise<unknown>;
}

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const FIRST = "22222222-2222-4222-8222-222222222222";
const EMAIL = "new@example.com";

/** A request in flight: what it read or wrote, and the rows it changed. */
interface Operation {
  kind: "invite" | "resend" | "revoke" | "accept";
  hashes: unknown[];
  changes: { status: unknown; hash: unknown }[];
  emails: number;
}
const current = new AsyncLocalStorage<Operation>();

/** One invitation table; `turn` decides when each statement of an operation runs. */
function invitations(rows: Row[], turn: () => Promise<void>) {
  const query = (table: string) => {
    const matches: ((row: Row) => boolean)[] = [];
    let change: "read" | "update" | "delete" | "insert" = "read";
    let fields: Row = {};
    const run = async () => {
      await turn();
      const operation = current.getStore()!;
      if (table !== "workspace_invitations") return { data: null, error: null };
      if (change === "insert") {
        if (rows.some((row) => row.status === "pending" && row.email === fields.email))
          return { data: null, error: { code: "23505" } };
        const row = { ...fields, id: `row-${rows.length}`, accepted_at: null };
        rows.push(row);
        operation.hashes.push(fields.token_hash);
        return { data: { ...row }, error: null };
      }
      const found = rows.filter((row) => matches.every((match) => match(row)));
      for (const row of found) {
        if (change === "read") operation.hashes.push(row.token_hash);
        else operation.changes.push({ status: row.status, hash: row.token_hash });
        if (change === "update") Object.assign(row, fields);
        if (change === "delete") rows.splice(rows.indexOf(row), 1);
      }
      if (change === "update" && found.length) operation.hashes.push(fields.token_hash);
      return { data: found[0] ? { ...found[0] } : null, error: null };
    };
    const chain: Query = {
      select: () => chain,
      update: (values: Row) => ((change = "update"), (fields = values), chain),
      insert: (values: Row) => ((change = "insert"), (fields = values), chain),
      delete: () => ((change = "delete"), chain),
      eq: (key: string, value: unknown) => (matches.push((row) => row[key] === value), chain),
      maybeSingle: run,
      single: run,
      then: (resolve, reject) => run().then(resolve, reject),
    };
    return chain;
  };
  return { from: query };
}

describe("workspace invitation delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Fix: 3389a846 (#555)
  it("for every interleaving of invites, resends, revocations and acceptances, a rotation or its undo changes only a pending invitation still carrying a token that request read or wrote", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.boolean(),
        fc.array(
          fc.record({
            kind: fc.oneof(
              { weight: 3, arbitrary: fc.constantFrom("invite" as const, "resend" as const) },
              { weight: 1, arbitrary: fc.constantFrom("revoke" as const, "accept" as const) },
            ),
            emailFails: fc.boolean(),
          }),
          { minLength: 2, maxLength: 4 },
        ),
        async (scheduler, invited, requests) => {
          const rows: Row[] = invited
            ? [
                {
                  id: FIRST,
                  workspace_id: WORKSPACE,
                  email: EMAIL,
                  full_name: "New Person",
                  role: "member",
                  status: "pending",
                  token_hash: "hash of the first link",
                },
              ]
            : [];
          const turn = () => scheduler.schedule(Promise.resolve());
          let issued = 0;
          edge.token.mockImplementation(() => `link ${issued++}`);
          edge.admin.mockReturnValue(invitations(rows, turn));

          const operations = requests.map(({ kind, emailFails }) => {
            const operation: Operation = { kind, hashes: [], changes: [], emails: 0 };
            const params = { workspaceId: WORKSPACE, invitationId: FIRST };
            const request = (body?: Row) =>
              new Request("http://localhost/invitations", {
                method: "POST",
                body: JSON.stringify(body ?? {}),
              });
            const work = async () => {
              switch (kind) {
                case "invite":
                  return invite(request({ email: EMAIL, fullName: "Renamed", role: "admin" }), {
                    params: Promise.resolve(params),
                  });
                case "resend":
                  return resend(request(), { params: Promise.resolve(params) });
                case "revoke":
                  return revoke(request(), { params: Promise.resolve(params) });
                case "accept": {
                  // Whoever holds the link the row currently honours accepts it.
                  await turn();
                  const row = rows.find(({ status }) => status === "pending");
                  if (row) row.status = "accepted";
                  return null;
                }
              }
            };
            return { operation, work, emailFails };
          });
          edge.send.mockImplementation(async () => {
            const operation = current.getStore()!;
            operation.emails++;
            await turn();
            if (operations.find((entry) => entry.operation === operation)!.emailFails)
              throw new Error("Email provider unavailable.");
          });

          const responses = await scheduler.waitFor(
            Promise.all(operations.map(({ operation, work }) => current.run(operation, work))),
          );

          operations.forEach(({ operation, emailFails }, index) => {
            const { kind, changes, hashes, emails } = operation;
            for (const { status, hash } of changes) {
              expect(status).toBe("pending");
              if (kind !== "revoke") expect(hashes).toContain(hash);
            }
            if (kind !== "invite" && kind !== "resend") return;
            // Only a request that saved its link sends it, and only a sent link succeeds.
            const delivered = [200, 201].includes(responses[index]!.status);
            expect(delivered).toBe(emails === 1 && !emailFails);
            expect(emails).toBeLessThanOrEqual(1);
          });
        },
      ),
      { numRuns: 1000 },
    );
  });
});

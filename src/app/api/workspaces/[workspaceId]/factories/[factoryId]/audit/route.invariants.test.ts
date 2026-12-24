import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { Constants, type Database } from "@/lib/supabase/database.types";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

import { GET } from "./route";

vi.mock("@/lib/workspaces/access");

const id = (value: number) => `56200000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [workspaceId, factoryId, viewerId, otherFactoryId, otherMemberId] = [1, 2, 3, 4, 5].map(id);

type MemberRole = Database["public"]["Enums"]["member_role"];
type Row = Record<string, string | null>;

const membership = (role: string, overrides: Row = {}): Row => ({
  factory_id: factoryId,
  member_id: viewerId,
  revoked_at: null,
  role,
  workspace_id: workspaceId,
  ...overrides,
});
const revoked = { revoked_at: "2026-11-01T00:00:00.000Z" };

/** The viewer has at most one unrevoked membership of a factory, whatever else exists. */
const currentMemberships = [
  { manages: false, rows: [] },
  { manages: false, rows: [membership("member")] },
  { manages: true, rows: [membership("manager")] },
];
const unrelatedMemberships = [
  membership("manager", revoked),
  membership("member", revoked),
  membership("manager", { factory_id: otherFactoryId }),
  membership("manager", { member_id: otherMemberId }),
];

/** PostgREST with row level security: only operators and factory managers see audit rows. */
function signIn(role: MemberRole, memberships: Row[], mayRead: boolean) {
  const supabase = createClient<Database>("http://factory-audit.test", "fixture", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        switch (url.pathname) {
          case "/rest/v1/factories":
            return Response.json([{ id: factoryId }]);
          case "/rest/v1/factory_members":
            return Response.json(
              memberships.filter((row) =>
                [...url.searchParams].every(([column, filter]) => {
                  if (filter === "is.null") return row[column] === null;
                  return !filter.startsWith("eq.") || row[column] === filter.slice(3);
                }),
              ),
            );
          case "/rest/v1/factory_audit_events":
            return Response.json(
              mayRead
                ? [
                    {
                      action: "factory.created",
                      actor_member_id: null,
                      created_at: "2026-11-01T00:00:00.000Z",
                      detail: {},
                      factory_id: factoryId,
                      id: "7",
                      subject_member_id: null,
                    },
                  ]
                : [],
            );
          default:
            throw new Error(`unexpected read of ${url.pathname}`);
        }
      },
    },
  });
  vi.mocked(requireWorkspaceAccessById).mockResolvedValue({
    ok: true,
    context: {
      currentMember: { id: viewerId, role, is_active: true, kind: "human" },
      supabase,
      user: { id: viewerId },
      workspace: { id: workspaceId, slug: "fixture", name: "Fixture", avatar_path: null },
    },
  });
}

describe("factory audit route", () => {
  // Fix: cea35730 (#671)
  it("returns history to workspace owners, admins and current managers of the factory, and refuses every other member instead of showing none", async () => {
    const wrong: string[] = [];
    for (const role of Constants.public.Enums.member_role) {
      for (const { manages, rows } of currentMemberships) {
        for (let subset = 0; subset < 2 ** unrelatedMemberships.length; subset += 1) {
          const unrelated = unrelatedMemberships.filter((_, index) => subset & (1 << index));
          const mayRead = role === "owner" || role === "admin" || manages;
          signIn(role, [...unrelated, ...rows], mayRead);

          const response = await GET(new Request("http://localhost/audit"), {
            params: Promise.resolve({ factoryId, workspaceId }),
          });
          const body = await response.json();

          const correct = mayRead
            ? response.status === 200 && body.events.length === 1
            : response.status === 403 && !("events" in body);
          if (!correct) {
            wrong.push(
              `${role} with ${JSON.stringify([...unrelated, ...rows])}: ${response.status} ${JSON.stringify(body)}`,
            );
          }
        }
      }
    }
    expect(wrong, wrong.slice(0, 5).join("\n")).toEqual([]);
  });
});

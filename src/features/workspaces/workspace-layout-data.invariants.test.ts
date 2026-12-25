import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ loadAuthenticatedWorkspaceContext: vi.fn() }));
vi.mock("@/features/workspaces/authenticated-context", () => mocked);
vi.mock("@/lib/storage/workspace-avatar", () => ({ getWorkspaceAvatarUrl: () => null }));

import { loadWorkspaceLayoutContext } from "@/features/workspaces/workspace-layout-data";

type Row = Record<string, string | null>;

/** Answers `select().eq().maybeSingle()` from rows. */
function database(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = tables[table]!;
    const query = {
      eq(column: string, value: string) {
        rows = rows.filter((row) => row[column] === value);
        return query;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      select: () => query,
    };
    return query;
  };
  return { from };
}

describe("workspace layout data", () => {
  // Fix: b4daf978 (#399)
  it("hands the shell the photo saved in the viewer's own profile, or null when they have none", async () => {
    const profiles = fc.uniqueArray(
      fc.record({ avatar_url: fc.option(fc.webUrl(), { nil: null }), id: fc.uuid() }),
      { maxLength: 4, minLength: 1, selector: ({ id }) => id },
    );
    await fc.assert(
      fc.asyncProperty(profiles, fc.nat(), fc.uuid(), async (rows, pick, slug) => {
        const viewer = rows[pick % rows.length]!;
        mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
          currentMember: { role: "member" },
          supabase: database({ profiles: rows, workspace_onboarding: [] }),
          user: { email: "viewer@acme.test", id: viewer.id },
          workspace: { avatar_path: null, id: "workspace", name: "Acme", slug },
        });
        const { viewerAvatarUrl } = await loadWorkspaceLayoutContext(slug);
        expect(viewerAvatarUrl).toBe(viewer.avatar_url);
      }),
      { includeErrorInReport: true, numRuns: 50 },
    );
  });
});

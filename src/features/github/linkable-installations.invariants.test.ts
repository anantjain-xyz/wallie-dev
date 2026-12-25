import fc from "fast-check";
import { beforeEach, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ server: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocked.server }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { loadLinkableGitHubInstallations } from "./linkable-installations";

const currentWorkspace = "workspace-current";
const OFFERED = 100;

type Row = {
  installation_id: number;
  suspended: boolean;
  target_name: string;
  target_type: string;
  workspace: { name: string };
  workspace_id: string;
};

/** One query over `table`, with the filters, order, range and limit PostgREST applies. */
function select(table: readonly Row[]) {
  const filters: ((row: Row) => boolean)[] = [];
  const orders: (keyof Row)[] = [];
  const answer = (from: number, to: number) => ({
    data: table
      .filter((row) => filters.every((matches) => matches(row)))
      .sort((left, right) => {
        for (const column of orders) {
          if (left[column] < right[column]) return -1;
          if (left[column] > right[column]) return 1;
        }
        return 0;
      })
      .slice(from, to + 1),
    error: null,
  });
  const query = {
    select: () => query,
    eq: (column: keyof Row, value: unknown) => {
      filters.push((row) => row[column] === value);
      return query;
    },
    neq: (column: keyof Row, value: unknown) => {
      filters.push((row) => row[column] !== value);
      return query;
    },
    order: (column: keyof Row) => {
      orders.push(column);
      return query;
    },
    range: async (from: number, to: number) => answer(from, to),
    limit: async (count: number) => answer(0, count - 1),
  };
  return query;
}

beforeEach(() => {
  mocked.server.mockReset();
});

/** Workspaces per installation. A crowded one fills a page of 100 rows; all together stay under 2,000. */
const crowded = fc.integer({ min: 100, max: 230 });
const small = fc.integer({ min: 1, max: 3 });
const installations = fc
  .record({
    crowdedSizes: fc.array(crowded, { minLength: 1, maxLength: 7 }),
    smallSizes: fc.array(small, { minLength: 1, maxLength: 130 }),
    names: fc.array(fc.constantFrom("a", "acme", "Beta", "zeta"), {
      minLength: 137,
      maxLength: 137,
    }),
    reverse: fc.boolean(),
  })
  .map(({ crowdedSizes, smallSizes, names, reverse }) => {
    // Crowded installations sort first by account name, and first or last by id.
    const sizes = [...crowdedSizes, ...smallSizes];
    return sizes.map((size, index) => ({
      id: reverse ? sizes.length - index : index + 1,
      name: index < crowdedSizes.length ? `A${index}` : `${names[index]}-${index}`,
      size,
    }));
  });

// Fix: 903492b8 (#1273)
it("lists the first 100 distinct installations by id once each, with every workspace name, however many workspaces share one (up to 2,000 rows)", async () => {
  await fc.assert(
    fc.asyncProperty(installations, fc.nat(), async (linked, noise) => {
      const table: Row[] = linked.flatMap(({ id, name, size }) =>
        Array.from({ length: size }, (_, index) => ({
          installation_id: id,
          suspended: false,
          target_name: name,
          target_type: "Organization",
          workspace: { name: `Workspace ${id}/${index}` },
          workspace_id: `workspace-${id}-${String(index).padStart(3, "0")}`,
        })),
      );
      // Rows that must never be offered: this workspace's own, and a suspended installation.
      const extra = { ...table[noise % table.length], installation_id: 900 };
      table.push(
        { ...extra, workspace_id: currentWorkspace },
        { ...extra, installation_id: 901, suspended: true, workspace_id: "workspace-suspended" },
      );
      mocked.server.mockResolvedValue({ from: () => select(table) });

      const listed = await loadLinkableGitHubInstallations(currentWorkspace);

      const expected = [...linked].sort((a, b) => a.id - b.id).slice(0, OFFERED);
      expect(listed.map((item) => item.installationId).sort((a, b) => a - b)).toEqual(
        expected.map((item) => item.id),
      );
      const names = listed.map((item) => item.targetName);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
      for (const { id, size } of expected) {
        const item = listed.find((candidate) => candidate.installationId === id);
        const workspaces = Array.from({ length: size }, (_, index) => `Workspace ${id}/${index}`);
        expect([...(item?.workspaceNames ?? [])].sort()).toEqual(workspaces.sort());
      }
    }),
    { numRuns: 30 },
  );
});

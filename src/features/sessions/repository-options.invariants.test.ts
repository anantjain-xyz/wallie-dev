import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { loadSessionRepositoryOptionsWithPrimary } from "@/features/sessions/repository-options";

type Repository = {
  factory_id: string;
  full_name: string;
  github_installations: { suspended: boolean; workspace_id: string };
  id: string;
  is_archived: boolean;
  workspace_id: string;
  workspace_repository_profiles: { is_primary: boolean }[];
};

/**
 * PostgREST over an in-memory catalog. A filter on an embedded table empties the embed; it drops
 * the parent row only when the select marks that embed `!inner`. The one primary profile is read
 * from its own table.
 */
function catalogClient(catalog: Repository[]) {
  return {
    from: (table: string) => {
      if (table === "workspace_repository_profiles") {
        const primary = catalog.find((row) => row.workspace_repository_profiles.length > 0);
        const profile = {
          eq: () => profile,
          maybeSingle: async () => ({
            data: primary ? { github_repository_id: primary.id } : null,
            error: null,
          }),
          select: () => profile,
        };
        return profile;
      }
      let rows: Repository[] = [...catalog];
      let selected = "";
      const query = {
        eq(column: string, value: unknown) {
          const [first, nested] = column.split(".") as [keyof Repository, string | undefined];
          const inner = !nested || selected.includes(`${first}!inner`);
          rows = rows.filter((row) => {
            const field: unknown = row[first];
            const actual = nested ? (field as Record<string, unknown>)[nested] : field;
            return actual === value || !inner;
          });
          return query;
        },
        order: () => query,
        range: async (from: number, to: number) => ({
          data: rows
            .toSorted((left, right) => (left.full_name < right.full_name ? -1 : 1))
            .slice(from, to + 1),
          error: null,
        }),
        select(columns: string) {
          selected = columns;
          return query;
        },
      };
      return query;
    },
  };
}

describe("loadSessionRepositoryOptionsWithPrimary", () => {
  // Fix: 2343fa71 (#880)
  it("offers exactly the chosen factory's unarchived repositories whose GitHub installation is not suspended", async () => {
    const factories = ["factory-1", "factory-2", "factory-3"];
    const repository = fc.record({
      factory_id: fc.constantFrom(...factories),
      github_installations: fc.record({
        suspended: fc.boolean(),
        workspace_id: fc.constant<string>("workspace-1"),
      }),
      is_archived: fc.boolean(),
      workspace_id: fc.constant<string>("workspace-1"),
      workspace_repository_profiles: fc.constantFrom<{ is_primary: boolean }[]>(
        [],
        [{ is_primary: true }],
      ),
    });
    const catalog = fc.array(repository, { maxLength: 12 }).map((rows): Repository[] => {
      // Every factory always has one usable and one suspended repository.
      const usual = factories.flatMap((factory_id) =>
        [false, true].map((suspended) => ({
          factory_id,
          github_installations: { suspended, workspace_id: "workspace-1" },
          is_archived: false,
          workspace_id: "workspace-1",
          workspace_repository_profiles: [],
        })),
      );
      return [...rows, ...usual].map((row, index) => ({
        ...row,
        full_name: `acme/repo-${String((index * 7) % 19).padStart(2, "0")}`,
        id: `repo-${index}`,
        // A unique index allows one primary repository per workspace.
        workspace_repository_profiles:
          index === rows.findIndex((other) => other.workspace_repository_profiles.length > 0)
            ? [{ is_primary: true }]
            : [],
      }));
    });
    await fc.assert(
      fc.asyncProperty(catalog, fc.constantFrom(...factories), async (rows, factoryId) => {
        const { primaryGithubRepositoryId, repositoryOptions } =
          await loadSessionRepositoryOptionsWithPrimary({
            factoryId,
            supabase: catalogClient(rows) as never,
            workspaceId: "workspace-1",
          });
        const usable = rows.filter(
          (row) =>
            row.factory_id === factoryId && !row.is_archived && !row.github_installations.suspended,
        );
        expect(repositoryOptions.map(({ id }) => id).sort()).toEqual(
          usable.map(({ id }) => id).sort(),
        );
        const usablePrimary = usable.find((row) => row.workspace_repository_profiles.length > 0);
        expect(primaryGithubRepositoryId).toBe(usablePrimary?.id ?? null);
      }),
      { numRuns: 100 },
    );
  });
});

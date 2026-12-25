import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { Database } from "@/lib/supabase/database.types";

import FactoryDefinitionPage from "./page";

const id = (n: number) => `81b90000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspaceId = id(1);
const [selected, other] = [2, 3].map(
  (n): FactorySelectionOption => ({
    canManage: true,
    id: id(n),
    isDefault: n === 2,
    name: `Factory ${n}`,
    status: "active",
  }),
);
type Row = Record<string, string | boolean>;
const database = vi.hoisted((): { tables: Record<string, Row[]> } => ({ tables: {} }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: async () => [selected, other],
  loadWorkspaceFactoryOptions: async () => [selected, other],
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: { id: "member" },
    supabase: client,
    user: { id: "viewer" },
    workspace: { id: workspaceId, slug: "paper" },
  }),
}));
vi.mock("@/features/factory-definition/definition-editor", () => ({
  FactoryDefinitionEditor: ({ repositories }: { repositories: { fullName: string }[] }) => (
    <pre>{JSON.stringify(repositories.map(({ fullName }) => fullName))}</pre>
  ),
}));

/** Answers PostgREST reads from `database`, applying the `eq` filters and range it is sent. */
const client = createClient<Database>("https://db.wallie.test", "anon", {
  auth: { persistSession: false },
  global: {
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const control = new Set(["select", "order", "limit", "offset"]);
      const matched = (database.tables[url.pathname.split("/").at(-1)!] ?? []).filter((row) =>
        [...url.searchParams].every(([column, condition]) => {
          if (control.has(column)) return true;
          if (!condition.startsWith("eq.")) throw new Error(`Unsupported filter ${condition}`);
          return String(row[column]) === condition.slice(3);
        }),
      );
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? matched.length);
      return Response.json(matched.slice(offset, offset + limit));
    },
  },
});

const [connected, replaced] = [id(8), id(9)];
/** Repositories the factory can bind, or that miss it by one or more facts. */
const repository = fc.record({
  factory_id: fc.constantFrom(selected.id, selected.id, other.id),
  github_installation_id: fc.constantFrom(connected, connected, replaced),
  is_archived: fc.constantFrom(false, false, true),
  workspace_id: fc.constantFrom(workspaceId, workspaceId, id(4)),
});

describe("Factory definition page", () => {
  // Fix: 45e0bb8d (#663)
  it("offers exactly the factory's own unarchived repositories on an active installation", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(repository, { minLength: 1, maxLength: 12 }),
        fc.constantFrom(false, false, false, true),
        async (rows, suspended) => {
          const repositories = rows.map((row, index) => ({
            ...row,
            full_name: `team/repo-${String(index).padStart(2, "0")}`,
            id: id(100 + index),
          }));
          database.tables = {
            factories: [selected, other].map((factory) => ({
              id: factory.id,
              is_default: factory.isDefault,
              name: factory.name,
              status: "active",
              workspace_id: workspaceId,
            })),
            github_installations: [{ id: connected, suspended, workspace_id: workspaceId }],
            github_repositories: repositories,
          };
          const page = await FactoryDefinitionPage({
            params: Promise.resolve({ workspaceSlug: "paper" }),
            searchParams: Promise.resolve({ factory: selected.id }),
          });
          const html = await new Response(await renderToReadableStream(page)).text();
          const offered: unknown = JSON.parse(
            /<pre>(.*)<\/pre>/.exec(html)![1].replaceAll("&quot;", '"'),
          );
          expect(offered).toEqual(
            repositories
              .filter(
                (row) =>
                  !suspended &&
                  row.workspace_id === workspaceId &&
                  row.factory_id === selected.id &&
                  row.github_installation_id === connected &&
                  !row.is_archived,
              )
              .map(({ full_name }) => full_name),
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadContextPage, parseContextQuery } from "./content-data";

const verified = vi.hoisted(() => ({ definition: null as unknown }));
vi.mock("@/lib/factory-definitions/stored-definition", () => ({
  readVerifiedFactoryDefinition: () => verified.definition,
}));

const id = (n: number) => `57800000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [
  workspaceId,
  factoryId,
  sourceId,
  otherSourceId,
  repoId,
  installationId,
  grantId,
  revisionId,
] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
const source = {
  id: sourceId,
  repository_id: repoId,
  github_installation_id: installationId,
  upstream_repository_id: 21,
  grant_id: grantId,
  grant_version: 3,
  file_path: "docs/architecture.md",
  current_revision_id: revisionId,
  status: "synced",
};

function setup({
  detail = false,
  missingGrantVersion = false,
  grantReadFails = false,
  release = false,
  pinnedReadFails = false,
} = {}) {
  const reads: URL[] = [];
  const supabase = createClient<Database>("http://fixture.test", "viewer", {
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        reads.push(url);
        switch (url.pathname.split("/").at(-1)) {
          case "factory_definition_activations":
            return Response.json(release ? [{ activation_number: 4, revision_id: id(20) }] : []);
          case "factory_definition_revisions":
            return Response.json([{ definition_json: {}, canonical_digest: "digest" }]);
          case "factory_context_sources":
            return Response.json(
              detail
                ? [source]
                : [
                    source,
                    {
                      ...source,
                      id: otherSourceId,
                      github_installation_id: id(9),
                    },
                  ],
            );
          case "factory_context_source_revisions":
            if (pinnedReadFails && url.searchParams.get("id") === `eq.${id(21)}`)
              return Response.json({ message: "unavailable" }, { status: 500 });
            return Response.json(
              url.searchParams.get("id") === `eq.${id(21)}`
                ? [{ id: id(21), source_id: sourceId, upstream_revision: "c".repeat(40) }]
                : [],
            );
          case "list_factory_context_repository_options":
            return Response.json([
              {
                grant_id: grantId,
                grant_version: 3,
                repository_id: repoId,
                repository_full_name: "atlas/design",
              },
            ]);
          case "list_factory_context_source_access":
            return Response.json([{ source_id: sourceId, status: "available" }]);
          case "github_repositories":
            return Response.json([
              {
                id: repoId,
                full_name: "atlas/design",
                repo_id: 21,
                github_installation_id: installationId,
              },
            ]);
          case "factory_execution_grants":
            if (grantReadFails) return Response.json({ message: "unavailable" }, { status: 400 });
            return Response.json([
              {
                id: grantId,
                version: missingGrantVersion ? 4 : 3,
                expires_at: "2032-01-02T12:00:00.000Z",
                service_principals: { name: "Docs reader" },
              },
            ]);
          default:
            throw new Error(`Unexpected read: ${url.pathname}`);
        }
      },
    },
  });
  return {
    reads,
    scope: {
      supabase,
      workspaceId,
      workspaceSlug: "atlas",
      actorUserId: id(10),
      factory: { id: factoryId, name: "Design", isDefault: true, status: "active" as const },
      isOperator: false,
    },
  };
}

describe("Context read scope", () => {
  it.each([true, false])(
    "uses scoped repository and exact-version grant metadata (grant changed: %s)",
    async (missingGrantVersion) => {
      const { scope, reads } = setup({ missingGrantVersion });
      const data = await loadContextPage(scope, {});
      expect(data.repositoryNames).toEqual({ [sourceId]: "atlas/design" });
      expect(data.options[0].grant).toEqual(
        missingGrantVersion
          ? null
          : {
              principalName: "Docs reader",
              published: false,
              expiresAt: "2032-01-02T12:00:00.000Z",
            },
      );
      expect(data.publishedDocuments).toEqual([]);
      for (const table of ["github_repositories", "factory_execution_grants"]) {
        const read = reads.find(({ pathname }) => pathname.endsWith(`/${table}`));
        expect(read?.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
        expect(read?.searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
        expect(read?.searchParams.get("id")).toBe(
          `in.(${table === "github_repositories" ? repoId : grantId})`,
        );
      }
    },
  );

  it("keeps a failed grant read apart from a missing grant", async () => {
    const list = await loadContextPage(setup({ grantReadFails: true }).scope, {});
    expect(list.options[0].grant).toBeUndefined();
    const { scope } = setup({ detail: true, grantReadFails: true });
    expect((await loadContextPage(scope, { source: sourceId })).sourceGrant).toBeUndefined();
  });

  it("does not fall back to the current revision when the exact requested one is missing", async () => {
    const { scope, reads } = setup({ detail: true });
    const requested = id(11);
    const data = await loadContextPage(scope, { source: sourceId, revision: requested });
    expect(data.revision).toBeNull();
    const revisions = reads.filter(({ pathname }) =>
      pathname.endsWith("/factory_context_source_revisions"),
    );
    expect(revisions).toHaveLength(2);
    for (const request of revisions) {
      expect(request.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
      expect(request.searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
      expect(request.searchParams.get("source_id")).toBe(`eq.${sourceId}`);
      expect(request.searchParams.get("id")).not.toBe(`eq.${revisionId}`);
      expect(request.searchParams.get("select")?.split(",")).not.toContain("content");
    }
    expect(revisions.some(({ searchParams }) => searchParams.get("id") === `eq.${requested}`)).toBe(
      true,
    );
    expect(parseContextQuery({ revision: requested }).success).toBe(false);
  });

  it("names the release and reads the revision it pins, even beyond the first history page", async () => {
    verified.definition = {
      contextDocuments: [{ sourceId, revisionId: id(21) }],
      executionGrant: { id: grantId, version: 3 },
    };
    try {
      const { scope, reads } = setup({ detail: true, release: true });
      const data = await loadContextPage(scope, { source: sourceId });
      expect(data.releaseNumber).toBe(4);
      expect(data.sourceGrant?.published).toBe(true);
      expect(data.pinnedRevision).toMatchObject({ id: id(21), source_id: sourceId });
      const pinnedRead = reads.find(
        ({ pathname, searchParams }) =>
          pathname.endsWith("/factory_context_source_revisions") &&
          searchParams.get("id") === `eq.${id(21)}`,
      );
      expect(pinnedRead?.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
      expect(pinnedRead?.searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
      expect(pinnedRead?.searchParams.get("source_id")).toBe(`eq.${sourceId}`);
    } finally {
      verified.definition = null;
    }
  });

  it("keeps the source page when only the pinned revision's details fail to load", async () => {
    verified.definition = {
      contextDocuments: [{ sourceId, revisionId: id(21) }],
      executionGrant: { id: grantId, version: 3 },
    };
    try {
      const { scope } = setup({ detail: true, release: true, pinnedReadFails: true });
      const data = await loadContextPage(scope, { source: sourceId });
      expect(data.source?.id).toBe(sourceId);
      expect(data.publishedDocuments).toEqual([{ sourceId, revisionId: id(21) }]);
      expect(data.pinnedRevision).toBeNull();
    } finally {
      verified.definition = null;
    }
  });
});

import { createHash } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadFactorySettings } from "./settings";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const id = (index: number) => `54200000-0005-4000-8000-${String(index).padStart(12, "0")}`;
const workspaceId = id(1);
const installationId = id(2);

/** A PostgREST stand-in: it returns every stored row that passes the filters it is sent. */
function restClient(tables: Tables) {
  const passes = (value: unknown, filter: string) => {
    const [, operator, operand] = /^(eq|is)\.(.*)$/.exec(filter) ?? [];
    if (!operator) throw new Error(`Unsupported filter ${filter}`);
    return String(value ?? null) === operand;
  };
  const fetch = async (input: string | Request | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const table = url.pathname.replace("/rest/v1/", "");
    const params = [...url.searchParams];
    let rows = tables[table] ?? [];
    for (const [column, filter] of params) {
      if (["select", "order", "limit", "offset"].includes(column) || column.includes(".")) continue;
      if (table === "pipelines" && column === "pipeline_stages") {
        // Embedded stages: keep pipelines with a stage left after the archived_at filter.
        const live = url.searchParams.has("pipeline_stages.archived_at");
        rows = rows.filter((row) =>
          tables.pipeline_stages!.some(
            (stage) => stage.pipeline_id === row.id && (!live || stage.archived_at === null),
          ),
        );
        continue;
      }
      rows = rows.filter((row) => passes(row[column], filter));
    }
    const offset = Number(url.searchParams.get("offset") ?? 0);
    rows = rows.slice(offset, offset + Number(url.searchParams.get("limit") ?? rows.length));
    const wantsOne = new Headers(init?.headers).get("Accept")?.includes("pgrst.object");
    return Response.json(wantsOne ? rows[0] : rows);
  };
  return createClient<Database>("http://localhost:9999", "test-key", { global: { fetch } });
}

type FactoryShape = {
  repositories: { name: string; archived: boolean; connected: boolean }[];
  /** Each pipeline is the list of its stages; true means archived. */
  pipelines: boolean[][];
};

/** One workspace with a default factory and others; none has a stored definition. */
function workspaceTables(
  factories: FactoryShape[],
  chosen: { primary: number; selected: number },
): Tables {
  let next = 100;
  const tables: Tables = {
    factories: [],
    github_repositories: [],
    pipelines: [],
    pipeline_stages: [],
    factory_agent_prompt_revisions: [],
    github_installations: [{ id: installationId, workspace_id: workspaceId, suspended: false }],
  };
  factories.forEach((shape, index) => {
    const factoryId = id(next++);
    const owned = { workspace_id: workspaceId, factory_id: factoryId };
    tables.factories!.push({
      id: factoryId,
      workspace_id: workspaceId,
      name: `Factory ${index}`,
      is_default: index === 0,
      status: "active",
    });
    tables.factory_agent_prompt_revisions!.push({
      ...owned,
      id: id(next++),
      agent_id: id(next++),
      prompt_md: "",
      prompt_sha256: createHash("sha256").update("").digest("hex"),
      revision_number: 1,
    });
    for (const repository of shape.repositories)
      tables.github_repositories!.push({
        ...owned,
        id: id(next++),
        full_name: `acme/${repository.name}`,
        is_archived: repository.archived,
        github_installation_id: repository.connected ? installationId : id(3),
      });
    shape.pipelines.forEach((stages, position) => {
      const pipelineId = id(next++);
      tables.pipelines!.push({
        ...owned,
        id: pipelineId,
        name: "Pipeline",
        operating_rules_md: "",
        is_default: index === 0 && position === 0,
      });
      stages.forEach((archived, stage) =>
        tables.pipeline_stages!.push({
          id: id(next++),
          workspace_id: workspaceId,
          pipeline_id: pipelineId,
          position: stage + 1,
          slug: `stage-${stage}`,
          name: `Stage ${stage}`,
          description: "",
          prompt_template_md: "",
          anyone_can_approve: true,
          approver_member_ids: [],
          archived_at: archived ? "2026-11-15T20:00:00.000Z" : null,
        }),
      );
    });
  });
  const repositories = tables.github_repositories!;
  if (repositories.length) {
    const pick = (index: number) => repositories[index % repositories.length]!.id;
    tables.workspace_repository_profiles = [
      { workspace_id: workspaceId, is_primary: true, github_repository_id: pick(chosen.primary) },
    ];
    tables.workspace_onboarding = [
      { workspace_id: workspaceId, selected_github_repository_id: pick(chosen.selected) },
    ];
  }
  return tables;
}

const factoryShape: fc.Arbitrary<FactoryShape> = fc.record({
  repositories: fc.array(
    fc.record({
      name: fc.constantFrom("api", "app", "docs", "web"),
      archived: fc.oneof({ weight: 3, arbitrary: fc.constant(false) }, fc.constant(true)),
      connected: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, fc.constant(false)),
    }),
    { maxLength: 3 },
  ),
  pipelines: fc.array(fc.array(fc.boolean(), { maxLength: 3 }), { minLength: 1, maxLength: 2 }),
});

describe("factory settings baseline invariants", () => {
  // Fix: 5b1848f8 (#670)
  it("starts every factory without a stored definition from its own connected repository and a pipeline with a live stage, or not at all", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(factoryShape, { minLength: 2, maxLength: 3 }),
        fc.record({ primary: fc.nat(9), selected: fc.nat(9) }),
        async (shapes, chosen) => {
          const tables = workspaceTables(shapes, chosen);
          const client = restClient(tables);
          for (const factory of tables.factories!) {
            const ownRepositories = tables
              .github_repositories!.filter(
                (row) =>
                  row.factory_id === factory.id &&
                  !row.is_archived &&
                  row.github_installation_id === installationId,
              )
              .map((row) => row.id);
            const liveStages = new Map(
              tables
                .pipelines!.filter(
                  (row) => row.factory_id === factory.id && (!factory.is_default || row.is_default),
                )
                .map((pipeline) => [
                  pipeline.id,
                  tables
                    .pipeline_stages!.filter(
                      (stage) => stage.pipeline_id === pipeline.id && stage.archived_at === null,
                    )
                    .map((stage) => stage.id),
                ]),
            );
            const possible =
              ownRepositories.length > 0 && [...liveStages.values()].some((ids) => ids.length > 0);

            const settings = await loadFactorySettings(
              client,
              workspaceId,
              true,
              factory.id as string,
            );
            const baseline = settings && {
              repositoryIsOwn: ownRepositories.includes(settings.repositoryId),
              stages: settings.pipeline.stages.map((stage) => stage.id),
            };
            expect(baseline).toEqual(
              possible
                ? { repositoryIsOwn: true, stages: liveStages.get(settings?.pipeline.id) }
                : null,
            );
            if (baseline) expect(baseline.stages).not.toEqual([]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

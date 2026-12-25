import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getLatestSandboxCapabilityCheck } from "@/lib/sandbox-capabilities/server";
import type { SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";
import { readPages } from "@/lib/supabase/read-pages";

import {
  factoryConnectionCheckStatus,
  type FactoryConnectionCheckDefinition,
  type FactoryConnectionCheckFactory,
  type SandboxConnectionFactoryChecksResponse,
} from "./connection-check-contracts";
import { latestFactoryDraft } from "./settings-persistence";
import { factoryDefinitionRuntimes } from "./stage-agent";
import { selectCurrentFactoryActivation } from "./storage";
import { readVerifiedFactoryDefinition } from "./stored-definition";

type Client = SupabaseClient<Database>;
type StoredRecord = { id: string; definition_json: string; canonical_digest: string };

const connectionTables = {
  daytona: "workspace_daytona_sandbox_connections",
  e2b: "workspace_e2b_sandbox_connections",
  vercel: "workspace_vercel_sandbox_connections",
} as const satisfies Record<SandboxProvider, keyof Database["public"]["Tables"]>;

/**
 * The connected revision a factory check must match. Reads only the preview
 * columns members may select, never credential material.
 */
async function connectedRevision(client: Client, workspaceId: string, provider: SandboxProvider) {
  const { data, error } = await client
    .from(connectionTables[provider])
    .select("connection_revision, status")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return data?.status === "connected" ? data.connection_revision : null;
}

async function factoryRecords(client: Client, workspaceId: string, factoryId: string) {
  const activation = await selectCurrentFactoryActivation(client, workspaceId, factoryId);
  if (activation.error) throw activation.error;
  const activationNumber = activation.data?.activation_number ?? 0;
  const [revision, draft] = await Promise.all([
    activation.data
      ? client
          .from("factory_definition_revisions")
          .select("id, definition_json, canonical_digest")
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factoryId)
          .eq("id", activation.data.revision_id)
          .maybeSingle()
      : null,
    latestFactoryDraft(client, workspaceId, factoryId, activationNumber),
  ]);
  if (revision?.error) throw revision.error;
  if (draft.error) throw draft.error;
  const records: Array<
    StoredRecord & { kind: "revision" | "draft"; activationNumber: number | null }
  > = [];
  if (revision?.data) records.push({ ...revision.data, kind: "revision", activationNumber });
  // A draft identical to the live release needs no second check.
  if (draft.data && draft.data.canonical_digest !== revision?.data?.canonical_digest) {
    records.push({ ...draft.data, kind: "draft", activationNumber: null });
  }
  return records;
}

/**
 * The active factories whose live release or current draft runs on `provider`,
 * with each declared runtime's latest capability check measured against the
 * provider's connected revision. The caller must be a workspace manager; the
 * client is the caller's RLS client, so it only sees factories they can manage.
 */
export async function loadSandboxConnectionFactoryChecks(input: {
  client: Client;
  workspaceId: string;
  provider: SandboxProvider;
}): Promise<SandboxConnectionFactoryChecksResponse> {
  const { client, workspaceId, provider } = input;
  const [factories, connectionRevision] = await Promise.all([
    readPages((from, to) =>
      client
        .from("factories")
        .select("id, name, is_default")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .order("is_default", { ascending: false })
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    connectedRevision(client, workspaceId, provider),
  ]);

  const perFactory = await Promise.all(
    factories.map(async (factory) => ({
      factory,
      records: await factoryRecords(client, workspaceId, factory.id),
    })),
  );
  const hasFactoryDefinitions = perFactory.some(({ records }) => records.length > 0);

  const affected = perFactory.flatMap(({ factory, records }) => {
    const definitions = records.flatMap((record) => {
      const bundle = readVerifiedFactoryDefinition(record.definition_json, record.canonical_digest);
      return bundle && bundle.sandboxProvider === provider ? [{ record, bundle }] : [];
    });
    return definitions.length ? [{ factory, definitions }] : [];
  });

  const repositoryIds = [
    ...new Set(
      affected.flatMap(({ definitions }) => definitions.map(({ bundle }) => bundle.repositoryId)),
    ),
  ];
  const repositoryNames = new Map<string, string>();
  // The IDs go into the request URL, which the gateway refuses once it is too long.
  for (let offset = 0; offset < repositoryIds.length; offset += 100) {
    const { data, error } = await client
      .from("github_repositories")
      .select("id, full_name")
      .eq("workspace_id", workspaceId)
      .in("id", repositoryIds.slice(offset, offset + 100));
    if (error) throw error;
    for (const row of data) repositoryNames.set(row.id.toLowerCase(), row.full_name);
  }

  const result: FactoryConnectionCheckFactory[] = await Promise.all(
    affected.map(async ({ factory, definitions }) => ({
      id: factory.id,
      name: factory.name,
      isDefault: factory.is_default,
      definitions: await Promise.all(
        definitions.map(
          async ({ record, bundle }): Promise<FactoryConnectionCheckDefinition> => ({
            kind: record.kind,
            id: record.id,
            activationNumber: record.activationNumber,
            repository: {
              id: bundle.repositoryId,
              fullName: repositoryNames.get(bundle.repositoryId.toLowerCase()) ?? null,
            },
            runtimes: await Promise.all(
              factoryDefinitionRuntimes(bundle).map(
                async ({ provider: agent, model, stageIds }, index) => {
                  const latestCheck = await getLatestSandboxCapabilityCheck({
                    admin: client,
                    workspaceId,
                    repositoryId: bundle.repositoryId,
                    definitionDigest: record.canonical_digest,
                    agent: { provider: agent, model },
                  });
                  return {
                    provider: agent,
                    model,
                    isDefinitionAgent: index === 0,
                    stageNames: stageIds.map(
                      (id) => bundle.stages.find((stage) => stage.id === id)?.name ?? id,
                    ),
                    latestCheck,
                    status: factoryConnectionCheckStatus(latestCheck, {
                      provider,
                      revision: connectionRevision,
                    }),
                  };
                },
              ),
            ),
          }),
        ),
      ),
    })),
  );

  return { provider, connectionRevision, hasFactoryDefinitions, factories: result };
}

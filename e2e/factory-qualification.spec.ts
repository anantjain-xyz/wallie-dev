import { createHash, randomInt, randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { getRecommendedAgentModel, RECOMMENDED_AGENT_EFFORT } from "@/lib/agent-config/contracts";
import { candidateSmokeStartSchema } from "@/lib/factory-definitions/candidate-smoke-contracts";
import { factoryEditorSnapshotResponseSchema } from "@/lib/factory-definitions/editor-contracts";
import { factorySettingsResponseSchema } from "@/lib/factory-definitions/settings-contracts";
import {
  compiledFactoryDefinitionSchema,
  serialFactoryDefinitionSchema,
  type SerialFactoryDefinition,
} from "@/lib/factory-definitions/schema";
import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import { mcpOperationScopeId } from "@/lib/factory-mcp/manifest";
import { getSandboxProviderContract } from "@/lib/sandbox/provider-contract";
import type { Database } from "@/lib/supabase/database.types";

import { signInViaMagicLink } from "./helpers/auth";
import {
  openDropdownListbox,
  openWorkspaceFactoryPicker,
  workspaceFactoryChoices,
} from "./helpers/select";

type Admin = SupabaseClient<Database>;
const provider = "e2b";
const firstModel = "gpt-5.5";
const secondModel = "gpt-5.6";
const toolOperation = "read_release";
const probes = getSandboxProviderContract(provider).capabilityProbes;
const requiredProbes = [...new Set([...probes.required, ...probes.requiredByAgent.codex])];
const agentRevisionResponseSchema = z.object({
  revision: z.object({
    id: z.string().uuid(),
    agent_id: z.string().uuid(),
    revision_number: z.number().int().positive(),
    prompt_md: z.string(),
  }),
});
const skillRevisionResponseSchema = z.object({
  revision: z.object({
    id: z.string().uuid(),
    content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
});

function localUrl(value: string | undefined) {
  if (!value) throw new Error("Set the disposable local app and Supabase URLs.");
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Factory browser qualification requires loopback services.");
  }
  return url.origin;
}

async function checked<T>(
  operation: PromiseLike<{ data: T; error: unknown }>,
): Promise<NonNullable<T>> {
  const { data, error } = await operation;
  if (error) throw error;
  // PostgREST mutations without a select succeed with no response representation.
  return data as NonNullable<T>;
}

async function setupDraftWorkspace(admin: Admin, workspaceId: string, userId: string) {
  const repoNumber = randomInt(100_000_000, 1_000_000_000);
  const installation = await checked(
    admin
      .from("github_installations")
      .insert({
        workspace_id: workspaceId,
        installation_id: repoNumber,
        installation_url: "https://github.com/apps/factory-qualification/installations/1",
        app_id: 1,
        target_type: "Organization",
        target_name: "factory-qualification",
        permissions: { contents: "write", pull_requests: "write" },
      })
      .select("id")
      .single(),
  );
  const factory = await checked(
    admin
      .from("factories")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("is_default", true)
      .single(),
  );
  const repository = await checked(
    admin
      .from("github_repositories")
      .insert({
        workspace_id: workspaceId,
        factory_id: factory.id,
        github_installation_id: installation.id,
        repo_id: repoNumber,
        name: "fixture",
        full_name: "factory-qualification/fixture",
        private: true,
        html_url: "https://github.com/factory-qualification/fixture",
        default_branch: "main",
      })
      .select("id")
      .single(),
  );
  const connection = await checked(
    admin
      .from("workspace_e2b_sandbox_connections")
      .insert({ workspace_id: workspaceId, encrypted_api_key: "unused-local-fixture" })
      .select("connection_revision")
      .single(),
  );
  await Promise.all([
    checked(
      admin
        .from("workspace_sandbox_settings")
        .upsert({ workspace_id: workspaceId, active_provider: provider }),
    ),
    checked(
      admin.from("user_codex_credentials").insert({
        user_id: userId,
        credential_type: "codex_access_token",
        encrypted_credential: "unused-local-fixture",
      }),
    ),
    checked(
      admin
        .from("pipeline_stages")
        .update({ anyone_can_approve: true, prompt_template_md: "Review {{session.title}}." })
        .eq("workspace_id", workspaceId),
    ),
    checked(
      admin
        .from("workspace_onboarding")
        .update({
          status: "completed",
          completed_at: new Date().toISOString(),
          selected_github_repository_id: repository.id,
        })
        .eq("workspace_id", workspaceId),
    ),
  ]);
  return {
    factoryId: factory.id,
    repositoryId: repository.id,
    installationId: installation.id,
    connectionRevision: connection.connection_revision,
  };
}

async function substituteCandidateExecution({
  page,
  admin,
  workspaceId,
  factoryId,
  legacyDefault = false,
  userId,
  connectionRevision,
}: {
  page: Page;
  admin: Admin;
  workspaceId: string;
  factoryId: string;
  legacyDefault?: boolean;
  userId: string;
  connectionRevision: string;
}) {
  // Run the real reservation and receipt writes, substituting the hosted provider result.
  // The editor's eligibility, evidence reads, publish, rollback and admission stay real.
  const path = `factories/${factoryId}/definition`;
  await page.route(
    `**/api/workspaces/${workspaceId}/${legacyDefault ? `{factory-definition,${path}}` : path}/candidate-tests`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const command = candidateSmokeStartSchema.parse(route.request().postDataJSON());
      const table =
        command.target.kind === "draft"
          ? "factory_definition_drafts"
          : "factory_definition_revisions";
      const target = await checked(
        admin
          .from(table)
          .select("definition_json,canonical_digest")
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factoryId)
          .eq("id", command.target.id)
          .single(),
      );
      expect(target.canonical_digest).toBe(command.expectedDigest);
      const definition = compiledFactoryDefinitionSchema.parse(JSON.parse(target.definition_json));
      await checked(
        admin.from("sandbox_capability_checks").insert({
          workspace_id: workspaceId,
          github_repository_id: definition.repositoryId,
          sandbox_provider: provider,
          sandbox_connection_revision: connectionRevision,
          agent_provider: definition.agent.provider,
          agent_model: definition.agent.model,
          factory_definition_digest: command.expectedDigest,
          status: "success",
          capabilities: Object.fromEntries(
            requiredProbes.map((probe) => [probe, { ok: true, detail: null }]),
          ),
        }),
      );
      const reservation = await checked(
        admin.rpc("start_factory_definition_smoke_test", {
          p_workspace_id: workspaceId,
          p_factory_id: factoryId,
          p_actor_user_id: userId,
          p_expected_activation_number: command.expectedActivationNumber,
          p_target_kind: command.target.kind,
          p_target_id: command.target.id,
          p_definition_digest: command.expectedDigest,
          p_enabled_sandbox_providers: [provider],
          p_required_probes: requiredProbes,
        }),
      );
      expect(reservation.status, reservation.error_text ?? undefined).toBe("running");
      expect(
        await checked(
          admin.rpc("finish_factory_definition_smoke_test", {
            p_workspace_id: workspaceId,
            p_test_id: reservation.id,
            p_status: "passed",
            p_evidence: {
              runtimeProfile: provider,
              stageCount: definition.stages.length,
              completedStageCount: definition.stages.length,
              stages: definition.stages.map(({ id, promptTemplateMd }) => ({
                stageId: id,
                promptDigest: createHash("sha256").update(promptTemplateMd).digest("hex"),
              })),
            },
          }),
        ),
      ).toBe(true);
      const detail = new URL(`${route.request().url()}/${reservation.id}`);
      detail.search = new URLSearchParams({
        targetKind: command.target.kind,
        targetId: command.target.id,
        digest: command.expectedDigest,
      }).toString();
      const receipt = await page.request.get(detail.href);
      expect(receipt.ok()).toBe(true);
      await route.fulfill({ response: receipt, status: 202 });
    },
  );
}

async function fixtureRepository(
  admin: Admin,
  scope: {
    workspaceId: string;
    factoryId: string;
    installationId: string;
  },
  name: string,
) {
  return checked(
    admin
      .from("github_repositories")
      .insert({
        workspace_id: scope.workspaceId,
        factory_id: scope.factoryId,
        github_installation_id: scope.installationId,
        repo_id: randomInt(100_000_000, 1_000_000_000),
        name,
        full_name: `factory-qualification/${name}`,
        html_url: `https://github.com/factory-qualification/${name}`,
        private: true,
        default_branch: "main",
      })
      .select("id")
      .single(),
  );
}

async function registerTool(page: Page, api: string, slug: string) {
  const response = await page.request.post(`${api}/tools`, {
    data: {
      action: "register",
      name: slug,
      slug,
      endpoint: `https://fixture.example.test/${slug}`,
      operationNames: [toolOperation, "inspect_fixture"],
      authKind: "none",
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return z.object({ revision: z.object({ id: z.string().uuid() }) }).parse(await response.json())
    .revision.id;
}

async function setupServiceAuthority(
  admin: Admin,
  scope: {
    workspaceId: string;
    factoryId: string;
    actorId: string;
    memberId: string;
    agentId: string;
    writableId: string;
    contextId: string;
    toolId: string;
    policyId: string;
    slug: string;
  },
) {
  const actor = {
    p_workspace_id: scope.workspaceId,
    p_factory_id: scope.factoryId,
    p_actor_user_id: scope.actorId,
  };
  const principal = await checked(
    admin.rpc("create_service_principal", {
      ...actor,
      p_name: scope.slug,
      p_slug: scope.slug,
    }),
  );
  const grant = await checked(
    admin.rpc("approve_factory_execution_grant", {
      ...actor,
      p_service_principal_id: principal.id,
      p_github_repository_id: scope.writableId,
      p_read_context_repository_ids: [scope.contextId],
      p_tool_ids: [mcpOperationScopeId(scope.toolId, toolOperation)],
      p_execution_policy_revision_id: scope.policyId,
      p_budget_payer_member_id: scope.memberId,
      p_expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
      p_expected_version: 0,
    }),
  );
  const ciphertext = `unused-${scope.slug}-fixture-ciphertext`;
  const secret = await checked(
    admin
      .from("workspace_secrets")
      .insert({
        workspace_id: scope.workspaceId,
        key: `MODEL_${scope.slug.replaceAll("-", "_").toUpperCase()}`,
        encrypted_value: ciphertext,
      })
      .select("id")
      .single(),
  );
  const binding = await checked(
    admin.rpc("create_factory_secret_binding", {
      ...actor,
      p_execution_grant_id: grant.id,
      p_execution_grant_version: grant.version,
      p_factory_agent_id: scope.agentId,
      p_agent_provider: "codex",
      p_workspace_secret_id: secret.id,
    }),
  );
  return {
    principalId: principal.id,
    bindingId: binding.id,
    ciphertext,
    grant: { id: grant.id, version: grant.version },
    definition: {
      repository: scope.writableId,
      readContextRepositories: [scope.contextId],
      executionPolicy: scope.policyId,
      executionGrant: { id: grant.id, version: grant.version },
      credentialBindingId: binding.id,
      mcpBindings: [{ toolRevisionId: scope.toolId, operations: [toolOperation] }],
    } satisfies Partial<SerialFactoryDefinition>,
  };
}

async function expectForeignBindingsRejected(
  page: Page,
  api: string,
  source: SerialFactoryDefinition,
  foreign: {
    repositoryId: string;
    contextId: string;
    skillId: string;
    toolId: string;
  },
  activationNumber: number,
) {
  const preview = await page.request.post(`${api}/definition/editor`, {
    data: {
      expectedActivationNumber: activationNumber,
      expectedDraftId: null,
      source: {
        kind: "structured",
        value: {
          ...source,
          repository: foreign.repositoryId,
          readContextRepositories: [foreign.contextId],
          skills: [foreign.skillId],
          mcpBindings: [{ toolRevisionId: foreign.toolId, operations: [toolOperation] }],
        },
      },
    },
  });
  expect(preview.status()).toBe(422);
  const { diagnostics } = z
    .object({
      diagnostics: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) })),
    })
    .parse(await preview.json());
  expect(diagnostics.map(({ path }) => path[0])).toEqual(
    expect.arrayContaining(["repository", "readContextRepositories", "skills", "mcpBindings"]),
  );
}

async function editAndSave(
  page: Page,
  model: string,
  reorder: boolean,
  bindings?: Partial<Omit<SerialFactoryDefinition, "schemaVersion">>,
  beforeSave?: (source: SerialFactoryDefinition) => Promise<void>,
) {
  await page.getByRole("button", { name: "JSON source" }).click();
  const input = page.getByRole("textbox", { name: "Definition JSON" });
  const source = serialFactoryDefinitionSchema.parse(JSON.parse(await input.inputValue()));
  const stages = (reorder ? [...source.stages].reverse() : source.stages).map((stage) => ({
    ...stage,
    promptTemplateMd: `${model} ${stage.name} reviews {{session.title}}.`,
  }));
  const next = { ...source, ...bindings, agent: { ...source.agent, model }, stages };
  await beforeSave?.(next);
  await input.fill(JSON.stringify(next, null, 2));
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(
    page.getByText("Draft saved. The published definition hasn’t changed.", { exact: true }),
  ).toBeVisible();
  return stages[0]!;
}

async function startSession(page: Page, prompt: string, stageName: string) {
  await page.getByRole("button", { name: "New session" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await dialog.getByLabel("Prompt", { exact: true }).fill(prompt);
  const admission = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/sessions" &&
      response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Start session" }).click();
  const response = await admission;
  expect(response.status(), await response.text()).toBe(201);
  await expect(page).toHaveURL(/\/sessions\/\d+$/);
  await expect(page.getByRole("heading", { name: prompt, exact: true })).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading session" })).toBeHidden();
  const stages = page.getByRole("navigation", { name: "Pipeline stages" });
  await expect(
    stages.getByRole("button", { name: `${stageName}: Queued`, exact: true }),
  ).toBeVisible();
}

async function expectSessionPin(
  admin: Admin,
  workspaceId: string,
  {
    title,
    revisionId,
    activationNumber,
    model,
    stageId,
    agentId,
    promptRevisionId,
    status = "queued",
  }: {
    title: string;
    revisionId: string;
    activationNumber: number;
    model: string;
    stageId: string;
    agentId: string;
    promptRevisionId: string;
    status?: "queued" | "running";
  },
) {
  const session = await checked(
    admin
      .from("sessions")
      .select("id,execute_pinned_definition,factory_definition_revision_id,current_stage_id")
      .eq("workspace_id", workspaceId)
      .eq("title", title)
      .single(),
  );
  expect(session).toMatchObject({
    execute_pinned_definition: true,
    factory_definition_revision_id: revisionId,
    current_stage_id: stageId,
  });
  const admission = await checked(
    admin
      .from("session_factory_admission_inputs")
      .select("activation_number,definition_revision_id")
      .eq("workspace_id", workspaceId)
      .eq("session_id", session.id)
      .single(),
  );
  expect(admission).toEqual({
    activation_number: activationNumber,
    definition_revision_id: revisionId,
  });
  const run = await checked(
    admin
      .from("agent_runs")
      .select("model_provider,model_name,stage_id,status,agent_id,agent_prompt_revision_id")
      .eq("workspace_id", workspaceId)
      .eq("session_id", session.id)
      .single(),
  );
  expect(run).toMatchObject({
    model_provider: "codex",
    model_name: model,
    stage_id: stageId,
    status,
    agent_id: agentId,
    agent_prompt_revision_id: promptRevisionId,
  });
}

async function recordSkillPromptManifest(
  admin: Admin,
  workspaceId: string,
  title: string,
  skillBody: string,
  connectionRevision: string,
  service?: { bindingId: string; principalId: string },
) {
  const session = await checked(
    admin
      .from("sessions")
      .select("id,current_stage_id,current_artifact_version,creator_member_id,github_repository_id")
      .eq("workspace_id", workspaceId)
      .eq("title", title)
      .single(),
  );
  if (!session.current_stage_id || !session.github_repository_id)
    throw new Error("The qualification session has no stage or repository.");
  const [release] = await checked(admin.rpc("get_git_continuity_release_state"));
  if (!release) throw new Error("The local release control is unavailable.");
  const [enabled] = release.enabled
    ? [release]
    : await checked(
        admin.rpc("set_git_continuity_release", {
          p_enabled: true,
          p_expected_revision: release.revision,
          p_reason: "Local skill revision inspector qualification",
        }),
      );
  if (!enabled?.enabled) throw new Error("The local release control did not enable dispatch.");

  try {
    const job = await checked(
      admin
        .from("agent_jobs")
        .update({
          status: "running",
          attempt_count: 1,
          git_continuity_release_revision: enabled.revision,
        })
        .eq("workspace_id", workspaceId)
        .eq("session_id", session.id)
        .eq("status", "queued")
        .select("id")
        .single(),
    );
    const runId = await checked(
      admin.rpc("start_session_job_attempt", {
        p_job_id: job.id,
        p_attempt_count: 1,
        p_expected_stage_id: session.current_stage_id,
        p_expected_artifact_version: session.current_artifact_version,
        p_model_provider: "codex",
        p_model_name: secondModel,
        p_run_type: "code",
        p_branch_name: "wallie/local-skill-inspector",
      }),
    );
    if (!runId) throw new Error("The qualification attempt did not start.");
    await checked(
      admin
        .from("agent_runs")
        .update({ sandbox_provider: provider, sandbox_connection_revision: connectionRevision })
        .eq("id", runId)
        .eq("workspace_id", workspaceId),
    );
    const checkoutSha = "a".repeat(40);
    const [input] = await checked(
      admin.rpc("pin_session_job_git_input", {
        p_job_id: job.id,
        p_attempt_count: 1,
        p_run_id: runId,
        p_repository_id: session.github_repository_id,
        p_base_branch: "main",
        p_observed_sha: checkoutSha,
      }),
    );
    expect(input?.input_sha).toBe(checkoutSha);

    // Browser proof uses the same durable RPC as a worker. Worker transport
    // and actual prompt materialization are exercised by the continuity fixture.
    const prompt = `Synthetic prompt supplied by the local qualification worker.\n\n${skillBody}`;
    expect(
      await checked(
        admin.rpc("pin_session_attempt_manifest", {
          p_job_id: job.id,
          p_run_id: runId,
          p_attempt_count: 1,
          p_prompt_sha256: createHash("sha256").update(prompt).digest("hex"),
          p_prompt_utf8_bytes: Buffer.byteLength(prompt),
          p_renderer_version: 3,
          p_checkout_sha: checkoutSha,
          p_predecessors: [],
          p_worker_runtime: "node",
          p_agent_effort: RECOMMENDED_AGENT_EFFORT,
          ...(!service && session.creator_member_id
            ? { p_credential_owner_member_id: session.creator_member_id }
            : {}),
        }),
      ),
    ).toBe(true);
    if (service) {
      const receipts = await checked(
        admin.rpc("resolve_factory_run_credential", {
          p_workspace_id: workspaceId,
          p_job_id: job.id,
          p_run_id: runId,
          p_attempt_count: 1,
        }),
      );
      expect(
        receipts.map(({ binding_id, service_principal_id }) => ({
          bindingId: binding_id,
          principalId: service_principal_id,
        })),
      ).toEqual([service]);
    }
    return runId;
  } finally {
    if (!release.enabled) {
      await checked(
        admin.rpc("set_git_continuity_release", {
          p_enabled: false,
          p_expected_revision: enabled.revision,
          p_reason: "Restore local Git continuity release control",
        }),
      );
    }
  }
}

test("Default Pipeline cutover preserves setup, shared drafts, publication and member reads", async ({
  baseURL,
  browser,
  page,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_QUALIFICATION !== "1",
    "Requires disposable local Supabase.",
  );
  test.setTimeout(150_000);
  const app = localUrl(baseURL);
  const supabase = localUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Export the disposable local Supabase service key.");
  const admin = createClient<Database>(supabase, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const slug = `pipeline-cutover-${randomUUID().slice(0, 8)}`;
  const users: string[] = [];
  const workspaces: string[] = [];
  async function account(role: string) {
    const email = `${slug}-${role}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    const { user } = data;
    users.push(user.id);
    return { id: user.id, email };
  }

  try {
    const owner = await account("owner");
    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: owner.id,
        actor_email: owner.email,
        requested_slug: slug,
        workspace_name: "Northwind Studio",
      }),
    );
    workspaces.push(workspace.id);
    const root = `/w/${slug}`;
    const settings = `${root}/settings`;
    const workspaceApi = `/api/workspaces/${workspace.id}`;
    const workspaceSettings = `${workspaceApi}/factory-definition/settings`;
    const pipeline = await checked(
      admin
        .from("pipelines")
        .select("id,factory_id,name")
        .eq("workspace_id", workspace.id)
        .eq("is_default", true)
        .single(),
    );
    const definition = `${settings}/factory-definition?factory=${pipeline.factory_id}`;
    const definitionApi = `${workspaceApi}/factories/${pipeline.factory_id}/definition`;
    const other = await checked(
      admin.rpc("create_factory", {
        p_workspace_id: workspace.id,
        p_actor_user_id: owner.id,
        p_name: "Support factory",
        p_slug: "support",
      }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, `${root}/onboarding`, { baseURL: app, email: owner.email });

    await test.step("First-run review does not need a repository or a draft", async () => {
      await page
        .getByRole("complementary")
        .getByRole("button", { name: "Pipeline", exact: true })
        .click();
      await expect(page.getByRole("heading", { name: "Review pipeline" })).toBeVisible();
      await page.getByRole("button", { name: "Keep Plan → Build" }).click();
      await expect(page.getByRole("heading", { name: "Connect Linear (optional)" })).toBeVisible();
      const row = await checked(
        admin
          .from("workspace_onboarding")
          .select("completed_steps")
          .eq("workspace_id", workspace.id)
          .single(),
      );
      expect(row.completed_steps).toContain("pipeline");
      await page
        .getByRole("complementary")
        .getByRole("button", { name: "Pipeline Completed", exact: true })
        .click();
      await expect(page.getByRole("link", { name: "Open Default pipeline" })).toHaveAttribute(
        "href",
        `${definition}#definition-field-stages`,
      );
      await expect(page.getByRole("button", { name: "Save pipeline" })).toHaveCount(0);
    });
    await test.step("The old bookmark stays in Integrations and hands off to the Default", async () => {
      await page.goto(`${settings}?category=workspace&factory=${other.id}#pipeline`);
      const handoff = page.locator("#pipeline");
      const open = handoff.getByRole("link", { name: "Open Default pipeline" });
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get("category") === "integrations" &&
          url.searchParams.get("factory") === other.id &&
          url.hash === "#pipeline",
      );
      await expect(open).toHaveAttribute("href", `${definition}#definition-field-stages`);
      await expect(handoff.getByRole("textbox")).toHaveCount(0);
      await expect(page.locator("#delivery-policy")).toBeVisible();
      await open.click();
      const setup = page.locator("#factory-setup");
      await expect(setup.getByRole("link", { name: "Connect GitHub" })).toHaveAttribute(
        "href",
        `${settings}?category=integrations&factory=${pipeline.factory_id}#github`,
      );
      await expect(setup.getByRole("link", { name: "prepare a repository" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Restore starter stages" })).toHaveCount(0);
    });

    const build = await checked(
      admin
        .from("pipeline_stages")
        .select("id")
        .eq("pipeline_id", pipeline.id)
        .eq("slug", "build")
        .single(),
    );
    await checked(
      admin
        .from("pipeline_stages")
        .update({ archived_at: new Date().toISOString() })
        .eq("pipeline_id", pipeline.id),
    );
    await test.step("Verify setup and session recovery target the guarded live repair", async () => {
      const sessionOptions = await page.request.get(
        `${workspaceApi}/session-repositories?factoryId=${pipeline.factory_id}`,
      );
      expect(sessionOptions.status()).toBe(422);
      expect(await sessionOptions.json()).toMatchObject({
        code: "factory_pipeline_unavailable",
        setupHref: `${definition}#factory-setup`,
      });
      await page.goto(`${settings}?category=integrations#verify`);
      const review = page
        .locator("#verify")
        .getByRole("link", { name: "Open Default pipeline setup" });
      await expect(review).toHaveAttribute("href", `${definition}#factory-setup`);
      await review.click();
      await expect(page.getByRole("heading", { name: "Default pipeline setup" })).toBeVisible();
      await page
        .locator("#factory-setup")
        .screenshot({ path: info.outputPath("default-pipeline-repair.png") });
      await page.getByRole("button", { name: "Restore starter stages" }).click();
      await expect(
        page.getByText("Starter stages restored to the live default pipeline."),
      ).toBeVisible();
      const restored = await checked(
        admin.from("pipeline_stages").select("archived_at").eq("id", build.id).single(),
      );
      expect(restored.archived_at).toBeNull();
    });

    const broken = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: owner.id,
        actor_email: owner.email,
        requested_slug: `${slug}-missing`,
        workspace_name: "Missing default fixture",
      }),
    );
    workspaces.push(broken.id);
    const brokenFactory = await checked(
      admin
        .from("factories")
        .select("id")
        .eq("workspace_id", broken.id)
        .eq("is_default", true)
        .single(),
    );
    await checked(admin.from("pipelines").delete().eq("workspace_id", broken.id));
    await page.goto(
      `/w/${broken.slug}/settings/factory-definition?factory=${brokenFactory.id}#factory-setup`,
    );
    await expect(page.locator("#factory-setup")).toContainText(
      "This workspace has no default pipeline.",
    );
    await expect(page.getByRole("button", { name: "Restore starter stages" })).toHaveCount(0);

    const fixture = await setupDraftWorkspace(admin, workspace.id, owner.id);
    await substituteCandidateExecution({
      page,
      admin,
      workspaceId: workspace.id,
      factoryId: pipeline.factory_id,
      userId: owner.id,
      connectionRevision: fixture.connectionRevision,
    });
    await checked(
      admin
        .from("pipeline_stages")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", build.id),
    );
    const operator = await account("admin");
    const member = await account("member");
    const membership = await checked(
      admin
        .from("workspace_members")
        .insert([
          {
            workspace_id: workspace.id,
            user_id: operator.id,
            email: operator.email,
            kind: "human",
            role: "admin",
          },
          {
            workspace_id: workspace.id,
            user_id: member.id,
            email: member.email,
            kind: "human",
            role: "member",
          },
        ])
        .select("id,role"),
    );
    await checked(
      admin.rpc("grant_factory_membership", {
        p_workspace_id: workspace.id,
        p_factory_id: pipeline.factory_id,
        p_actor_user_id: owner.id,
        p_member_id: membership.find(({ role }) => role === "member")!.id,
        p_role: "member",
      }),
    );
    const initial = factorySettingsResponseSchema.parse(
      await (await page.request.get(workspaceSettings)).json(),
    ).snapshot!;
    const staged = await page.request.post(workspaceSettings, {
      data: {
        action: "save",
        expectedActivationNumber: 0,
        expectedDraftId: null,
        patch: {
          kind: "pipeline",
          name: "Existing Default draft",
          operatingRulesMd: "",
          stages: initial.pipeline.stages,
        },
      },
    });
    expect(staged.ok(), await staged.text()).toBe(true);
    const getSettings = async () =>
      factorySettingsResponseSchema.parse(await (await page.request.get(workspaceSettings)).json())
        .snapshot!;
    await page.goto(`${settings}?category=integrations#delivery-policy`);
    const policy = page.locator("#delivery-policy");
    await policy.getByRole("textbox", { name: /Required GitHub checks/ }).fill("fixture-verify");
    const [policySaved] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === workspaceSettings &&
          response.request().method() === "POST",
      ),
      policy.getByRole("button", { name: "Save delivery policy draft" }).click(),
    ]);
    expect(policySaved.ok(), await policySaved.text()).toBe(true);
    const previous = await getSettings();
    expect(previous.deliveryPolicy?.requiredChecks).toEqual(["fixture-verify"]);
    const adminContext = await browser.newContext({ baseURL: app });
    const memberContext = await browser.newContext({
      baseURL: app,
      viewport: { width: 390, height: 844 },
    });
    try {
      const adminPage = await adminContext.newPage();
      await signInViaMagicLink(adminPage, `${settings}?category=integrations#pipeline`, {
        baseURL: app,
        email: operator.email,
      });
      const adminLink = adminPage
        .locator("#pipeline")
        .getByRole("link", { name: "Open Default pipeline" });
      await expect(adminLink).toHaveAttribute("href", `${definition}#definition-field-stages`);
      await adminLink.click();
      await expect(adminPage.getByRole("textbox", { name: "Pipeline name" })).toHaveValue(
        "Existing Default draft",
      );

      const memberPage = await memberContext.newPage();
      await signInViaMagicLink(memberPage, `${settings}?category=integrations#pipeline`, {
        baseURL: app,
        email: member.email,
      });
      const readView = memberPage.locator("#pipeline");
      await expect(readView).toHaveCount(1);
      await expect(readView).toContainText("Live workspace pipeline");
      await expect(readView).not.toContainText("Existing Default draft");
      await expect(readView.getByRole("link")).toHaveCount(0);
      expect((await memberPage.request.get(`${definitionApi}/editor`)).status()).toBe(403);
      expect(
        (
          await memberPage.request.post(`${definitionApi}/setup`, {
            data: {
              action: "repair-default-pipeline",
              pipelineId: pipeline.id,
              expectedActivationNumber: 0,
              expectedDraftId: previous.draft!.id,
            },
          })
        ).status(),
      ).toBe(403);

      await page.goto(`${definition}#definition-field-stages`);
      const name = page.getByRole("textbox", { name: "Pipeline name" });
      await expect(name).toHaveValue("Existing Default draft");
      await name.fill("");
      await page.getByRole("button", { name: "Validate and preview" }).click();
      await page.getByRole("link", { name: "Pipeline name", exact: true }).click();
      await expect(name).toBeFocused();
      await name.fill("Release pipeline candidate");
      const archive = page.getByText("Archived stages (1)", { exact: true });
      await archive.click();
      await archive
        .locator("..")
        .screenshot({ path: info.outputPath("default-pipeline-archive.png") });
      await page.getByRole("button", { name: "Restore Build to draft" }).click();
      const buildRow = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: "2. Build", exact: true }) })
        .first();
      await expect(buildRow.getByRole("heading")).toBeFocused();
      await buildRow.getByText("Template variables", { exact: true }).click();
      await expect(
        buildRow.getByText("{{artifact.previousStages.plan}}", { exact: true }),
      ).toBeVisible();
      await page.locator('section[aria-labelledby="definition-field-stages"]').screenshot({
        path: info.outputPath("default-pipeline-authoring.png"),
        animations: "disabled",
      });
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(
        page.getByText("Draft saved. The published definition hasn’t changed."),
      ).toBeVisible();
      const saved = await getSettings();
      expect(saved.draft?.id).not.toBe(previous.draft?.id);
      expect(saved.pipeline.id).toBe(pipeline.id);
      expect(saved.pipeline.stages.map(({ id }) => id)).toContain(build.id);
      expect(saved.pipeline.archivedStages).toHaveLength(0);
      expect(saved.deliveryPolicy?.requiredChecks).toEqual(["fixture-verify"]);
      expect(saved.published).toBeNull();
      const liveName = async () =>
        (await checked(admin.from("pipelines").select("name").eq("id", pipeline.id).single())).name;
      expect(await liveName()).toBe(pipeline.name);
      const adminName = adminPage.getByRole("textbox", { name: "Pipeline name" });
      await adminPage.reload();
      await expect(adminName).toHaveValue("Release pipeline candidate");

      const review = page.getByRole("button", { name: "Review publication" });
      const testDraft = page
        .getByRole("region", { name: "Draft configuration tests" })
        .getByRole("button", { name: "Run configuration test" });
      await expect(review).toBeDisabled();
      await testDraft.click();
      await expect(review).toBeEnabled();

      await name.fill("Release pipeline");
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(
        page.getByText("Draft saved. The published definition hasn’t changed."),
      ).toBeVisible();
      const renamed = await getSettings();
      expect(renamed.draft?.digest).toBe(saved.draft?.digest);
      expect(renamed.draft?.id).not.toBe(saved.draft?.id);

      await test.step("An edit to a conflicting rename requires a fresh choice", async () => {
        await adminName.fill("Stale name");
        await adminPage.getByRole("button", { name: "Save draft", exact: true }).click();
        await adminPage.getByRole("button", { name: "Load latest for review" }).click();
        const draftReview = adminPage.getByRole("region", { name: "Review draft changes" });
        const renameConflict = draftReview.getByRole("group", { name: "Pipeline and workflow" });
        const keepLatest = renameConflict.getByRole("radio", { name: "Keep latest" });
        const applyChoices = draftReview.getByRole("button", { name: "Apply choices to editor" });
        await expect(keepLatest).toBeVisible();
        await keepLatest.check();
        await expect(applyChoices).toBeEnabled();
        await adminName.fill("Revised local name");
        await expect(renameConflict).toContainText("Revised local name");
        await expect(keepLatest).not.toBeChecked();
        await expect(applyChoices).toBeDisabled();
        await draftReview.screenshot({
          path: info.outputPath("default-pipeline-rename-conflict.png"),
        });
        await renameConflict.getByRole("radio", { name: "Keep mine" }).check();
        await applyChoices.click();
        await expect(adminName).toHaveValue("Revised local name");
      });

      await expect(review).toBeDisabled();
      const untested = await page.request.post(`${definitionApi}/settings`, {
        data: {
          action: "publish",
          expectedActivationNumber: 0,
          draftId: renamed.draft?.id,
        },
      });
      expect(untested.status()).toBe(422);
      await testDraft.click();
      await expect(review).toBeEnabled();
      await review.click();
      await page
        .getByRole("alertdialog", { name: "Publish this draft?" })
        .getByRole("button", { name: "Publish draft", exact: true })
        .click();
      await expect(page.getByText("Draft published for new sessions.")).toBeVisible();
      expect(await liveName()).toBe("Release pipeline");
      expect(
        (
          await checked(
            admin.from("pipeline_stages").select("archived_at").eq("id", build.id).single(),
          )
        ).archived_at,
      ).not.toBeNull();

      await name.fill("Private draft pipeline");
      await page.getByRole("textbox", { name: "Stage name" }).first().fill("Private draft stage");
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(
        page.getByText("Draft saved. The published definition hasn’t changed."),
      ).toBeVisible();
      await memberPage.reload();
      await expect(readView).toHaveCount(1);
      await expect(readView).toContainText("Published pipeline");
      await expect(readView).toContainText("Release pipeline");
      await expect(readView).toContainText("2. Build");
      await expect(readView).not.toContainText("Private draft");
      await expect(readView.getByRole("textbox")).toHaveCount(0);
      await readView.screenshot({ path: info.outputPath("default-pipeline-member.png") });
    } finally {
      await Promise.all([adminContext.close(), memberContext.close()]);
    }

    await test.step("A fresh non-default factory provisions its own serial pipeline", async () => {
      await fixtureRepository(admin, { workspaceId: workspace.id, ...fixture }, "assignable");
      const otherApi = `${workspaceApi}/factories/${other.id}/definition`;
      await page.goto(`${settings}/factory-definition?factory=${other.id}#factory-setup`);
      const setup = page.locator("#factory-setup").locator("..");
      const repository = setup.getByRole("combobox", { name: "Connected repository" });
      await expect(
        repository.getByRole("option", { name: "factory-qualification/assignable" }),
      ).toBeAttached();
      await repository.selectOption({ label: "factory-qualification/assignable" });
      await setup.getByRole("button", { name: "Assign repository", exact: true }).click();
      await setup.getByRole("button", { name: "Create pipeline", exact: true }).click();
      await page.getByRole("button", { name: "Add stage", exact: true }).click();
      await page.getByRole("textbox", { name: "Stage prompt" }).fill("Review {{session.title}}.");
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(
        page.getByText("Draft saved. The published definition hasn’t changed."),
      ).toBeVisible();
      const state = factoryEditorSnapshotResponseSchema.parse(
        await (await page.request.get(`${otherApi}/editor`)).json(),
      ).snapshot;
      expect(state.draft?.bundle.pipelineId).not.toBe(pipeline.id);
      expect(state.draft?.bundle.stages.map(({ name }) => name)).toEqual(["Stage 1"]);
    });
  } finally {
    for (const workspaceId of workspaces)
      await checked(admin.from("workspaces").delete().eq("id", workspaceId));
    for (const userId of users) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
    }
  }
});

test("Default controls hand off the exact scope, writer and saved candidate", async ({
  baseURL,
  browser,
  page,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_QUALIFICATION !== "1",
    "Requires disposable local Supabase.",
  );
  test.setTimeout(150_000);
  const app = localUrl(baseURL);
  const supabase = localUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key || process.env.WALLIE_WORKER_WAKE_URL || process.env.OPENROUTER_API_KEY)
    throw new Error("Use disposable Supabase without external worker wake or title generation.");
  const admin = createClient<Database>(supabase, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const slug = `default-controls-${randomUUID().slice(0, 8)}`;
  const users: string[] = [];
  let workspaceId: string | undefined;
  async function account(role: string) {
    const email = `${slug}-${role}@example.test`;
    const result = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (result.error) throw result.error;
    users.push(result.data.user.id);
    return { id: result.data.user.id, email };
  }

  try {
    const owner = await account("owner");
    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: owner.id,
        actor_email: owner.email,
        requested_slug: slug,
        workspace_name: "Northwind Studio",
      }),
    );
    workspaceId = workspace.id;
    const fixture = await setupDraftWorkspace(admin, workspace.id, owner.id);
    const other = await checked(
      admin.rpc("create_factory", {
        p_workspace_id: workspace.id,
        p_actor_user_id: owner.id,
        p_name: "Support factory",
        p_slug: "support",
      }),
    );
    const foreignRepository = await fixtureRepository(
      admin,
      {
        workspaceId: workspace.id,
        factoryId: other.id,
        installationId: fixture.installationId,
      },
      "support",
    );
    const settingsPath = `/w/${slug}/settings`;
    const connectorsScope = `${settingsPath}?factory=${other.id}`;
    const definitionPath = `${settingsPath}/factory-definition?factory=${fixture.factoryId}`;
    const workspaceApi = `/api/workspaces/${workspace.id}`;
    const settingsApi = `${workspaceApi}/factory-definition/settings`;
    const definitionApi = `${workspaceApi}/factories/${fixture.factoryId}/definition`;
    const workspaceProbeApi = `${workspaceApi}/sandbox-capability-check`;
    const factoryProbeApi = `${definitionApi}/capability-check`;
    const verify = page.locator("#verify");
    const status = page.locator("#factory-configuration");
    const runProbe = page.getByRole("button", { name: "Run sandbox check", exact: true });
    const capability = page.locator("#capability-check");
    const reviewLink = status.getByRole("link", { name: "Review and test saved draft" });
    const review = page.getByRole("button", { name: "Review publication" });
    const probeLink = verify.getByRole("link", { name: "Open Factory sandbox check" });
    const getSettings = async () => {
      const result = await page.request.get(settingsApi);
      expect(result.ok(), await result.text()).toBe(true);
      return factorySettingsResponseSchema.parse(await result.json()).snapshot!;
    };
    const readEditor = async () => {
      const result = await page.request.get(`${definitionApi}/editor`);
      expect(result.ok(), await result.text()).toBe(true);
      return factoryEditorSnapshotResponseSchema.parse(await result.json()).snapshot;
    };
    const seedReceipt = async ({
      revision,
      digest,
      model = getRecommendedAgentModel("codex"),
    }: {
      revision: string;
      digest?: string;
      model?: string;
    }) =>
      checked(
        admin.from("sandbox_capability_checks").insert({
          workspace_id: workspace.id,
          github_repository_id: fixture.repositoryId,
          sandbox_provider: provider,
          sandbox_connection_revision: revision,
          agent_provider: "codex",
          agent_model: model,
          factory_definition_digest: digest ?? null,
          status: "success",
          capabilities: Object.fromEntries(
            requiredProbes.map((probe) => [probe, { ok: true, detail: null }]),
          ),
        }),
      );
    let connectionRevision = fixture.connectionRevision;
    const probeWrites: Array<{ path: string; body: unknown }> = [];
    const testStarts: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.endsWith("/candidate-tests")) testStarts.push(path);
    });
    await page.route(
      (url) =>
        url.pathname === workspaceProbeApi ||
        (url.pathname.startsWith(workspaceApi) && url.pathname.endsWith("/capability-check")),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        // Substitute hosted execution. Persist the fixture receipt and read it through the real GET.
        const path = new URL(route.request().url()).pathname;
        const body = route.request().postDataJSON() as {
          repositoryId: string;
          target?: { kind: "draft" | "revision"; id: string };
        };
        probeWrites.push({ path, body });
        expect(body.repositoryId).toBe(fixture.repositoryId);
        const query = new URLSearchParams({ repositoryId: body.repositoryId });
        let digest: string | undefined;
        let model: string | undefined;
        if (body.target) {
          expect(path).toBe(factoryProbeApi);
          const { kind, id } = body.target;
          query.set(kind === "draft" ? "draftId" : "revisionId", id);
          const row = await checked(
            admin
              .from(kind === "draft" ? "factory_definition_drafts" : "factory_definition_revisions")
              .select("canonical_digest,definition_json")
              .eq("id", id)
              .eq("factory_id", fixture.factoryId)
              .single(),
          );
          digest = row.canonical_digest;
          model = compiledFactoryDefinitionSchema.parse(JSON.parse(row.definition_json)).agent
            .model;
        }
        await seedReceipt({ revision: connectionRevision, digest, model });
        const result = await page.request.get(`${path}?${query}`);
        expect(result.ok(), await result.text()).toBe(true);
        await route.fulfill({ response: result, status: 202 });
      },
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, connectorsScope, { baseURL: app, email: owner.email });

    await test.step("No saved target leaves the workspace-only probe and old Verify anchor intact", async () => {
      await page.goto(`${connectorsScope}&category=workspace#cloud-execution`);
      await expect(page).toHaveURL(
        (url) => url.hash === "#verify" && url.searchParams.get("factory") === other.id,
      );
      await expect(page.getByRole("heading", { name: "Verify setup", exact: true })).toBeFocused();
      await expect(verify.getByRole("heading", { name: "Workspace readiness" })).toBeVisible();
      await expect(probeLink).toHaveCount(0);
      await expect(runProbe).toBeEnabled();
      await runProbe.click();
      await expect(
        verify.getByText("Latest check for factory-qualification/fixture"),
      ).toBeVisible();
      expect(probeWrites).toEqual([
        { path: workspaceProbeApi, body: { repositoryId: fixture.repositoryId } },
      ]);
    });

    let savedDraft: NonNullable<Awaited<ReturnType<typeof readEditor>>["draft"]>;
    await test.step("Runtime from the sibling connector scope opens Default and replaces a disabled provider", async () => {
      await page.goto(definitionPath);
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(
        page.getByText("Draft saved. The published definition hasn’t changed."),
      ).toBeVisible();
      const initial = await readEditor();
      expect(initial.sandboxProviders?.map(({ provider }) => provider)).not.toContain("daytona");
      const stored = serializeFactoryDefinition({
        ...initial.draft!.bundle,
        sandboxProvider: "daytona",
      });
      await checked(
        admin.rpc("save_settings_factory_definition_draft", {
          p_workspace_id: workspace.id,
          p_factory_id: fixture.factoryId,
          p_actor_user_id: owner.id,
          p_expected_activation_number: 0,
          p_expected_draft_id: initial.draft!.id,
          p_canonical_digest: stored.canonicalDigest,
          p_definition_json: stored.definitionJson,
          p_settings_metadata: {},
        }),
      );
      await checked(
        admin
          .from("workspace_sandbox_settings")
          .update({ active_provider: "vercel" })
          .eq("workspace_id", workspace.id),
      );
      const liveProvider = () =>
        checked(
          admin
            .from("workspace_sandbox_settings")
            .select("active_provider,revision")
            .eq("workspace_id", workspace.id)
            .single(),
        );
      const before = await liveProvider();
      await page.goto(`${connectorsScope}#coding-agent`);
      const runtime = page.locator("#runtime");
      const link = runtime.getByRole("link", { name: "Open Default runtime" });
      await expect(
        page
          .locator("#connector-resources")
          .getByRole("combobox", { name: "Factory", exact: true }),
      ).toHaveText("Support factory");
      await expect(runtime.getByRole("textbox", { name: "Model" })).toBeVisible();
      await expect(runtime.getByRole("combobox", { name: "Sandbox provider" })).toHaveCount(0);
      await expect(link).toHaveAttribute("href", `${definitionPath}#definition-runtime`);
      await link.press("Enter");
      await expect(page.getByRole("heading", { name: "Runtime", exact: true })).toBeFocused();
      const advanced = page.locator("#definition-advanced");
      await expect(advanced).toHaveAttribute("open", "");
      const picker = page.getByRole("combobox", { name: "Sandbox provider", exact: true });
      await expect(picker).toHaveText("Daytona (unavailable)");
      const back = advanced.getByRole("link", { name: "Sandbox connections" });
      await expect(back).toHaveAttribute("href", `${settingsPath}#sandbox`);
      await back.press("Enter");
      await expect(
        page.getByRole("heading", { name: "Sandbox connections", exact: true }),
      ).toBeFocused();
      await page.goto(`${definitionPath}#definition-runtime`);
      await expect(picker).toHaveText("Daytona (unavailable)");
      await page
        .getByRole("heading", { name: "Runtime", exact: true })
        .locator("..")
        .screenshot({ path: info.outputPath("default-runtime-recovery.png") });
      const listbox = await openDropdownListbox(picker);
      await expect(listbox.getByRole("option", { name: "Daytona (unavailable)" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(listbox.getByRole("option", { name: "Vercel Sandbox" })).toBeVisible();
      await listbox.getByRole("option", { name: "E2B", exact: true }).click();
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(
        page.getByText("Draft saved. The published definition hasn’t changed."),
      ).toBeVisible();
      savedDraft = (await readEditor()).draft!;
      expect(savedDraft.bundle.sandboxProvider).toBe("e2b");
      expect(await liveProvider()).toEqual(before);
      const drafts = await checked(
        admin
          .from("factory_definition_drafts")
          .select("factory_id")
          .eq("workspace_id", workspace.id),
      );
      expect(drafts).toEqual(Array(3).fill({ factory_id: fixture.factoryId }));
    });

    let draftProbeHref: string;
    await test.step("Verify links the displayed draft and its writer, and a replacement makes its receipt stale", async () => {
      await seedReceipt({
        revision: connectionRevision,
        digest: savedDraft.digest,
        model: savedDraft.bundle.agent.model,
      });
      await page.goto(`${connectorsScope}#verify`);
      await expect(verify.getByRole("heading", { name: "Workspace readiness" })).toBeVisible();
      await expect(probeLink).toHaveAttribute(
        "href",
        `${definitionPath}&draft=${savedDraft.id}&capabilityRepository=${fixture.repositoryId}#capability-check`,
      );
      draftProbeHref = (await probeLink.getAttribute("href"))!;
      await expect(verify.getByRole("button", { name: "Run sandbox check" })).toHaveCount(0);
      connectionRevision = (
        await checked(
          admin
            .from("workspace_e2b_sandbox_connections")
            .update({
              encrypted_api_key: "unused-replaced-local-fixture",
              connection_revision: randomUUID(),
            })
            .eq("workspace_id", workspace.id)
            .select("connection_revision")
            .single(),
        )
      ).connection_revision;
      expect(connectionRevision).not.toBe(fixture.connectionRevision);
      await probeLink.press("Enter");
      await expect(capability).toBeFocused();
      await expect(capability).toContainText("factory-qualification/fixture");
      await expect(capability).toContainText("This result doesn’t verify the selected setup.");
      expect(probeWrites).toHaveLength(1);
      expect(testStarts).toEqual([]);
      await capability.screenshot({ path: info.outputPath("default-probe-stale.png") });
      await runProbe.click();
      await expect(
        capability.getByText("Latest check for factory-qualification/fixture"),
      ).toBeVisible();
      expect(probeWrites[1]).toEqual({
        path: factoryProbeApi,
        body: { target: { kind: "draft", id: savedDraft.id }, repositoryId: fixture.repositoryId },
      });
      await page.goto(draftProbeHref.replace(fixture.repositoryId, foreignRepository.id));
      await expect(capability).toContainText("This writer repository is unavailable");
      await expect(runProbe).toBeDisabled();
    });

    await substituteCandidateExecution({
      page,
      admin,
      workspaceId: workspace.id,
      factoryId: fixture.factoryId,
      userId: owner.id,
      connectionRevision,
    });
    await test.step("Settings-authored policies are reviewed and tested on one draft before publication", async () => {
      await page.goto(`${connectorsScope}#delivery-policy`);
      const delivery = page.locator("#delivery-policy");
      await expect(status.getByRole("button", { name: "Publish draft", exact: true })).toHaveCount(
        0,
      );
      await delivery
        .getByRole("textbox", { name: /Required GitHub checks/ })
        .fill("fixture-policy-check");
      await expect(reviewLink).toHaveCount(0);
      const [deliverySaved] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === settingsApi &&
            response.request().method() === "POST",
        ),
        delivery.getByRole("button", { name: "Save delivery policy draft" }).click(),
      ]);
      expect(deliverySaved.ok(), await deliverySaved.text()).toBe(true);
      await expect(reviewLink).toBeVisible();
      const olderReview = (await reviewLink.getAttribute("href"))!;
      const execution = page.getByRole("form", { name: "Execution policy" });
      await execution.getByRole("spinbutton", { name: /Maximum repair attempts/ }).fill("7");
      await expect(reviewLink).toHaveCount(0);
      await execution.getByRole("button", { name: "Save to draft" }).click();
      await expect(reviewLink).toBeVisible();
      const candidate = await getSettings();
      const exactDraft = candidate.draft!;
      const currentReview = `${definitionPath}&draft=${exactDraft.id}&reviewActivation=0#candidate-tests`;
      await expect(reviewLink).toHaveAttribute("href", currentReview);
      await expect(
        delivery.getByRole("link", { name: "Review and test saved draft" }),
      ).toHaveAttribute("href", currentReview);
      await expect(
        page.locator("#runtime").getByRole("link", { name: "Review and test saved draft" }),
      ).toHaveAttribute("href", currentReview);
      await status.screenshot({ path: info.outputPath("default-settings-review-link.png") });
      await reviewLink.press("Enter");
      await expect(page.locator("#candidate-tests")).toBeFocused();
      await expect(review).toBeDisabled();
      expect(testStarts).toEqual([]);
      await page.getByRole("link", { name: "Review saved draft changes" }).press("Enter");
      await page.getByText(/Compare saved draft/).click();
      const comparison = page.locator("#publish-review");
      const policies = comparison.getByRole("region", { name: "Staged policy requirements" });
      await expect(
        policies.getByRole("heading", { name: "Staged execution policy" }),
      ).toBeVisible();
      await expect(policies.getByText("7", { exact: true })).toBeVisible();
      await expect(policies.getByText("fixture-policy-check", { exact: true })).toBeVisible();
      await expect(comparison.getByText("Staged for this draft", { exact: true })).toHaveCount(2);
      await policies.screenshot({ path: info.outputPath("default-policy-review.png") });
      await page.goto(olderReview);
      await expect(page.locator("#candidate-tests")).toContainText(
        "The linked draft is no longer current",
      );
      await expect(review).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Run configuration test" })).toHaveCount(0);
      const publish = (draftId: string, expectedActivationNumber: number) =>
        page.request.post(`${definitionApi}/settings`, {
          data: { action: "publish", draftId, expectedActivationNumber },
        });
      expect(
        (await publish(new URL(olderReview, app).searchParams.get("draft")!, 0)).status(),
      ).toBe(409);
      expect((await publish(exactDraft.id, 0)).status()).toBe(422);

      await page.goto(draftProbeHref);
      await expect(capability).toContainText(savedDraft.digest.slice(0, 12));
      await expect(
        capability.getByText("Latest check for factory-qualification/fixture"),
      ).toBeVisible();
      await page.goto(currentReview);
      await page.getByRole("button", { name: "Run configuration test" }).click();
      await expect(review).toBeEnabled();
      expect(testStarts).toEqual([`${definitionApi}/candidate-tests`]);
      await review.click();
      await page
        .getByRole("alertdialog", { name: "Publish this draft?" })
        .getByRole("button", { name: "Publish draft", exact: true })
        .click();
      await expect(page.getByText("Draft published for new sessions.")).toBeVisible();
      const publishedState = await getSettings();
      expect(publishedState.activationNumber).toBe(1);
      expect(publishedState.published?.digest).toBe(exactDraft.digest);
      expect(publishedState.executionPolicy?.maxRepairAttempts).toBe(7);
      expect(publishedState.deliveryPolicy?.requiredChecks).toEqual(["fixture-policy-check"]);
      const effective = (await readEditor()).published!.bundle;
      const [executionRevision, deliveryRevision] = await Promise.all([
        checked(
          admin
            .from("execution_policy_revisions")
            .select("requirements")
            .eq("id", effective.executionPolicyRevisionId!)
            .single(),
        ),
        checked(
          admin
            .from("delivery_policy_revisions")
            .select("requirements")
            .eq("id", effective.deliveryPolicyRevisionId!)
            .single(),
        ),
      ]);
      expect(executionRevision.requirements).toMatchObject({ maxRepairAttempts: 7 });
      expect(deliveryRevision.requirements).toMatchObject({
        requiredChecks: ["fixture-policy-check"],
      });
      expect((await publish(exactDraft.id, 0)).status()).toBe(409);
    });

    await test.step("A published-only link stays on the revision and members do not receive restricted links", async () => {
      const publishedState = await getSettings();
      await page.goto(`${connectorsScope}#verify`);
      const publishedHref = `${definitionPath}&revision=${publishedState.published!.id}&capabilityRepository=${fixture.repositoryId}#capability-check`;
      await expect(probeLink).toHaveAttribute("href", publishedHref);
      const save = await page.request.post(settingsApi, {
        data: {
          action: "save",
          expectedActivationNumber: publishedState.activationNumber,
          expectedDraftId: null,
          patch: {
            kind: "execution-policy",
            requirements: { ...publishedState.executionPolicy, maxRepairAttempts: 8 },
          },
        },
      });
      expect(save.ok(), await save.text()).toBe(true);
      await probeLink.press("Enter");
      await expect(capability).toBeFocused();
      await expect(capability).toContainText(
        `selected revision · ${publishedState.published!.digest.slice(0, 12)}`,
      );
      expect(probeWrites).toHaveLength(2);
      const member = await account("member");
      await checked(
        admin.from("workspace_members").insert({
          workspace_id: workspace.id,
          user_id: member.id,
          email: member.email,
          kind: "human",
          role: "member",
        }),
      );
      const context = await browser.newContext({
        baseURL: app,
        viewport: { width: 390, height: 844 },
      });
      try {
        const memberPage = await context.newPage();
        await signInViaMagicLink(memberPage, `${settingsPath}#factory-configuration`, {
          baseURL: app,
          email: member.email,
        });
        const card = memberPage.locator("#factory-configuration");
        await expect(card).toContainText("Published #1");
        await expect(card).not.toContainText("Draft");
        await expect(card.getByRole("button", { name: "Reload configuration" })).toBeEnabled();
        await expect(
          memberPage.locator("#verify").getByRole("heading", { name: "Workspace readiness" }),
        ).toBeVisible();
        await expect(
          memberPage.getByRole("link", {
            name: /Open Default runtime|Open Factory sandbox check|Review and test saved draft/,
          }),
        ).toHaveCount(0);
        expect((await memberPage.request.get(`${definitionApi}/editor`)).status()).toBe(403);
        expect(
          (
            await memberPage.request.get(
              `${factoryProbeApi}?revisionId=${publishedState.published!.id}&repositoryId=${fixture.repositoryId}`,
            )
          ).status(),
        ).toBe(403);
      } finally {
        await context.close();
      }
    });
  } finally {
    if (workspaceId) await checked(admin.from("workspaces").delete().eq("id", workspaceId));
    for (const id of users) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) throw error;
    }
  }
});

test("qualifies definition edit, test, publish, run admission and rollback", async ({
  browser,
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    process.env.WALLIE_FACTORY_QUALIFICATION !== "1",
    "Requires a disposable local Supabase stack.",
  );
  test.setTimeout(150_000);
  const app = localUrl(baseURL);
  const supabase = localUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Export the disposable local Supabase keys.");
  }
  if (process.env.WALLIE_WORKER_WAKE_URL || process.env.OPENROUTER_API_KEY) {
    throw new Error("Disable external worker wake and title generation for this fixture.");
  }
  const admin = createClient<Database>(supabase, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const slug = `factory-qualification-${randomUUID().slice(0, 8)}`;
  const email = `${slug}@example.test`;
  const readerEmail = `${slug}-reader@example.test`;
  const account = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (account.error) throw account.error;
  const user = account.data.user;
  let workspaceId: string | undefined;
  let readerId: string | undefined;
  try {
    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: user.id,
        actor_email: email,
        requested_slug: slug,
        workspace_name: "Factory qualification",
      }),
    );
    workspaceId = workspace.id;
    const fixture = await setupDraftWorkspace(admin, workspace.id, user.id);
    const { connectionRevision } = fixture;
    const factory = { id: fixture.factoryId };
    await substituteCandidateExecution({
      page,
      admin,
      workspaceId: workspace.id,
      factoryId: factory.id,
      legacyDefault: true,
      userId: user.id,
      connectionRevision,
    });
    const editor = `/w/${workspace.slug}/settings/factory-definition?factory=${factory.id}`;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, editor, { baseURL: app, email });
    const factoryApi = `/api/workspaces/${workspace.id}/factories/${factory.id}`;
    const agentsPath = `${factoryApi}/agents`;
    const skillName = "Check release evidence";
    const skillBody = "Check the release notes against retained validation evidence.";
    const createSkill = await page.request.post(
      `/api/workspaces/${workspace.id}/factories/${factory.id}/skills`,
      { data: { name: skillName, slug: "check-release-evidence", contentMd: skillBody } },
    );
    expect(createSkill.status(), await createSkill.text()).toBe(201);
    const skillRevision = skillRevisionResponseSchema.parse(await createSkill.json()).revision;
    await page.getByRole("link", { name: "Agents", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "New agent", exact: true }).click();
    await page.getByLabel("Agent name", { exact: true }).fill("Implementation reviewer");
    await page.getByText("Advanced", { exact: true }).click();
    await page.getByLabel("Identifier", { exact: true }).fill("implementation-reviewer");
    const agentPrompt = page.getByRole("textbox", { name: "Implementation prompt", exact: true });
    await agentPrompt.fill("Review the assigned stage. {{session.prompt}} stays literal.");
    const [createAgent] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === `${app}${agentsPath}` && response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Create agent", exact: true }).click(),
    ]);
    expect(createAgent.status(), await createAgent.text()).toBe(201);
    const firstAgentPrompt = agentRevisionResponseSchema.parse(await createAgent.json()).revision;
    const agentPage = `/w/${workspace.slug}/agents/${firstAgentPrompt.agent_id}?factory=${factory.id}`;
    await expect(
      page.getByRole("heading", { name: "Prompt revision 1", exact: true }),
    ).toBeVisible();
    await expect(page.locator("pre")).toContainText(firstAgentPrompt.prompt_md);
    await page
      .getByRole("link", { name: "Select this prompt in Runtime & Releases", exact: true })
      .click();
    const promptInput = page.getByRole("combobox", {
      name: "Implementation agent prompt revision",
    });
    await expect(promptInput).toContainText("Implementation reviewer · Revision 1");
    const skillPicker = page.getByRole("combobox", { name: "Add a skill revision", exact: true });
    const skillListbox = await openDropdownListbox(skillPicker);
    const skillOption = skillListbox.getByRole("option", { name: `${skillName} · Revision 1` });
    await expect(skillOption).toHaveCount(1);
    await expect(skillOption).toHaveAttribute("data-value", skillRevision.id);
    await skillOption.click();
    await expect(page.getByRole("list", { name: "Skills", exact: true })).toContainText(
      `${skillName} · Revision 1`,
    );
    await page.getByRole("button", { name: "Validate and preview", exact: true }).click();
    await expect(
      page.getByText("Validation passed. No changes were saved.", { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .locator("#semantic-diff")
        .getByText(/Implementation reviewer · Revision 1/)
        .first(),
    ).toBeVisible();
    const capabilityPath = `/api/workspaces/${workspace.id}/factories/${factory.id}/definition/capability-check`;
    const [capabilityRead] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === capabilityPath && url.searchParams.has("draftId");
      }),
      page.getByRole("button", { name: "Save draft" }).click(),
    ]);
    expect(capabilityRead.ok()).toBe(true);
    await expect(
      page.getByText("Draft saved. The published definition hasn’t changed.", { exact: true }),
    ).toBeVisible();
    await expect(promptInput).toContainText("Implementation reviewer · Revision 1");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: testInfo.outputPath("01-agent-prompt-binding-desktop-light.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath("02-agent-prompt-binding-mobile-dark.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Switch to light mode", exact: true }).click();
    const publish = page.getByRole("button", { name: "Review publication" });
    const draftTests = page.getByRole("region", { name: "Draft configuration tests" });
    const firstStage = await editAndSave(page, firstModel, false);
    await expect(publish).toBeDisabled();
    await draftTests.getByRole("button", { name: "Run configuration test" }).click();
    await expect(publish).toBeEnabled();
    await publish.click();
    await page
      .getByRole("alertdialog", { name: "Publish this draft?" })
      .getByRole("button", { name: "Publish draft", exact: true })
      .click();
    await expect(page.getByText("Draft published for new sessions.")).toBeVisible();
    const activation = (number: number) =>
      checked(
        admin
          .from("factory_definition_activations")
          .select("revision_id")
          .eq("workspace_id", workspace.id)
          .eq("factory_id", factory.id)
          .eq("activation_number", number)
          .single(),
      );
    const original = (await activation(1)).revision_id;

    const owner = await checked(
      admin
        .from("workspace_members")
        .update({ full_name: "Qualification Owner" })
        .select("id")
        .eq("workspace_id", workspace.id)
        .eq("user_id", user.id)
        .single(),
    );
    const policy = await checked(
      admin.rpc("save_execution_policy", {
        p_workspace_id: workspace.id,
        p_actor_user_id: user.id,
        p_expected_revision: 0,
        p_requirements: {
          version: 1,
          maxRepairAttempts: 2,
          maxExecutionMs: 30_000,
          maxTotalTokens: 1000,
          maxCostUsd: 1,
        },
      }),
    );
    const sibling = await checked(
      admin.rpc("create_factory", {
        p_workspace_id: workspace.id,
        p_actor_user_id: user.id,
        p_name: "Private research",
        p_slug: "private-research",
      }),
    );
    const siblingApi = `/api/workspaces/${workspace.id}/factories/${sibling.id}`;
    const siblingScope = {
      workspaceId: workspace.id,
      factoryId: sibling.id,
      installationId: fixture.installationId,
    };
    const [context, siblingRepository, siblingContext, toolId, siblingToolId] = await Promise.all([
      fixtureRepository(admin, { workspaceId: workspace.id, ...fixture }, "release-context"),
      fixtureRepository(admin, siblingScope, "research-private"),
      fixtureRepository(admin, siblingScope, "research-context"),
      registerTool(page, factoryApi, "release-evidence"),
      registerTool(page, siblingApi, "research-tool"),
    ]);
    const siblingPipeline = await checked(
      admin
        .from("pipelines")
        .insert({
          workspace_id: workspace.id,
          factory_id: sibling.id,
          name: "Private research pipeline",
        })
        .select("id")
        .single(),
    );
    await checked(
      admin.from("pipeline_stages").insert({
        workspace_id: workspace.id,
        pipeline_id: siblingPipeline.id,
        name: "Research",
        slug: "research",
        position: 1,
        anyone_can_approve: true,
        prompt_template_md: "Review research scope.",
      }),
    );
    const siblingSkillResponse = await page.request.post(`${siblingApi}/skills`, {
      data: {
        name: "Private research skill",
        slug: "private-research-skill",
        contentMd: "Review private research evidence.",
      },
    });
    expect(siblingSkillResponse.status()).toBe(201);
    const siblingSkill = skillRevisionResponseSchema.parse(
      await siblingSkillResponse.json(),
    ).revision;
    const siblingAgentResponse = await page.request.post(`${siblingApi}/agents`, {
      data: {
        name: "Private research agent",
        slug: "private-research-agent",
        promptMd: "Summarize research evidence.",
      },
    });
    expect(siblingAgentResponse.status()).toBe(201);
    const siblingAgent = agentRevisionResponseSchema.parse(
      await siblingAgentResponse.json(),
    ).revision;
    const authorityScope = {
      workspaceId: workspace.id,
      actorId: user.id,
      memberId: owner.id,
      policyId: policy.id,
    };
    const [service, siblingService] = await Promise.all([
      setupServiceAuthority(admin, {
        ...authorityScope,
        factoryId: factory.id,
        writableId: fixture.repositoryId,
        contextId: context.id,
        agentId: firstAgentPrompt.agent_id,
        toolId,
        slug: "release-runner",
      }),
      setupServiceAuthority(admin, {
        ...authorityScope,
        factoryId: sibling.id,
        writableId: siblingRepository.id,
        contextId: siblingContext.id,
        agentId: siblingAgent.agent_id,
        toolId: siblingToolId,
        slug: "research-runner",
      }),
    ]);
    const siblingAgents = `/w/${workspace.slug}/agents?factory=${sibling.id}`;
    await page.goto(`/w/${workspace.slug}/agents?factory=${factory.id}`);
    const popup = await openWorkspaceFactoryPicker(page);
    const siblingOption = workspaceFactoryChoices(popup, sibling.name);
    await expect(siblingOption).toHaveCount(1);
    await siblingOption.click();
    await expect(page).toHaveURL(`${app}${siblingAgents}`);
    await expect(
      page.getByRole("link", { name: "Implementation reviewer", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("link", { name: "Private research agent", exact: true }).click();
    await page
      .getByRole("link", { name: "Select this prompt in Runtime & Releases", exact: true })
      .click();
    await expect(promptInput).toContainText("Private research agent · Revision 1", {
      timeout: 30_000,
    });
    await editAndSave(
      page,
      firstModel,
      false,
      { ...siblingService.definition, skills: [siblingSkill.id] },
      (source) =>
        expectForeignBindingsRejected(
          page,
          siblingApi,
          source,
          {
            repositoryId: fixture.repositoryId,
            contextId: context.id,
            skillId: skillRevision.id,
            toolId,
          },
          0,
        ),
    );
    await substituteCandidateExecution({
      page,
      admin,
      workspaceId: workspace.id,
      factoryId: sibling.id,
      userId: user.id,
      connectionRevision,
    });
    await draftTests.getByRole("button", { name: "Run configuration test" }).click();
    await expect(publish).toBeEnabled();
    await publish.click();
    await page
      .getByRole("alertdialog", { name: "Publish this draft?" })
      .getByRole("button", { name: "Publish draft", exact: true })
      .click();
    await expect(page.getByText("Draft published for new sessions.")).toBeVisible();
    await page.goto(`/w/${workspace.slug}/agents/${siblingAgent.agent_id}?factory=${sibling.id}`);
    await expect(page.locator("#published-bindings")).toContainText("research-tool");
    await expect(page.locator("#published-bindings")).toContainText("research-context");
    await expect(page.locator("#published-bindings")).toContainText("Private research skill");
    await page.screenshot({
      path: testInfo.outputPath("12-research-factory-bindings.png"),
      fullPage: true,
    });

    await page.goto(agentPage);
    const published = page.locator("#published-bindings");
    await expect(published.getByText(firstModel, { exact: true })).toBeVisible();
    await expect(published.getByText(`${skillName} · v1`, { exact: true })).toBeVisible();
    await expect(
      published.getByText("factory-qualification/fixture", { exact: true }),
    ).toBeVisible();
    await expect(agentPrompt).toHaveValue(firstAgentPrompt.prompt_md);
    await agentPrompt.fill("Updated candidate instructions. {{attempt.feedback}} stays literal.");
    const revisionsPath = `${agentsPath}/${firstAgentPrompt.agent_id}/prompt-revisions`;
    const [savePrompt] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === `${app}${revisionsPath}` && response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Save prompt revision", exact: true }).click(),
    ]);
    expect(savePrompt.status(), await savePrompt.text()).toBe(201);
    const secondAgentPrompt = agentRevisionResponseSchema.parse(await savePrompt.json()).revision;
    await expect(
      page.getByRole("heading", { name: "Prompt revision 2", exact: true }),
    ).toBeVisible();
    await expect(page.locator("pre")).toContainText(secondAgentPrompt.prompt_md);
    await expect(published.getByText(firstModel, { exact: true })).toBeVisible();
    await expect(published.getByRole("link", { name: "View published prompt" })).toHaveAttribute(
      "href",
      `${agentPage}&revision=${firstAgentPrompt.id}#prompt-revision`,
    );
    await page
      .getByRole("link", { name: "Select this prompt in Runtime & Releases", exact: true })
      .click();
    await expect(promptInput).toContainText("Implementation reviewer · Revision 2");
    const grantOption = (
      await openDropdownListbox(
        page.getByRole("combobox", { name: "Execution grant", exact: true }),
      )
    ).getByRole("option", { name: new RegExp(`Grant v${service.grant.version}`) });
    await expect(grantOption).toHaveCount(1);
    await grantOption.click();
    await page.getByRole("button", { name: "Add tool binding", exact: true }).click();
    const toolRevisionInput = page.getByRole("combobox", { name: "Tool revision 1", exact: true });
    await expect(toolRevisionInput).toBeVisible();
    const toolOption = (await openDropdownListbox(toolRevisionInput)).getByRole("option", {
      name: /release-evidence · Revision 1/,
    });
    await expect(toolOption).toHaveAttribute("data-value", toolId);
    await toolOption.click();
    await page.getByRole("button", { name: /Allowed operations/ }).click();
    await page.getByRole("checkbox", { name: toolOperation, exact: true }).check();
    const wrongBinding = await page.request.get(
      `${factoryApi}/secret-bindings?${new URLSearchParams({
        agentId: firstAgentPrompt.agent_id,
        grantId: service.grant.id,
        grantVersion: String(service.grant.version),
        bindingId: siblingService.bindingId,
        provider: "codex",
      })}`,
    );
    expect(wrongBinding.ok()).toBe(true);
    expect(await wrongBinding.json()).toMatchObject({ binding: null, grantMatches: true });
    expect(await wrongBinding.text()).not.toContain(siblingService.ciphertext);
    const secondStage = await editAndSave(page, secondModel, true, service.definition, (source) =>
      expectForeignBindingsRejected(
        page,
        factoryApi,
        source,
        {
          repositoryId: siblingRepository.id,
          contextId: siblingContext.id,
          skillId: siblingSkill.id,
          toolId: siblingToolId,
        },
        1,
      ),
    );
    expect(secondStage.id).not.toBe(firstStage.id);
    const effectiveProfile = page.locator("#execution-profile");
    await expect(effectiveProfile.getByText(secondModel, { exact: true })).toBeVisible();
    await expect(effectiveProfile.getByText("Service principal", { exact: true })).toBeVisible();
    await expect(publish).toBeDisabled();
    await draftTests.getByRole("button", { name: "Run configuration test" }).click();
    await expect(publish).toBeEnabled();
    await draftTests.getByRole("button", { name: /View evidence for test/ }).click();
    await expect(draftTests.getByRole("heading", { name: "Test evidence" })).toBeVisible();
    await expect(draftTests.getByText("2 of 2", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("01-candidate-tested.png"), fullPage: true });
    await publish.click();
    await page
      .getByRole("alertdialog", { name: "Publish this draft?" })
      .getByRole("button", { name: "Publish draft", exact: true })
      .click();
    await expect(page.getByText("Draft published for new sessions.")).toBeVisible();
    const changed = (await activation(2)).revision_id;
    expect(changed).not.toBe(original);
    await expect(effectiveProfile.getByText("Ready", { exact: true })).toHaveCount(2);
    await effectiveProfile.screenshot({
      path: testInfo.outputPath("07-effective-execution-profile.png"),
    });

    const reader = await admin.auth.admin.createUser({ email: readerEmail, email_confirm: true });
    if (reader.error) throw reader.error;
    readerId = reader.data.user.id;
    const member = await checked(
      admin
        .from("workspace_members")
        .insert({
          workspace_id: workspace.id,
          user_id: readerId,
          email: readerEmail,
          role: "member",
          kind: "human",
        })
        .select("id")
        .single(),
    );
    await checked(
      admin.rpc("grant_factory_membership", {
        p_workspace_id: workspace.id,
        p_actor_user_id: user.id,
        p_factory_id: factory.id,
        p_member_id: member.id,
        p_role: "member",
      }),
    );
    const readerContext = await browser.newContext({
      baseURL: app,
      viewport: { width: 390, height: 844 },
      colorScheme: "dark",
    });
    try {
      const readerPage = await readerContext.newPage();
      await signInViaMagicLink(readerPage, agentPage, { baseURL: app, email: readerEmail });
      await expect(
        readerPage.getByRole("heading", { name: "Implementation reviewer", exact: true }),
      ).toBeVisible();
      const readerBindings = readerPage.locator("#published-bindings");
      await expect(readerBindings.getByText(secondModel, { exact: true })).toBeVisible();
      await expect(readerBindings.getByText(`${skillName} · v1`, { exact: true })).toBeVisible();
      await expect(readerBindings).toContainText("release-evidence · v1 · read_release");
      await expect(readerBindings).not.toContainText("inspect_fixture");
      await expect(
        readerPage.getByRole("link", { name: "Select this prompt in Runtime & Releases" }),
      ).toHaveCount(0);
      await expect(readerPage.getByRole("link", { name: "Check execution readiness" })).toHaveCount(
        0,
      );
      await expect(readerPage.getByRole("button", { name: "Save prompt revision" })).toHaveCount(0);
      await expect(readerPage.locator("main")).not.toContainText(service.ciphertext);
      await expect(readerPage.locator("main")).not.toContainText(siblingService.ciphertext);
      const denied = await readerPage.request.post(revisionsPath, {
        data: {
          expectedRevisionNumber: 2,
          promptMd: "This reader cannot update the prompt.",
        },
      });
      expect(denied.status()).toBe(403);
      if (await readerPage.getByRole("button", { name: "Switch to dark mode" }).isVisible()) {
        await readerPage.getByRole("button", { name: "Switch to dark mode" }).click();
      }
      await expect(readerPage.locator("html")).toHaveAttribute("data-theme", "dark");
      expect(
        await readerPage.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1);
      await readerPage.screenshot({
        path: testInfo.outputPath("11-agent-detail-mobile-dark.png"),
        fullPage: true,
      });
      await readerPage.goto(siblingAgents);
      await expect(readerPage.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
      await expect(readerPage.locator("main")).not.toContainText("Private research agent");
    } finally {
      await readerContext.close();
    }

    await page.goto(agentPage);
    await expect(published.getByText(secondModel, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Select this prompt in Runtime & Releases" }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("10-agent-detail-desktop-light.png"),
      fullPage: true,
    });

    const title = "Qualify the new factory activation";
    await startSession(page, title, secondStage.name);
    await expectSessionPin(admin, workspace.id, {
      title,
      revisionId: changed,
      activationNumber: 2,
      model: secondModel,
      stageId: secondStage.id,
      agentId: firstAgentPrompt.agent_id,
      promptRevisionId: secondAgentPrompt.id,
    });
    await page.screenshot({ path: testInfo.outputPath("02-session-admitted.png"), fullPage: true });

    const inspectedRun = await recordSkillPromptManifest(
      admin,
      workspace.id,
      title,
      skillBody,
      connectionRevision,
      {
        bindingId: service.bindingId,
        principalId: service.principalId,
      },
    );
    const admitPin = await checked(
      admin
        .from("session_factory_admission_inputs")
        .select(
          "factory_id, github_repository_id, invoking_actor_member_id, credential_owner_service_principal_id, execution_grant_id, execution_grant_version",
        )
        .eq("workspace_id", workspace.id)
        .eq("definition_revision_id", changed)
        .single(),
    );
    expect(admitPin).toMatchObject({
      factory_id: factory.id,
      github_repository_id: fixture.repositoryId,
      invoking_actor_member_id: owner.id,
      credential_owner_service_principal_id: service.principalId,
      execution_grant_id: service.grant.id,
      execution_grant_version: service.grant.version,
    });
    const recordedDefinition = await checked(
      admin
        .from("factory_definition_revisions")
        .select("definition_json")
        .eq("workspace_id", workspace.id)
        .eq("factory_id", factory.id)
        .eq("id", changed)
        .single(),
    );
    expect(
      compiledFactoryDefinitionSchema.parse(JSON.parse(recordedDefinition.definition_json)),
    ).toMatchObject({
      readContextRepositoryIds: [context.id],
      skillIds: [skillRevision.id],
      toolIds: [mcpOperationScopeId(toolId, toolOperation)],
      credentialBindingId: service.bindingId,
    });
    const revoke = await page.request.post(`${factoryApi}/execution-grants`, {
      data: {
        action: "revoke",
        grantId: service.grant.id,
        expectedVersion: service.grant.version,
        reason: "Qualify retained authority after revocation",
      },
    });
    expect(revoke.status()).toBe(200);
    const blocked = await page.request.post("/api/sessions", {
      data: {
        workspaceId: workspace.id,
        requestId: randomUUID(),
        githubRepositoryId: fixture.repositoryId,
        title: "This session must not be admitted",
        promptMd: "Check the revoked execution grant.",
      },
    });
    expect(blocked.status()).toBe(422);
    expect(await blocked.text()).toMatch(/grant/i);

    await page.goto(editor);
    await page.getByRole("button", { name: /Activation #1,/ }).click();
    await expect(effectiveProfile.getByText(firstModel, { exact: true })).toBeVisible();
    const rollback = page.getByRole("button", { name: "Roll back to this revision" });
    await expect(rollback).toBeDisabled();
    await page
      .getByRole("region", { name: "Revision configuration tests" })
      .getByRole("button", { name: "Run configuration test" })
      .click();
    await expect(rollback).toBeEnabled();
    await rollback.click();
    const confirmation = page.getByRole("alertdialog", { name: "Roll back to this revision?" });
    await expect(confirmation.getByText("#2", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("03-tested-rollback.png"), fullPage: true });
    await confirmation.getByRole("button", { name: "Roll back" }).click();
    await expect(
      page.getByText("Rolled back to the selected revision for new sessions."),
    ).toBeVisible();
    expect((await activation(3)).revision_id).toBe(original);
    await expectSessionPin(admin, workspace.id, {
      title,
      revisionId: changed,
      activationNumber: 2,
      model: secondModel,
      stageId: secondStage.id,
      agentId: firstAgentPrompt.agent_id,
      promptRevisionId: secondAgentPrompt.id,
      status: "running",
    });

    const rolledBackTitle = "Qualify admission after rollback";
    await startSession(page, rolledBackTitle, firstStage.name);
    await expectSessionPin(admin, workspace.id, {
      title: rolledBackTitle,
      revisionId: original,
      activationNumber: 3,
      model: firstModel,
      stageId: firstStage.id,
      agentId: firstAgentPrompt.agent_id,
      promptRevisionId: firstAgentPrompt.id,
    });
    await page.screenshot({
      path: testInfo.outputPath("04-rollback-admitted.png"),
      fullPage: true,
    });

    await page.goto(`/w/${workspace.slug}/runs/${inspectedRun}`);
    const recordedProfile = page.locator("#execution-profile");
    await expect(
      recordedProfile.getByRole("heading", { name: "Recorded execution profile" }),
    ).toBeVisible();
    await expect(recordedProfile.getByText(secondModel, { exact: true })).toBeVisible();
    await expect(recordedProfile.getByText("Node.js", { exact: true })).toBeVisible();
    await expect(recordedProfile.getByText("E2B", { exact: true })).toBeVisible();
    await expect(recordedProfile.getByText("Implementation agent", { exact: true })).toBeVisible();
    await expect(
      recordedProfile.getByText("Implementation reviewer", { exact: true }),
    ).toBeVisible();
    await expect(
      recordedProfile.getByRole("link", { name: "Open prompt revision 2", exact: true }),
    ).toHaveAttribute("href", `${agentPage}&revision=${secondAgentPrompt.id}`);
    await expect(recordedProfile.getByText("Agent prompt revision", { exact: true })).toBeVisible();
    await expect(recordedProfile.getByText("Invoking member", { exact: true })).toBeVisible();
    await expect(recordedProfile.getByText("Qualification Owner · Member")).toBeVisible();
    await expect(recordedProfile.getByRole("link", { name: /Qualification Owner/u })).toHaveCount(
      0,
    );
    await expect(
      recordedProfile.getByText(`Service execution grant · Version ${service.grant.version}`),
    ).toBeVisible();
    await expect(recordedProfile.getByText("Recorded service binding · Version 1")).toBeVisible();
    const technical = recordedProfile.locator("details");
    await technical.getByText("Technical details", { exact: true }).press("Enter");
    for (const id of [
      connectionRevision,
      changed,
      secondAgentPrompt.id,
      service.principalId,
      service.grant.id,
      service.bindingId,
    ]) {
      await expect(technical.getByText(id, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole("heading", { name: "Pinned MCP manifest" })).toBeVisible();
    await expect(page.getByText("release-evidence · Revision 1", { exact: true })).toBeVisible();
    await expect(page.getByText(toolOperation, { exact: true })).toBeVisible();
    await expect(page.locator("main")).not.toContainText("inspect_fixture");
    await expect(page.locator("main")).not.toContainText(service.ciphertext);
    await expect(page.locator("main")).not.toContainText(siblingService.ciphertext);
    await recordedProfile.screenshot({
      path: testInfo.outputPath("08-recorded-execution-profile.png"),
    });
    await expect(page.getByRole("heading", { name: "Skill revisions" })).toBeVisible();
    await expect(page.getByRole("heading", { name: skillName })).toBeVisible();
    await expect(page.getByText("Revision 1 · Factory-authored", { exact: true })).toBeVisible();
    await expect(page.getByText(skillRevision.id, { exact: true })).toBeVisible();
    await expect(page.getByText(skillRevision.content_sha256, { exact: true })).toBeVisible();
    await expect(page.getByText(skillBody, { exact: true })).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("05-run-skill-revision-desktop-light.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath("06-run-skill-revision-mobile-dark.png"),
      fullPage: true,
    });
    await recordedProfile.screenshot({
      path: testInfo.outputPath("09-recorded-execution-profile-mobile-dark.png"),
    });
  } finally {
    if (workspaceId) await checked(admin.from("workspaces").delete().eq("id", workspaceId));
    const deleted = await admin.auth.admin.deleteUser(user.id);
    if (deleted.error) throw deleted.error;
    if (readerId) {
      const deletedReader = await admin.auth.admin.deleteUser(readerId);
      if (deletedReader.error) throw deletedReader.error;
    }
  }
});

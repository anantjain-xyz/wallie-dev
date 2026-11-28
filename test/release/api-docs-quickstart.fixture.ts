import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";

import {
  exampleSessionId,
  factoryApiBaseCommand,
  getSessionCommand,
  listSessionsCommand,
} from "@/app/docs/quickstart/commands";
import { issueFactoryMachineTokenSecret } from "@/lib/factory-machine-tokens/secret";
import { factoryReadRoutes } from "@/lib/factory-read-api/contracts";
import type { Database } from "@/lib/supabase/database.types";

function loopbackOrigin(input: string | undefined, name: string) {
  const url = URL.parse(input ?? "");
  assert(
    url?.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      url.href === `${url.origin}/`,
    `Set ${name} to a disposable HTTP loopback origin.`,
  );
  return url;
}

async function checked<T>(
  step: string,
  operation: PromiseLike<{ data: T; error: { code?: string } | null }>,
) {
  const { data, error } = await operation;
  if (error) throw new Error(`${step} failed (${error.code ?? "no error code"}).`);
  return data as NonNullable<T>;
}

function readWithCurl(
  origin: URL,
  command: string,
  env: Record<string, string>,
  step: string,
): unknown {
  const instrumented = `curl() { command curl "$@" --proto =http --connect-to "::${origin.hostname}:${origin.port || "80"}" --write-out '\\n%{http_code}\\n'; }
${command}`;
  const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", instrumented], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: process.env.PATH, ...env },
    timeout: 30_000,
  });
  assert(result.status === 0, `${step}: curl failed.`);
  const match = /\n(\d{3})\n$/.exec(result.stdout);
  assert(match?.[1] === "200", `${step}: expected HTTP 200, got ${match?.[1] ?? "no status"}.`);
  try {
    return JSON.parse(result.stdout.slice(0, match.index));
  } catch {
    throw new Error(`${step}: response was not JSON.`);
  }
}

async function verify() {
  const database = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL, "NEXT_PUBLIC_SUPABASE_URL");
  const app = loopbackOrigin(process.env.WALLIE_API_ORIGIN, "WALLIE_API_ORIGIN");
  const key = process.env.SUPABASE_SECRET_KEY;
  assert(key, "Set SUPABASE_SECRET_KEY from the disposable local stack.");
  const docs = await fetch(new URL("/docs/quickstart", app), { redirect: "error" });
  assert.equal(docs.status, 200, "Start Wallie locally with the quickstart available.");

  const admin = createClient<Database>(database.origin, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const slug = `api-quickstart-${randomUUID()}`;
  const email = `${slug}@example.test`;
  const account = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert(!account.error && account.data.user, "Could not create the disposable fixture owner.");
  const { user } = account.data;
  let workspaceId: string | undefined;
  try {
    const workspace = await checked(
      "Create fixture workspace",
      admin.rpc("create_workspace", {
        actor_user_id: user.id,
        actor_email: email,
        requested_slug: slug,
        workspace_name: "API quickstart fixture",
      }),
    );
    workspaceId = workspace.id;
    const [factory, member, pipeline] = await Promise.all([
      checked(
        "Find default factory",
        admin
          .from("factories")
          .select("id")
          .eq("workspace_id", workspace.id)
          .eq("is_default", true)
          .single(),
      ),
      checked(
        "Find fixture member",
        admin
          .from("workspace_members")
          .select("id")
          .eq("workspace_id", workspace.id)
          .eq("user_id", user.id)
          .single(),
      ),
      checked(
        "Find default pipeline",
        admin
          .from("pipelines")
          .select("id")
          .eq("workspace_id", workspace.id)
          .eq("is_default", true)
          .single(),
      ),
    ]);
    const scope = {
      p_workspace_id: workspace.id,
      p_factory_id: factory.id,
      p_actor_user_id: user.id,
    };
    const repositoryNumber = randomInt(100_000_000, 1_000_000_000);
    const installation = await checked(
      "Seed synthetic installation",
      admin
        .from("github_installations")
        .insert({
          app_id: 1,
          installation_id: repositoryNumber,
          installation_url: "https://github.test/apps/quickstart-fixture",
          permissions: { contents: "write" },
          target_name: slug,
          target_type: "Organization",
          workspace_id: workspace.id,
        })
        .select("id")
        .single(),
    );
    const repository = await checked(
      "Seed synthetic repository",
      admin
        .from("github_repositories")
        .insert({
          workspace_id: workspace.id,
          factory_id: factory.id,
          github_installation_id: installation.id,
          repo_id: repositoryNumber,
          name: "fixture",
          full_name: `${slug}/fixture`,
          html_url: `https://github.test/${slug}/fixture`,
          private: true,
          default_branch: "main",
        })
        .select("id,full_name")
        .single(),
    );
    const policy = await checked(
      "Set fixture execution policy",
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
    const principal = await checked(
      "Register read-only principal",
      admin.rpc("create_service_principal", {
        ...scope,
        p_name: "Quickstart reader",
        p_slug: "quickstart-reader",
      }),
    );
    const grant = await checked(
      "Approve the Read sessions grant",
      admin.rpc("approve_factory_execution_grant", {
        ...scope,
        p_service_principal_id: principal.id,
        p_github_repository_id: repository.id,
        p_read_context_repository_ids: [],
        p_tool_ids: [],
        p_command_scopes: ["sessions:read"],
        p_execution_policy_revision_id: policy.id,
        p_budget_payer_member_id: member.id,
        p_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        p_expected_version: 0,
      }),
    );
    const { tokenId, digest, credential } = issueFactoryMachineTokenSecret();
    await checked(
      "Issue disposable read-only machine token",
      admin.rpc("issue_factory_machine_token", {
        ...scope,
        p_grant_id: grant.id,
        p_grant_version: grant.version,
        p_token_id: tokenId,
        p_digest: digest,
        p_name: "Quickstart fixture token",
        p_scopes: ["sessions:read"],
      }),
    );

    const env = {
      WALLIE_API_ORIGIN: app.origin,
      WALLIE_WORKSPACE_ID: workspace.id,
      WALLIE_FACTORY_ID: factory.id,
      WALLIE_API_TOKEN: credential,
    };
    for (const command of [listSessionsCommand, `${factoryApiBaseCommand}\n${getSessionCommand}`]) {
      const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", command], {
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          ...env,
          WALLIE_API_TOKEN: "example-not-a-token",
        },
        stdio: "ignore",
        timeout: 10_000,
      });
      assert.equal(result.status, 1, "Expected the published curl command to reject plain HTTP.");
    }
    const empty = factoryReadRoutes.sessions.response.safeParse(
      readWithCurl(app, listSessionsCommand, env, "Empty list"),
    );
    assert(
      empty.success && empty.data.items.length === 0 && empty.data.nextCursor === null,
      "Expected a successful empty session page.",
    );

    const stage = await checked(
      "Find seeded stage",
      admin
        .from("pipeline_stages")
        .select("id")
        .eq("pipeline_id", pipeline.id)
        .order("position")
        .limit(1)
        .single(),
    );
    const sessionId = randomUUID();
    await checked(
      "Seed synthetic completed session without a job",
      admin.from("sessions").insert({
        id: sessionId,
        number: 1,
        workspace_id: workspace.id,
        factory_id: factory.id,
        creator_member_id: member.id,
        pipeline_id: pipeline.id,
        current_stage_id: stage.id,
        github_repository_id: repository.id,
        title: "Review release notes",
        phase_status: "approved",
      }),
    );
    await checked(
      "Seed fixture Git root",
      admin.from("session_git_roots").insert({
        session_id: sessionId,
        workspace_id: workspace.id,
        repository_id: repository.id,
        repository_full_name: repository.full_name,
        base_branch: "main",
        initial_base_sha: "a".repeat(40),
      }),
    );

    const list = factoryReadRoutes.sessions.response.safeParse(
      readWithCurl(app, listSessionsCommand, env, "Nonempty list"),
    );
    assert(
      list.success &&
        list.data.items.length === 1 &&
        list.data.items[0].id === sessionId &&
        list.data.nextCursor === null,
      "Expected the one eligible fixture session.",
    );
    const detailCommand = getSessionCommand.replace(exampleSessionId, list.data.items[0].id);
    const detail = factoryReadRoutes.session.response.safeParse(
      readWithCurl(app, `${factoryApiBaseCommand}\n${detailCommand}`, env, "Session detail"),
    );
    assert(detail.success && detail.data.id === sessionId, "Expected detail for the listed UUID.");

    const unauthorized = await fetch(
      new URL(`/api/v1/workspaces/${workspace.id}/factories/${factory.id}/sessions?limit=1`, app),
      { redirect: "error" },
    );
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("www-authenticate"), "Bearer");
    assert(
      (await unauthorized.json()).code === "unauthorized",
      "Expected the unauthorized error code.",
    );
  } finally {
    try {
      if (workspaceId)
        await checked(
          "Delete disposable workspace",
          admin.from("workspaces").delete().eq("id", workspaceId),
        );
    } finally {
      const deleted = await admin.auth.admin.deleteUser(user.id);
      assert(!deleted.error, "Could not delete the disposable fixture owner.");
    }
  }
  console.log(
    "HTTP 200: empty list, nonempty list, detail by listed UUID. HTTP 401: no token, Bearer challenge.",
  );
  console.log("The unmodified published curl commands reject plain HTTP.");
}

verify().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Quickstart verification failed.");
  process.exitCode = 1;
});

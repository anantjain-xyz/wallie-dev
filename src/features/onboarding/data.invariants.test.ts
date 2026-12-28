import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  client: null as unknown,
  github: null as unknown,
  sandbox: null as unknown,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => world.client }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({ context: accessContext(), ok: true }),
}));
vi.mock("@/features/github/data", () => ({ loadWorkspaceGitHubData: async () => world.github }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxOverview: async () => world.sandbox,
}));
vi.mock("@/lib/sandbox-capabilities/server", () => ({
  getLatestSandboxCapabilityCheck: async () => null,
}));

import {
  completeWorkspaceOnboarding,
  loadWorkspaceOnboardingDataForContext,
  updateWorkspaceOnboardingData,
} from "@/features/onboarding/data";
import {
  profile,
  repository,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import { buildVerifyChecklist } from "@/features/onboarding/runtime-readiness";
import { setupCheckStatus, setupCheckWaitingOn } from "@/features/onboarding/setup-check-status";
import {
  WORKSPACE_ONBOARDING_STEPS,
  type WorkspaceOnboardingMutationRequest,
} from "@/lib/onboarding/contracts";

type Row = Record<string, unknown>;
const NOW = "2026-07-17T12:00:00.000Z";
const user = { id: "user-1" };
const workspace = { avatar_path: null, id: "workspace-1", name: "Northwind", slug: "northwind" };

function accessContext(role = "owner") {
  const currentMember = { id: "member-1", is_active: true, kind: "human", role, user_id: user.id };
  return { currentMember, supabase: world.client, user, workspace };
}
const load = (role?: string) =>
  loadWorkspaceOnboardingDataForContext(accessContext(role) as never).then((result) => {
    if (!result.ok) throw new Error(result.error);
    return result.data;
  });

function onboardingRow(overrides: Row = {}): Row {
  return {
    completed_at: null,
    completed_steps: [],
    created_at: NOW,
    current_step: "github",
    dismissed_at: null,
    id: "onboarding-1",
    selected_github_repository_id: null,
    skipped_steps: [],
    status: "not_started",
    updated_at: NOW,
    workspace_id: workspace.id,
    ...overrides,
  };
}

/** A capability check as the snapshot function returns it: one row per repository, newest first. */
function checkRow(github_repository_id: string | null, checked_at: string): Row {
  const check = verificationCheck("success");
  return {
    agent_model: check.agentModel,
    agent_provider: check.agentProvider,
    capabilities: check.capabilities,
    checked_at,
    error_text: null,
    github_repository_id,
    id: `check-${github_repository_id}`,
    sandbox_connection_revision: check.sandboxConnectionRevision,
    sandbox_provider: check.sandboxProvider,
    sandbox_vercel_project_id: check.sandboxVercelProjectId,
    sandbox_vercel_team_id: check.sandboxVercelTeamId,
    status: check.status,
  };
}

/** The real client talking to rows in memory over PostgREST's protocol. */
let tables: Record<string, Row[]>;
let checks: Row[];
/** Runs before each request to the onboarding row, so a test can interleave them. */
let beforeOnboardingRequest: (method: string) => Promise<void> | void;

const reply = (body: unknown, status = 200) => Response.json(body, { status });
const postgrest: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const target = url.pathname.replace("/rest/v1/", "");
  const method = init?.method ?? "GET";
  if (target === "rpc/load_workspace_onboarding_sandbox_checks") return reply(checks);
  if (target === "rpc/load_workspace_onboarding_secret_previews") {
    return reply({ linear_secret: null, secret_rows: [] });
  }
  if (target === "rpc/read_workspace_linear_connector_status") return reply(null);
  if (target === "workspace_onboarding") await beforeOnboardingRequest(method);
  const stored = (tables[target] ??= []);
  let rows = stored.filter((row) =>
    [...url.searchParams].every(
      ([column, value]) =>
        !value.startsWith("eq.") || !(column in row) || `eq.${row[column]}` === value,
    ),
  );
  if (method !== "GET") {
    const body = JSON.parse(String(init?.body)) as Row;
    if (method === "POST" && rows.length === 0 && stored.length === 0) {
      stored.push(onboardingRow());
    }
    if (method === "POST") rows = stored;
    const version = Date.parse(String(rows[0]?.updated_at)) + 1_000;
    for (const row of rows) {
      Object.assign(row, body, { updated_at: new Date(version).toISOString() });
      history.push({ ...row });
    }
  }
  if (!new Headers(init?.headers).get("accept")?.includes("pgrst.object")) return reply(rows);
  if (rows.length === 1) return reply(rows[0]);
  const details = `The result contains ${rows.length} rows`;
  return reply({ code: "PGRST116", details, hint: null, message: "Cannot coerce the result" }, 406);
};
/** Every version of the onboarding row that a write produced. */
let history: Row[];

beforeEach(reset);
function reset() {
  world.client = createClient("https://db.wallie.test", "key", { global: { fetch: postgrest } });
  const { github, pipeline, sandboxSettings } = verificationData();
  world.github = {
    ...github,
    installation: { installationId: 1, suspended: false, targetName: "acme", updatedAt: NOW },
  };
  world.sandbox = sandboxSettings;
  history = [];
  beforeOnboardingRequest = () => undefined;
  checks = [checkRow("repo-a", NOW)];
  tables = {
    pipeline_stages: pipeline!.stages.map((stage) => ({
      anyone_can_approve: true,
      approver_member_ids: [],
      description: "",
      id: stage.id,
      name: stage.name,
      pipeline_id: pipeline!.id,
      position: stage.position,
      prompt_template_md: stage.promptTemplateMd,
      slug: stage.slug,
    })),
    pipelines: [{ id: pipeline!.id, is_default: true, name: "Default", operating_rules_md: "" }],
    user_codex_credentials: [
      {
        access_token_expires_at: null,
        auth_reconnect_required: false,
        credential_type: "platform_api_key",
        updated_at: NOW,
        user_id: user.id,
      },
    ],
    workspace_agent_config: [
      { key: "agent_provider", seeded: false, value_json: "codex" },
      { key: "agent_model", seeded: false, value_json: "gpt-5.6-sol" },
    ],
    workspace_onboarding: [onboardingRow()],
  };
}

const step = fc.constantFrom(...WORKSPACE_ONBOARDING_STEPS);
const progress = fc.record({
  completed_steps: fc.subarray([...WORKSPACE_ONBOARDING_STEPS]),
  current_step: step,
  status: fc.constantFrom("not_started", "in_progress", "dismissed", "completed"),
});

describe("the onboarding loader", () => {
  // Fix: e5eeab5c (#89)
  it("a workspace whose onboarding row is present, missing or created by another request meanwhile always loads, with stored progress intact", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("present", "missing", "created meanwhile"),
        progress,
        async (row, stored) => {
          reset();
          tables.workspace_onboarding = row === "present" ? [onboardingRow(stored)] : [];
          beforeOnboardingRequest = (method) => {
            if (row === "created meanwhile" && method === "POST") {
              tables.workspace_onboarding!.push(onboardingRow(stored));
            }
          };
          const expected = row === "missing" ? onboardingRow() : stored;
          await expect(load()).resolves.toMatchObject({
            onboarding: {
              completedSteps: expected.completed_steps,
              currentStep: expected.current_step,
              status: expected.status,
            },
          });
        },
      ),
      { numRuns: 30 },
    );
  });

  // Fix: 877010aa (#256)
  it("loads for every role and progress through the real Supabase client, which rejects any method called without it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("owner", "admin", "member"),
        progress,
        async (role, stored) => {
          reset();
          tables.workspace_onboarding = [onboardingRow(stored)];
          await expect(load(role)).resolves.toMatchObject({
            canManage: role !== "member",
            setupHealth: { latestSandboxCapabilityCheck: { id: "check-repo-a" } },
            workspaceSecrets: [],
          });
        },
      ),
      { numRuns: 20 },
    );
  });

  // Fix: f68cda0b (#85)
  it("for any checks across repositories, setup health reports the selected primary repository's own check, or none when it has none", async () => {
    const ids = ["repo-a", "repo-b", "repo-c"];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ids),
        fc.boolean(),
        fc.shuffledSubarray([...ids, null]),
        async (primary, selected, checked) => {
          reset();
          const saved = profile(primary);
          world.github = {
            ...verificationData().github,
            primaryProfile: saved,
            repositories: ids.map((id) =>
              repository(id, { profile: id === primary ? saved : null }),
            ),
          };
          if (selected) {
            tables.workspace_onboarding = [
              onboardingRow({ selected_github_repository_id: primary }),
            ];
          }
          checks = checked.map((id, age) => ({
            ...checkRow(id, new Date(Date.parse(NOW) - age).toISOString()),
            sandbox_connection_revision: `revision-${id}`,
          }));

          const { latestSandboxCapabilityCheck } = (await load()).setupHealth;

          expect(latestSandboxCapabilityCheck?.githubRepositoryId ?? "no check").toBe(
            checked.includes(primary) ? primary : "no check",
          );
          if (latestSandboxCapabilityCheck)
            expect(latestSandboxCapabilityCheck.sandboxConnectionRevision).toBe(
              `revision-${primary}`,
            );
        },
      ),
    );
  });
});

describe("saving onboarding progress", () => {
  type Writer = { kind: "complete" | "invalid" | "navigate" | "skip"; stale: boolean };
  const STALE = "2026-07-17T11:00:00.000Z";
  const writer: fc.Arbitrary<Writer> = fc.record({
    kind: fc.constantFrom("complete", "invalid", "navigate", "skip"),
    stale: fc.boolean(),
  });
  const REQUESTS: Record<
    Exclude<Writer["kind"], "complete">,
    Omit<WorkspaceOnboardingMutationRequest, "expectedUpdatedAt">
  > = {
    invalid: {
      action: "repository-selection",
      changes: { selectedGithubRepositoryId: "missing" },
      step: "repository",
    },
    navigate: { action: "navigate", changes: { currentStep: "sandbox" }, step: "sandbox" },
    skip: { action: "skip", changes: { skippedSteps: ["linear"] }, step: "linear" },
  };
  const save = ({ kind, stale }: Writer) => {
    const expectedUpdatedAt = stale ? STALE : NOW;
    return kind === "complete"
      ? completeWorkspaceOnboarding(workspace.id, expectedUpdatedAt)
      : updateWorkspaceOnboardingData(workspace.id, { ...REQUESTS[kind], expectedUpdatedAt });
  };

  /** Runs the writers with their requests to the row interleaved; checks who won and who lost. */
  async function race(scheduler: fc.Scheduler, writers: Writer[], ready: boolean) {
    reset();
    const steps = ["github", "repository", "pipeline", "linear", "runtime"];
    const initial = onboardingRow({
      completed_steps: ready ? steps : [],
      selected_github_repository_id: "repo-a",
      status: "in_progress",
    });
    tables.workspace_onboarding = [{ ...initial }];
    beforeOnboardingRequest = scheduler.scheduleFunction(async () => undefined);
    const results = await scheduler.waitFor(Promise.all(writers.map(save)));

    const saved = results.filter((result) => result.ok);
    const onlyCompletes = writers.every(({ kind, stale }) => kind === "complete" && !stale);
    if (ready && onlyCompletes) expect(saved.length, "a ready workspace finishes").toBe(1);
    expect(saved.length, "saves reported").toBe(history.length);
    expect(history.length, "writes over one version of the row").toBeLessThanOrEqual(1);
    expect(tables.workspace_onboarding).toEqual([history.at(-1) ?? initial]);
    const versions = [initial, ...history];
    for (const [index, result] of results.entries()) {
      const { stale } = writers[index]!;
      if (stale) expect(result, "an outdated save").toMatchObject({ ok: false, status: 409 });
      if (result.ok) continue;
      const conflict = "conflict" in result ? result.conflict : undefined;
      if (stale) expect(conflict, "an outdated save").toBeDefined();
      if (!conflict) continue;
      const current = versions.find((row) => row.updated_at === conflict.authoritative.updatedAt);
      expect(conflict.authoritative.updatedAt).not.toBe(stale ? STALE : NOW);
      expect(conflict.authoritative.onboarding).toMatchObject({
        completedSteps: current!.completed_steps,
        currentStep: current!.current_step,
        skippedSteps: current!.skipped_steps,
        status: current!.status,
      });
    }
  }

  // Fix: 877010aa (#256)
  it("of overlapping progress saves based on one version of the row at most one is stored, and a save based on an older version changes nothing and returns the current progress", async () => {
    const update = writer.filter(({ kind }) => kind !== "complete");
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(update, { maxLength: 4, minLength: 3 }),
        fc.boolean(),
        race,
      ),
      { numRuns: 80 },
    );
  });

  // Fix: 877010aa (#256)
  it("finishing setup from an older version of the row, or while another save lands first, changes nothing and returns the current progress", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(writer, { maxLength: 2, minLength: 1 }),
        fc.boolean(),
        fc.boolean(),
        (scheduler, writers, stale, ready) =>
          race(scheduler, [...writers, { kind: "complete", stale }], ready),
      ),
      { numRuns: 80 },
    );
  });
});

describe("finishing setup", () => {
  it("keeps the optional steps that were skipped, so Settings still accepts a skipped Linear, however often setup is finished", async () => {
    const resolved = WORKSPACE_ONBOARDING_STEPS.filter((id) => id !== "verify");
    const isSkipped = (skipped: readonly string[]) => (id: string) => skipped.includes(id);
    for (const skipped of [[], ["linear"], ["runtime"], ["linear", "runtime"]]) {
      reset();
      tables.workspace_onboarding = [
        onboardingRow({
          completed_steps: resolved.filter((id) => !isSkipped(skipped)(id)),
          current_step: "verify",
          selected_github_repository_id: "repo-a",
          skipped_steps: skipped,
          status: "in_progress",
        }),
      ];

      for (const attempt of ["first", "again"]) {
        const version = String(tables.workspace_onboarding[0]!.updated_at);
        const result = await completeWorkspaceOnboarding(workspace.id, version);
        expect(result.ok, `${attempt}, skipped ${skipped.join()}`).toBe(true);
        expect(tables.workspace_onboarding[0]).toMatchObject({
          completed_steps: WORKSPACE_ONBOARDING_STEPS.filter((id) => !isSkipped(skipped)(id)),
          skipped_steps: skipped,
          status: "completed",
        });
      }

      const data = await load();
      const checklist = buildVerifyChecklist({
        agentConfig: data.agentConfig,
        health: data.setupHealth,
        mode: "settings",
        onboarding: data.onboarding,
      });
      const item = (id: string) => checklist.find((check) => check.id === id)!;
      const status = setupCheckStatus(item("linear"), data, []);
      expect(data.setupHealth.linearKey.configured).toBe(false);
      expect(status).toBe(skipped.includes("linear") ? "skipped" : "needs-action");
      expect(setupCheckWaitingOn({ ...item("sandbox"), passed: false }, checklist)).toEqual(
        skipped.includes("linear") ? [] : ["linear"],
      );
    }
  });
});

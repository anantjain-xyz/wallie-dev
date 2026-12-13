import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";

import type { AgentEvent } from "@/lib/agent-runner/types";
import type { CompiledFactoryDefinition } from "@/lib/factory-definitions/compiler";
import { mutateFactoryDefinition } from "@/lib/factory-definitions/mutations";
import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import { factoryDefinitionFromBundle } from "@/lib/factory-definitions/stored-definition";
import { getSandboxProviderContract } from "@/lib/sandbox/provider-contract";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { createArtifactSourceAnchor } from "@/features/sessions/review/source-anchor";
import { loadRunTranscript } from "@/features/wallie/run-transcript";
import { cancelSessionWork } from "@/lib/pipeline/cancel";
import { STAGE_PROMPT_RENDERER_VERSION } from "@/lib/prompt-templates";
import {
  adminClient,
  checked,
  claimJob,
  cleanupLocalFixture,
  configureTransport,
  createGitFixture,
  deferred,
  fixtureIds,
  git,
  loadProduction,
  releaseState,
  rpc,
  setRelease,
  type Manifest,
} from "./harness";
import { browserHistoryHandshake } from "./run-history-browser-handshake";
import {
  assertPublishedRunHistory,
  completedRunEvent,
  initialRunEvent,
  initialText,
  reconnectRunEvent,
  reconnectText,
  terminalText,
  type RunHistoryFixture,
} from "./run-history-fixture";

const exec = promisify(execFile);
const originalCode = 'export const original = "preserve me";\n';
const planCode = 'export const planned = "reviewed plan";\n';
const buildCode = 'export const feature = "first build";\n';
const revisedCode = 'export const feature = "reviewed revision";\n';
const submittedInlineFeedback = "Keep the original implementation while revising the feature.";
const laterInlineEdit = "This edited comment has not been submitted to the revision.";
const laterInlineReply = "This later reply must remain unsent.";
const originalAgentPrompt =
  "Frozen implementation-agent instructions. {{session.prompt}} stays literal.";
const replacementAgentPrompt =
  "Candidate implementation-agent instructions. {{attempt.feedback}} stays literal.";
const originalSkill = "Frozen skill instructions. Keep {{session.prompt}} literal.";
const replacementSkill = "Replacement skill instructions for new sessions.";

async function dueAt(value: string | null) {
  const milliseconds = value ? Math.max(0, Date.parse(value) - Date.now() + 25) : 0;
  assert(milliseconds < 20_000, "Fixture retries should use the first bounded production backoff.");
  if (milliseconds) await delay(milliseconds);
}

it("preserves reviewed source and one PR across stages, rejection, pause, recovery, replacement and a fresh OS worker", async () => {
  const admin = adminClient();
  const priorRelease = await releaseState(admin);
  const root = await mkdtemp(join(tmpdir(), "wallie-continuity-release-"));
  const ids = fixtureIds();
  const workspaceSlug = `continuity-${ids.workspaceId}`;
  const browser = browserHistoryHandshake();
  const frozenStarted = deferred<void>();
  const releaseFrozen = deferred<void>();
  let frozenWorker: Promise<unknown> | undefined;
  let plannedSession: { id: string; number: number; jobId: string; userEmail: string } | undefined;
  const repositoryName = `wallie-fixture/continuity-${ids.workspaceId}`;
  const repositoryNumericId = Math.floor(Date.now() / 1000);
  let userId: string | undefined;
  let secondUserId: string | undefined;
  let signOutSecondReviewer: (() => Promise<unknown>) | undefined;
  let signOutReviewer: (() => Promise<unknown>) | undefined;
  let staleRelease: ReturnType<typeof deferred<void>> | undefined;
  let staleWorker: Promise<unknown> | undefined;
  let finishCanceledRun: ReturnType<typeof deferred<void>> | undefined;
  let canceledWorker: Promise<unknown> | undefined;
  let stopSandboxes: (() => Promise<void>) | undefined;
  const evidencePath = process.env.WALLIE_CONTINUITY_EVIDENCE_PATH;
  let evidence: Record<string, unknown> | undefined;
  const persistEvidence = async () => {
    if (!evidencePath || !evidence) return;
    await mkdir(dirname(resolve(evidencePath)), { recursive: true });
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  };
  try {
    const { remote, writer, baseSha } = await createGitFixture(root);
    let phase:
      | "plan"
      | "build"
      | "stale"
      | "revision"
      | "cancel"
      | "capture-paused"
      | "frozen-first"
      | "frozen-next-failure"
      | "frozen-next" = "plan";
    const cancelStarted = deferred<string>();
    finishCanceledRun = deferred<void>();
    let planSha = "";
    let buildSha = "";
    const staleStarted = deferred<{ runId: string; sandboxPath: string }>();
    staleRelease = deferred<void>();
    const transport = await configureTransport({
      root,
      remote,
      repositoryName,
      repositoryNumericId,
      run: async function* (input) {
        assert(input.sandbox && input.runId);
        const mode = phase;
        const sandbox = input.sandbox;
        if (mode === "frozen-first" || mode === "frozen-next-failure" || mode === "frozen-next") {
          const stage = mode === "frozen-first" ? "frozen-first" : "frozen-next";
          expect(input.prompt).toContain(originalAgentPrompt);
          expect(input.prompt).not.toContain(replacementAgentPrompt);
          expect(input.prompt).toContain(originalSkill);
          expect(input.prompt).not.toContain(replacementSkill);
          expect(input.prompt).toContain("Frozen operating rules");
          expect(input.prompt).toContain("Original pinned session title");
          expect(input.prompt).toContain(`Pinned template ${stage}`);
          expect(input.prompt).not.toContain("Edited live template");
          expect(input.prompt).not.toContain("Published replacement template");
          if (stage === "frozen-next") {
            expect(input.prompt).toContain("Approved frozen-first artifact");
            expect(await sandbox.readFile(`${sandbox.repoPath}/src/frozen.ts`)).toBe(planCode);
            if (mode === "frozen-next-failure") {
              yield {
                type: "error",
                message: "Controlled pinned agent failure",
              } satisfies AgentEvent;
              return;
            }
          } else {
            frozenStarted.resolve();
            await releaseFrozen.promise;
            await sandbox.writeFile(`${sandbox.repoPath}/src/frozen.ts`, planCode);
          }
          yield {
            type: "completion",
            taskComplete: true,
            summary: "Frozen execution completed",
            finalOutput: `# Approved ${stage} artifact`,
          } satisfies AgentEvent;
          return;
        }
        if (mode === "cancel") {
          yield initialRunEvent;
          cancelStarted.resolve(input.runId);
          await finishCanceledRun!.promise;
          yield completedRunEvent;
          return;
        }
        if (mode === "capture-paused") {
          yield initialRunEvent;
          yield completedRunEvent;
          return;
        }
        expect(await sandbox.readFile(`${sandbox.repoPath}/src/original.ts`)).toBe(originalCode);
        const head = await git(sandbox.repoPath, "rev-parse", "HEAD");
        if (mode === "plan") {
          expect(head).toBe(baseSha);
          await sandbox.writeFile(`${sandbox.repoPath}/src/plan.ts`, planCode);
          yield initialRunEvent;
          if (browser && plannedSession) {
            const { attempt_count: attemptCount } = await checked(
              admin.from("agent_runs").select("attempt_count").eq("id", input.runId).single(),
            );
            await browser.record({
              file: "run-ready.json",
              body: {
                workspaceId: ids.workspaceId,
                workspaceSlug,
                userEmail: plannedSession.userEmail,
                sessionId: plannedSession.id,
                sessionNumber: plannedSession.number,
                jobId: plannedSession.jobId,
                runId: input.runId,
                attemptCount,
                stageSlug: "plan",
                initialText,
                reconnectText,
                terminalText,
              },
            });
            await browser.waitFor("browser-offline");
          }
          yield reconnectRunEvent;
          if (browser) {
            await browser.record({ file: "run-update" });
            await browser.waitFor("browser-closed");
          }
          yield completedRunEvent;
          return;
        } else {
          expect(await sandbox.readFile(`${sandbox.repoPath}/src/plan.ts`)).toBe(planCode);
          expect(head).toBe(mode === "build" ? planSha : buildSha);
          if (mode === "build")
            await sandbox.writeFile(`${sandbox.repoPath}/src/feature.ts`, buildCode);
          else {
            expect(await sandbox.readFile(`${sandbox.repoPath}/src/feature.ts`)).toBe(buildCode);
            expect(input.prompt).toContain("Preserve the original file and revise the feature");
            expect(input.prompt).toContain(submittedInlineFeedback);
            expect(input.prompt).not.toContain(laterInlineEdit);
            expect(input.prompt).not.toContain(laterInlineReply);
            if (mode === "stale") {
              await sandbox.writeFile(
                `${sandbox.repoPath}/stale-only.ts`,
                "unaccepted old worker output",
              );
              staleStarted.resolve({ runId: input.runId, sandboxPath: sandbox.repoPath });
              await staleRelease!.promise;
            } else {
              expect(existsSync(join(sandbox.repoPath, "stale-only.ts"))).toBe(false);
              await sandbox.writeFile(`${sandbox.repoPath}/src/feature.ts`, revisedCode);
              await sandbox.writeFile(
                `${sandbox.repoPath}/src/revision.ts`,
                "export const revision = 2;\n",
              );
            }
          }
        }
        yield {
          type: "completion",
          taskComplete: true,
          summary: "Fixture completed",
          finalOutput: `# ${mode}\n\nReview the preserved source checkpoint.`,
          usage: { inputTokens: 7, outputTokens: 3 },
        } satisfies AgentEvent;
      },
    });
    stopSandboxes = async () => {
      for (const sandbox of transport.sandboxes) {
        await sandbox.stop();
        expect(existsSync(sandbox.repoPath)).toBe(false);
      }
    };
    const production = await loadProduction();
    const account = await admin.auth.admin.createUser({
      email: `continuity-${ids.workspaceId}@example.invalid`,
      password: `fixture-${ids.workspaceId}`,
      email_confirm: true,
    });
    if (account.error) throw account.error;
    assert(account.data.user);
    userId = account.data.user.id;
    const reviewer = createClient<Database>(
      process.env.WALLIE_CONTINUITY_SUPABASE_URL!,
      process.env.WALLIE_CONTINUITY_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const signedIn = await reviewer.auth.signInWithPassword({
      email: account.data.user.email!,
      password: `fixture-${ids.workspaceId}`,
    });
    if (signedIn.error) throw signedIn.error;
    assert(signedIn.data.session);
    expect(
      JSON.parse(
        Buffer.from(signedIn.data.session.access_token.split(".")[1], "base64url").toString(),
      ).role,
    ).toBe("authenticated");
    signOutReviewer = () => reviewer.auth.signOut();
    await checked(
      admin.from("workspaces").insert({
        id: ids.workspaceId,
        slug: workspaceSlug,
        name: "Isolated continuity release",
        created_by: userId,
      }),
    );
    await checked(
      admin.from("workspace_members").insert({
        id: ids.memberId,
        workspace_id: ids.workspaceId,
        user_id: userId,
        kind: "human",
        role: "owner",
        email: account.data.user.email,
      }),
    );
    const defaultFactory = await checked(
      admin
        .from("factories")
        .select("id")
        .eq("workspace_id", ids.workspaceId)
        .eq("is_default", true)
        .single(),
    );
    const implementationAgent = await checked(
      admin
        .from("factory_agents")
        .select("id,authority")
        .eq("workspace_id", ids.workspaceId)
        .eq("factory_id", defaultFactory.id)
        .eq("is_default", true)
        .single(),
    );
    expect(implementationAgent.authority).toBe("implementation");
    const initialAgentPrompt = await checked(
      admin
        .from("factory_agent_prompt_revisions")
        .select("id,prompt_md,prompt_sha256")
        .eq("agent_id", implementationAgent.id)
        .eq("revision_number", 1)
        .single(),
    );
    expect(initialAgentPrompt.prompt_md).toBe("");
    await checked(
      admin.from("github_installations").insert({
        id: ids.installationId,
        workspace_id: ids.workspaceId,
        installation_id: repositoryNumericId,
        installation_url: "https://github.com/apps/wallie-fixture/installations/1",
        app_id: 1,
        target_type: "Organization",
        target_name: "wallie-fixture",
        permissions: { contents: "write", pull_requests: "write" },
      }),
    );
    await checked(
      admin.from("github_repositories").insert({
        id: ids.repositoryId,
        workspace_id: ids.workspaceId,
        factory_id: defaultFactory.id,
        github_installation_id: ids.installationId,
        repo_id: repositoryNumericId,
        name: repositoryName.split("/")[1],
        full_name: repositoryName,
        private: true,
        html_url: `https://github.com/${repositoryName}`,
        default_branch: "main",
        default_programming_language: "TypeScript",
      }),
    );
    await checked(
      admin.from("pipelines").insert({
        id: ids.pipelineId,
        workspace_id: ids.workspaceId,
        factory_id: defaultFactory.id,
        name: "Continuity fixture",
      }),
    );
    await checked(
      admin.from("pipeline_stages").insert(
        ids.stageIds.map((id, index) => ({
          id,
          pipeline_id: ids.pipelineId,
          workspace_id: ids.workspaceId,
          position: index + 1,
          slug: ["plan", "build", "verify"][index],
          name: ["Plan", "Build", "Verify"][index],
          anyone_can_approve: true,
          prompt_template_md:
            "{{session.prompt}}\n{{attempt.feedback}}\n{{artifact.previousStages.plan}}",
        })),
      ),
    );
    await checked(
      // The workspace insert trigger already seeded the new-workspace provider.
      admin.from("workspace_agent_config").upsert(
        [
          { workspace_id: ids.workspaceId, key: "agent_provider", value_json: "codex" },
          { workspace_id: ids.workspaceId, key: "agent_model", value_json: "gpt-5.5" },
        ],
        { onConflict: "workspace_id,key" },
      ),
    );

    await setRelease(admin, true, "Enable isolated local continuity acceptance fixture");
    const createFixtureSession = (
      title: string,
      selectedStageIds = ids.stageIds,
      modelName = "gpt-5.5",
    ) =>
      production.createSessionWithFirstJob({
        admin,
        creatorMemberId: ids.memberId,
        githubRepositoryId: ids.repositoryId,
        linearIssueId: null,
        linearIssueUrl: null,
        modelName,
        modelProvider: "codex",
        pipelineId: ids.pipelineId,
        selectedStageIds,
        promptMd: "Implement the deterministic continuity fixture.",
        title,
        workspaceId: ids.workspaceId,
      });
    const created = await createFixtureSession("Continuity release proof");
    const sessionId = created.sessionId;
    const enrollment = await rpc<Array<{ state: string }>>(
      admin,
      "get_session_git_continuity_state",
      { p_session_id: sessionId },
    );
    expect(enrollment[0]?.state).toBe("enabled");
    const session = async () =>
      checked(admin.from("sessions").select("*").eq("id", sessionId).single());
    const checkpoint = async (runId: string) =>
      checked(admin.from("session_git_checkpoints").select("*").eq("run_id", runId).single());
    const approve = async () => {
      const current = await session();
      assert(current.current_artifact_id);
      const result = await production.handleApproval({
        admin,
        approverMemberId: ids.memberId,
        expectedArtifactId: current.current_artifact_id,
        expectedReviewRevision: current.artifact_review_revision,
        expectedStageId: current.current_stage_id,
        expectedWorkspaceId: ids.workspaceId,
        sessionId,
        version: current.current_artifact_version,
      });
      expect(result.success).toBe(true);
      assert(result.jobId);
      return result.jobId;
    };
    const canonical = async ({ expectedProcessed = 1 }: { expectedProcessed?: number } = {}) => {
      const result = await production.drainCanonicalPullRequests(admin, {
        sessionId,
        limit: 1,
        timeoutMs: 20_000,
      });
      expect(result).toEqual({ processed: expectedProcessed, failed: 0 });
      expect(transport.createCount).toBe(1);
      expect(transport.prs).toHaveLength(1);
      const sync = await checked(
        admin.from("session_pr_sync").select("*").eq("session_id", sessionId).single(),
      );
      expect(sync.status).toBe("synced");
      expect(sync.pending_review_artifact_id).toBeNull();
      expect((await session()).phase_status).toBe("awaiting_review");
      const epoch = await checked(
        admin.from("session_pr_epochs").select("*").eq("session_id", sessionId).single(),
      );
      expect(epoch.pr_number).toBe(1);
      expect(await git(remote, "rev-parse", `refs/heads/${epoch.branch_name}`)).toBe(
        transport.prs[0].head.sha,
      );
      return epoch;
    };

    const sessionNumber = (await session()).number;
    assert(account.data.user.email);
    plannedSession = {
      id: sessionId,
      number: sessionNumber,
      jobId: created.jobId,
      userEmail: account.data.user.email,
    };
    // A completed result is durable before acceptance; pausing must preserve it.
    transport.blockedCheckpointPush = true;
    const planJob = await claimJob(admin, created.jobId);
    expect((await production.processPipelineJob({ admin, job: planJob })).result).toBe("idle");
    const planRun = await checked(
      admin
        .from("agent_runs")
        .select("*")
        .eq("agent_job_id", planJob.id)
        .eq("attempt_count", planJob.attempt_count)
        .single(),
    );
    expect(planRun).toMatchObject({
      agent_id: implementationAgent.id,
      agent_prompt_revision_id: initialAgentPrompt.id,
    });
    const source = await checked(
      admin.from("session_source_deliveries").select("*").eq("run_id", planRun.id).single(),
    );
    expect(Boolean(source.checkpoint_path || source.bundle_base64)).toBe(true);
    expect((await session()).current_artifact_id).toBeNull();
    expect(existsSync(transport.sandboxes[0].repoPath)).toBe(false);
    await setRelease(
      admin,
      false,
      priorRelease.enabled ? "Exercise captured-result recovery while paused" : priorRelease.reason,
    );
    transport.blockedCheckpointPush = false;
    const publication = await checked(
      admin.from("session_checkpoint_publications").select("*").eq("run_id", planRun.id).single(),
    );
    const historyScope = {
      workspaceId: ids.workspaceId,
      workspaceSlug,
      sessionId,
      runId: planRun.id,
      jobId: planJob.id,
      attemptCount: planJob.attempt_count,
    } satisfies RunHistoryFixture;
    const captured = await loadRunTranscript({ supabase: reviewer, ...historyScope });
    expect(captured?.runStatus).toBe("running");
    expect(captured?.entries.filter((entry) => entry.kind === "terminal")).toHaveLength(1);
    expect(publication.status).toBe("pending");
    const recoveryOutput = join(root, "publication-recovery-result.json");
    const recoveryManifest = join(root, "publication-recovery.json");
    await writeFile(
      recoveryManifest,
      JSON.stringify({
        root,
        remote,
        repositoryName,
        repositoryNumericId,
        runId: planRun.id,
        outputPath: recoveryOutput,
      }),
      { mode: 0o600 },
    );
    await dueAt(publication.next_attempt_at);
    await exec(
      process.execPath,
      [
        resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "test/release/restart-publication.worker.fixture.ts",
        "--config",
        "vitest.continuity.config.ts",
      ],
      {
        env: { ...process.env, WALLIE_CONTINUITY_PUBLICATION_MANIFEST: recoveryManifest },
        timeout: 45_000,
        maxBuffer: 1024 * 1024,
      },
    );
    const recovered = JSON.parse(await readFile(recoveryOutput, "utf8")) as { pid: number };
    expect(recovered.pid).not.toBe(process.pid);
    const acceptedPlan = await checkpoint(planRun.id);
    planSha = acceptedPlan.output_sha;
    await assertPublishedRunHistory(reviewer, historyScope, {
      artifactId: acceptedPlan.artifact_id,
      checkpointSha: planSha,
    });
    const acceptedSession = await session();
    expect(acceptedSession.current_artifact_id).toBe(acceptedPlan.artifact_id);
    expect(
      await checked(admin.from("session_artifacts").select("id").eq("session_id", sessionId)),
    ).toEqual([{ id: acceptedPlan.artifact_id }]);
    if (browser) {
      await browser.record({
        file: "run-complete.json",
        body: {
          artifactId: acceptedPlan.artifact_id,
          artifactVersion: acceptedSession.current_artifact_version,
          runId: planRun.id,
          checkpointSha: planSha,
          workerPid: recovered.pid,
        },
      });
      await browser.waitFor("browser-verified");
    }
    expect(transport.runnerStarts).toBe(1);
    expect((await session()).phase_status).toBe("awaiting_review");
    expect(await production.drainCanonicalPullRequests(admin, { sessionId, limit: 1 })).toEqual({
      processed: 0,
      failed: 0,
    });
    expect(transport.createCount).toBe(0);
    await setRelease(
      admin,
      true,
      priorRelease.enabled
        ? priorRelease.reason
        : "Resume canonical publication after durable recovery",
    );
    const firstEpoch = await canonical();

    const planArtifact = await checked(
      admin
        .from("session_artifacts")
        .select("id, version, artifact_json")
        .eq("id", acceptedPlan.artifact_id)
        .single(),
    );
    assert(typeof planArtifact.artifact_json === "string");
    const buildJobId = await approve();
    await writeFile(join(writer, "src/original.ts"), "unreviewed default branch replacement\n");
    await git(writer, "add", ".");
    await git(writer, "commit", "-m", "Default branch moved between stages");
    await git(writer, "push", "origin", "main");
    const movedMain = await git(writer, "rev-parse", "HEAD");
    expect(movedMain).not.toBe(planSha);
    phase = "build";
    const buildJob = await claimJob(admin, buildJobId);
    const buildResult = await production.processPipelineJob({ admin, job: buildJob });
    expect(buildResult.result).toBe("success");
    const attemptManifest = await checked(
      admin.from("session_attempt_manifests").select("*").eq("run_id", buildResult.runId!).single(),
    );
    expect(attemptManifest).toMatchObject({
      job_id: buildJob.id,
      attempt_count: buildJob.attempt_count,
      definition_provenance: "legacy",
      definition_revision_id: null,
      worker_runtime: "node",
      renderer_version: STAGE_PROMPT_RENDERER_VERSION,
      prompt_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      credential_owner_member_id: ids.memberId,
      predecessors: [
        expect.objectContaining({
          status: "approved",
          stageId: acceptedSession.current_stage_id,
          artifactId: planArtifact.id,
          artifactVersion: planArtifact.version,
          artifactDigest: createHash("sha256")
            .update(planArtifact.artifact_json, "utf8")
            .digest("hex"),
        }),
      ],
    });
    buildSha = (await checkpoint(buildResult.runId!)).output_sha;
    expect((await canonical({ expectedProcessed: 0 })).id).toBe(firstEpoch.id);

    const reviewedBeforeComments = await session();
    const reviewedArtifact = await checked(
      admin
        .from("session_artifacts")
        .select("*")
        .eq("id", reviewedBeforeComments.current_artifact_id!)
        .single(),
    );
    assert(typeof reviewedArtifact.artifact_json === "string");
    const thread = await rpc<Tables<"artifact_review_threads">>(
      reviewer,
      "create_artifact_review_thread_once",
      {
        p_request_id: randomUUID(),
        p_workspace_id: ids.workspaceId,
        p_session_id: sessionId,
        p_stage_id: reviewedBeforeComments.current_stage_id,
        p_artifact_id: reviewedArtifact.id,
        p_artifact_version: reviewedArtifact.version,
        p_anchor: createArtifactSourceAnchor(
          reviewedArtifact.artifact_json,
          0,
          Math.min(7, Array.from(reviewedArtifact.artifact_json).length),
        ),
        p_kind: "blocking",
        p_body: submittedInlineFeedback,
      },
    );
    const secondMemberId = randomUUID();
    const secondAccount = await admin.auth.admin.createUser({
      email: `second-reviewer-${ids.workspaceId}@example.invalid`,
      password: `fixture-second-${ids.workspaceId}`,
      email_confirm: true,
    });
    if (secondAccount.error) throw secondAccount.error;
    assert(secondAccount.data.user);
    secondUserId = secondAccount.data.user.id;
    await checked(
      admin.from("workspace_members").insert({
        id: secondMemberId,
        workspace_id: ids.workspaceId,
        user_id: secondUserId,
        role: "member",
        kind: "human",
        is_active: true,
        full_name: "Second reviewer",
      }),
    );
    const secondReviewer = createClient<Database>(
      process.env.WALLIE_CONTINUITY_SUPABASE_URL!,
      process.env.WALLIE_CONTINUITY_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const secondLogin = await secondReviewer.auth.signInWithPassword({
      email: secondAccount.data.user.email!,
      password: `fixture-second-${ids.workspaceId}`,
    });
    if (secondLogin.error) throw secondLogin.error;
    signOutSecondReviewer = () => secondReviewer.auth.signOut();
    const secondThread = await rpc<Tables<"artifact_review_threads">>(
      secondReviewer,
      "create_artifact_review_thread_once",
      {
        p_request_id: randomUUID(),
        p_workspace_id: ids.workspaceId,
        p_session_id: sessionId,
        p_stage_id: reviewedBeforeComments.current_stage_id,
        p_artifact_id: reviewedArtifact.id,
        p_artifact_version: reviewedArtifact.version,
        p_anchor: createArtifactSourceAnchor(reviewedArtifact.artifact_json, 0, 7),
        p_kind: "blocking",
        p_body: "Retain the plan and original code in the revised checkpoint.",
      },
    );
    expect(secondThread.author_member_id).toBe(secondMemberId);
    const submittedComment = await checked(
      admin.from("artifact_review_comments").select("*").eq("thread_id", thread.id).single(),
    );
    const reviewed = await session();
    const rejectInput = {
      admin,
      expectedArtifactId: reviewed.current_artifact_id!,
      expectedStageId: reviewed.current_stage_id,
      expectedWorkspaceId: ids.workspaceId,
      factoryId: reviewed.factory_id,
      feedbackText: "Preserve the original file and revise the feature",
      requestedByMemberId: ids.memberId,
      sessionId,
      version: reviewed.current_artifact_version,
      feedbackSubmission: {
        requestId: randomUUID(),
        expectedReviewRevision: reviewed.artifact_review_revision,
        selectedThreadIds: [thread.id, secondThread.id],
      },
    };
    const rejection = await production.followUpSessionCommand(rejectInput);
    expect(rejection.success).toBe(true);
    assert(rejection.jobId);
    assert(rejection.feedbackBatchId);
    const replay = await production.followUpSessionCommand(rejectInput);
    expect(replay.success).toBe(true);
    expect(replay.jobId).toBe(rejection.jobId);
    expect(replay.feedbackBatchId).toBe(rejection.feedbackBatchId);
    expect((await session()).rejection_count).toBe(1);

    await rpc(reviewer, "write_artifact_review_comment_once", {
      p_request_id: randomUUID(),
      p_workspace_id: ids.workspaceId,
      p_thread_id: thread.id,
      p_comment_id: submittedComment.id,
      p_expected_revision: submittedComment.revision,
      p_body: laterInlineEdit,
    });
    await rpc(reviewer, "write_artifact_review_comment_once", {
      p_request_id: randomUUID(),
      p_workspace_id: ids.workspaceId,
      p_thread_id: thread.id,
      p_body: laterInlineReply,
    });
    const savedBatch = await checked(
      admin
        .from("artifact_feedback_batches")
        .select("*")
        .eq("id", rejection.feedbackBatchId)
        .single(),
    );
    const savedThread = await checked(
      admin
        .from("artifact_feedback_batch_threads")
        .select("*")
        .eq("batch_id", rejection.feedbackBatchId)
        .eq("thread_id", thread.id)
        .single(),
    );
    expect(savedBatch.checkpoint_run_id).toBe(buildResult.runId);
    expect(savedBatch.job_id).toBe(rejection.jobId);
    expect(savedBatch.rendered_feedback_text).toContain(submittedInlineFeedback);
    expect(savedBatch.rendered_feedback_text).not.toContain(laterInlineEdit);
    expect(savedBatch.rendered_feedback_text).not.toContain(laterInlineReply);

    const conversation = await checked(
      admin
        .from("session_conversation_messages")
        .select(
          "sequence, kind, author_kind, originating_member_id, run_id, attempt_count, artifact_id, feedback_batch_id",
        )
        .eq("session_id", sessionId)
        .order("sequence"),
    );
    expect(conversation.map((message) => message.sequence)).toEqual(
      conversation.map((_, index) => index + 1),
    );
    expect(conversation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "initial_prompt",
          author_kind: "user",
          originating_member_id: ids.memberId,
        }),
        expect.objectContaining({
          kind: "review_ready",
          author_kind: "agent",
          run_id: buildResult.runId,
          attempt_count: expect.any(Number),
          artifact_id: reviewedArtifact.id,
        }),
        expect.objectContaining({
          kind: "artifact_feedback",
          author_kind: "user",
          originating_member_id: ids.memberId,
          artifact_id: reviewedArtifact.id,
          feedback_batch_id: savedBatch.id,
        }),
      ]),
    );

    expect(savedThread.thread_revision).toBe(thread.revision);
    expect(savedThread.comments).toEqual([
      expect.objectContaining({
        id: submittedComment.id,
        revision: 1,
        body: submittedInlineFeedback,
      }),
    ]);
    const editedThread = await checked(
      admin.from("artifact_review_threads").select("*").eq("id", thread.id).single(),
    );
    expect(editedThread.revision).toBeGreaterThan(savedThread.thread_revision);
    const replayAfterEdits = await production.followUpSessionCommand(rejectInput);
    expect(replayAfterEdits.feedbackBatchId).toBe(rejection.feedbackBatchId);
    expect(replayAfterEdits.jobId).toBe(rejection.jobId);
    const savedInput = await production.loadPinnedSessionJobGitInput({
      admin,
      jobId: rejection.jobId,
      sessionId,
      workspaceId: ids.workspaceId,
    });
    expect(savedInput?.input_sha).toBe(buildSha);
    assert(savedInput?.input_ref);

    // A terminal failure followed by Retry Run creates a new job. It must
    // inherit the original immutable batch before entering the real processor.
    const terminalJob = await claimJob(admin, rejection.jobId);
    const initialFailedRunId = await rpc<string>(admin, "start_session_job_attempt", {
      p_job_id: terminalJob.id,
      p_attempt_count: terminalJob.attempt_count,
      p_expected_stage_id: reviewedBeforeComments.current_stage_id,
      p_expected_artifact_version: reviewedArtifact.version,
      p_model_provider: "codex",
      p_model_name: "gpt-5.5",
      p_run_type: "project",
      p_branch_name: "wallie/controlled-terminal-feedback-failure",
    });
    assert(initialFailedRunId);
    expect(
      await rpc(admin, "fail_session_job_attempt", {
        p_job_id: terminalJob.id,
        p_attempt_count: terminalJob.attempt_count,
        p_run_id: initialFailedRunId,
        p_error: "Controlled terminal feedback failure",
        p_retry: false,
        p_max_retries: 1,
      }),
    ).toBe("error");
    const manualReceipts = await rpc<Array<{ job_id: string; run_id: string }>>(
      admin,
      "enqueue_session_job_with_run",
      {
        p_session_id: sessionId,
        p_workspace_id: ids.workspaceId,
        p_expected_stage_id: reviewedBeforeComments.current_stage_id,
        p_requested_by_member_id: ids.memberId,
        p_trigger_type: "manual_retry",
        p_agent_model_provider: "codex",
        p_agent_model_name: "gpt-5.5",
        p_run_type: "project",
      },
    );
    const manualRetryJobId = manualReceipts[0]?.job_id;
    assert(manualRetryJobId && manualRetryJobId !== rejection.jobId);

    // An old worker loses its actual database claim while its runner is paused.
    phase = "stale";
    const oldJob = await claimJob(admin, manualRetryJobId);
    const pendingOldWorker = production.processPipelineJob({ admin, job: oldJob });
    staleWorker = pendingOldWorker;
    const oldExecution = await Promise.race([
      staleStarted.promise,
      pendingOldWorker.then(() => {
        throw new Error("Old worker completed before reaching the replacement barrier.");
      }),
    ]);
    expect(
      await checked(
        admin
          .from("artifact_feedback_batch_jobs")
          .select("batch_id")
          .eq("job_id", oldJob.id)
          .eq("workspace_id", ids.workspaceId)
          .eq("session_id", sessionId)
          .single(),
      ),
    ).toEqual({ batch_id: rejection.feedbackBatchId });
    expect(
      await rpc(admin, "fail_stalled_session_job_attempt", {
        p_job_id: oldJob.id,
        p_attempt_count: oldJob.attempt_count,
        p_run_id: oldExecution.runId,
        p_error: "Controlled worker replacement",
        p_retry: true,
        p_max_retries: 3,
      }),
    ).toBe("queued");
    const queued = await checked(admin.from("agent_jobs").select("*").eq("id", oldJob.id).single());
    await dueAt(queued.scheduled_at);
    phase = "revision";
    const restartedAdmin = adminClient();
    const newJob = await claimJob(restartedAdmin, oldJob.id);
    expect(newJob.attempt_count).toBe(oldJob.attempt_count + 1);
    const revised = await production.processPipelineJob({ admin: restartedAdmin, job: newJob });
    expect(revised.result).toBe("success");
    const revisedCheckpoint = await checkpoint(revised.runId!);
    expect(revisedCheckpoint.input_sha).toBe(buildSha);
    const cursorBeforeLateWorker = await checked(
      admin.from("session_git_heads").select("*").eq("session_id", sessionId).single(),
    );
    const revisedEpoch = await canonical({ expectedProcessed: 0 });
    expect(revisedEpoch.id).toBe(firstEpoch.id);
    const canonicalBeforeLateWorker = await git(
      remote,
      "rev-parse",
      `refs/heads/${firstEpoch.branch_name}`,
    );
    staleRelease.resolve();
    expect(await staleWorker).toMatchObject({ result: "idle" });
    staleWorker = undefined;
    expect(
      await checked(
        admin.from("session_git_heads").select("*").eq("session_id", sessionId).single(),
      ),
    ).toEqual(cursorBeforeLateWorker);
    expect(await git(remote, "rev-parse", `refs/heads/${firstEpoch.branch_name}`)).toBe(
      canonicalBeforeLateWorker,
    );
    expect(
      await checked(
        admin.from("session_git_checkpoints").select("run_id").eq("run_id", oldExecution.runId),
      ),
    ).toEqual([]);
    expect(existsSync(oldExecution.sandboxPath)).toBe(false);
    expect(transport.createCount).toBe(1);

    // Accepted v2 and agent responses leave both human blockers open.
    const beforeResolution = await session();
    const decision = (revision: number) =>
      production.handleApproval({
        admin,
        approverMemberId: ids.memberId,
        sessionId,
        expectedWorkspaceId: ids.workspaceId,
        expectedStageId: beforeResolution.current_stage_id,
        expectedArtifactId: beforeResolution.current_artifact_id!,
        version: beforeResolution.current_artifact_version,
        expectedReviewRevision: revision,
      });
    expect(await decision(beforeResolution.artifact_review_revision)).toMatchObject({
      success: false,
      errorCode: "PT409",
    });
    for (const original of [thread, secondThread]) {
      const open = await checked(
        admin.from("artifact_review_threads").select("*").eq("id", original.id).single(),
      );
      expect(open.status).toBe("open");
      await rpc(reviewer, "transition_artifact_review_thread_once", {
        p_request_id: randomUUID(),
        p_workspace_id: ids.workspaceId,
        p_thread_id: open.id,
        p_expected_revision: open.revision,
        p_status: "resolved",
        p_reason:
          "Inspected preserved original, plan and revised feature at the accepted v2 checkpoint.",
      });
    }
    expect(await decision(beforeResolution.artifact_review_revision)).toMatchObject({
      success: false,
      errorCode: "PT412",
    });

    // A genuinely new Node/Vitest worker receives no in-memory sandbox state.
    const verifyJobId = await approve();
    const selected = await production.loadPinnedSessionJobGitInput({
      admin,
      jobId: verifyJobId,
      sessionId,
      workspaceId: ids.workspaceId,
    });
    expect(selected?.input_sha).toBe(revisedCheckpoint.output_sha);
    const outputPath = join(root, "restarted-worker-result.json");
    const manifest: Manifest = {
      root,
      remote,
      repositoryName,
      repositoryNumericId,
      workspaceId: ids.workspaceId,
      sessionId,
      jobId: verifyJobId,
      expectedSha: revisedCheckpoint.output_sha,
      expectedFiles: {
        "src/original.ts": originalCode,
        "src/plan.ts": planCode,
        "src/feature.ts": revisedCode,
        "src/revision.ts": "export const revision = 2;\n",
      },
      outputPath,
      initialPrs: transport.prs,
    };
    const manifestPath = join(root, "restart-manifest.json");
    await writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
    await exec(
      process.execPath,
      [
        resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "test/release/restart.worker.fixture.ts",
        "--config",
        "vitest.continuity.config.ts",
      ],
      {
        env: { ...process.env, WALLIE_CONTINUITY_RESTART_MANIFEST: manifestPath },
        timeout: 45_000,
        maxBuffer: 1024 * 1024,
      },
    );
    const restarted = JSON.parse(await readFile(outputPath, "utf8")) as {
      pid: number;
      inputSha: string;
      outputSha: string;
      outputKind: string;
    };
    expect(restarted.pid).not.toBe(process.pid);
    expect(restarted.inputSha).toBe(revisedCheckpoint.output_sha);
    expect(restarted.outputSha).toBe(revisedCheckpoint.output_sha);
    expect(restarted.outputKind).toBe("no-code");
    expect((await canonical({ expectedProcessed: 0 })).id).toBe(firstEpoch.id);
    expect(await git(remote, "show", `${revisedCheckpoint.output_sha}:src/original.ts`)).toBe(
      originalCode.trim(),
    );
    expect(await git(remote, "show", `${revisedCheckpoint.output_sha}:src/feature.ts`)).toBe(
      revisedCode.trim(),
    );
    expect(await git(remote, "rev-parse", "refs/heads/main")).toBe(movedMain);
    expect(await git(remote, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe(
      `refs/heads/main\nrefs/heads/${firstEpoch.branch_name}`,
    );
    expect(firstEpoch.fence_branch).toBe(`refs/wallie/fences/${firstEpoch.id}`);
    expect(transport.createCount).toBe(1);
    expect((await session()).phase_status).toBe("awaiting_review");
    const terminal = await session();
    const terminalApproval = await production.handleApproval({
      admin,
      approverMemberId: ids.memberId,
      sessionId,
      expectedWorkspaceId: ids.workspaceId,
      expectedStageId: terminal.current_stage_id,
      expectedArtifactId: terminal.current_artifact_id!,
      version: terminal.current_artifact_version,
      expectedReviewRevision: terminal.artifact_review_revision,
    });
    expect(terminalApproval.success).toBe(true);
    expect(terminalApproval.jobId).toBeNull();
    expect((await session()).phase_status).toBe("approved");
    const lineage = await checked(
      admin
        .from("session_git_checkpoints")
        .select(
          "run_id,job_id,attempt_count,artifact_id,input_sha,output_sha,output_ref,output_kind,initial_base_sha",
        )
        .eq("session_id", sessionId)
        .eq("workspace_id", ids.workspaceId)
        .order("created_at"),
    );
    expect(lineage.map((row) => row.input_sha)).toEqual([
      baseSha,
      planSha,
      buildSha,
      revisedCheckpoint.output_sha,
    ]);
    expect(lineage.map((row) => row.output_sha)).toEqual([
      planSha,
      buildSha,
      revisedCheckpoint.output_sha,
      revisedCheckpoint.output_sha,
    ]);
    expect(lineage.every((row) => row.initial_base_sha === baseSha)).toBe(true);
    for (const row of lineage) {
      if (row.output_kind !== "code") continue;
      const ref = `refs/wallie/checkpoints/${row.run_id}/${row.output_sha}`;
      expect(row.output_ref).toBe(ref);
      expect(await git(remote, "rev-parse", ref)).toBe(row.output_sha);
    }
    const artifacts = await checked(
      admin
        .from("session_artifacts")
        .select("id,stage_slug,version")
        .eq("session_id", sessionId)
        .eq("workspace_id", ids.workspaceId),
    );
    phase = "cancel";
    const cancelTarget = await createFixtureSession("Cancel during durable capture");
    const cancelJob = await claimJob(admin, cancelTarget.jobId);
    const pendingCancellation = production.processPipelineJob({ admin, job: cancelJob });
    canceledWorker = pendingCancellation;
    const canceledRun = await Promise.race([
      cancelStarted.promise,
      pendingCancellation.then(() => {
        throw new Error("Worker missed the cancellation barrier.");
      }),
    ]);
    const cancelReceipt = await cancelSessionWork(admin, {
      expectedRunId: canceledRun,
      reason: "Canceled during durable capture fixture.",
      sessionId: cancelTarget.sessionId,
      workspaceId: ids.workspaceId,
    });
    expect(cancelReceipt.canceledRunIds).toEqual([canceledRun]);
    expect(cancelReceipt.canceledJobIds).toEqual([cancelJob.id]);
    const cancelSession = await checked(
      admin.from("sessions").select("current_stage_id").eq("id", cancelTarget.sessionId).single(),
    );
    const replacementRows = await checked(
      admin.rpc("enqueue_session_job_with_run", {
        p_session_id: cancelTarget.sessionId,
        p_workspace_id: ids.workspaceId,
        p_expected_stage_id: cancelSession.current_stage_id,
        p_requested_by_member_id: ids.memberId,
        p_trigger_type: "manual_retry",
        p_agent_model_provider: "codex",
        p_agent_model_name: "gpt-5.5",
        p_run_type: "project",
      }),
    );
    assert(replacementRows[0]?.job_id);
    const replacement = await claimJob(admin, replacementRows[0].job_id);
    expect(replacement.id).not.toBe(cancelJob.id);
    const mixedClaim = await checked(
      admin.rpc("append_agent_run_event", {
        p_job_id: replacement.id,
        p_run_id: canceledRun,
        p_attempt_count: replacement.attempt_count,
        p_sequence: 50,
        p_kind: "terminal",
        p_payload: {
          status: "completed",
          summary: "Canceled attempt cannot borrow a fresh claim.",
        },
        p_truncated: false,
      }),
    );
    expect(mixedClaim).toBe(false);
    finishCanceledRun.resolve();
    expect(await pendingCancellation).toMatchObject({ result: "idle" });
    canceledWorker = undefined;
    const canceledHistory = await loadRunTranscript({
      supabase: reviewer,
      workspaceId: ids.workspaceId,
      runId: canceledRun,
    });
    expect(canceledHistory?.runStatus).toBe("canceled");
    expect(
      canceledHistory?.entries.some(
        (entry) => entry.kind === "text" && entry.payload.text === initialText,
      ),
    ).toBe(true);
    expect(canceledHistory?.entries.some((entry) => entry.kind === "terminal")).toBe(false);
    expect(
      await checked(
        admin.from("session_git_checkpoints").select("artifact_id").eq("run_id", canceledRun),
      ),
    ).toEqual([]);

    phase = "capture-paused";
    const pausedResult = await production.processPipelineJob({
      admin,
      job: replacement,
      captureOrderedEvents: false,
    });
    expect(pausedResult.result).toBe("success");
    assert(pausedResult.runId);
    const pausedHistory = await loadRunTranscript({
      supabase: reviewer,
      workspaceId: ids.workspaceId,
      runId: pausedResult.runId,
    });
    expect(pausedHistory?.runStatus).toBe("success");
    expect(pausedHistory?.entries).toEqual([]);
    expect(
      await checked(
        admin.from("agent_run_events").select("sequence").eq("agent_run_id", pausedResult.runId),
      ),
    ).toEqual([]);
    await assertPublishedRunHistory(reviewer, historyScope, {
      artifactId: acceptedPlan.artifact_id,
      checkpointSha: planSha,
    });

    const factory = await checked(
      admin.from("factories").select("id").eq("workspace_id", ids.workspaceId).single(),
    );
    assert(userId);
    const skillScope = {
      p_workspace_id: ids.workspaceId,
      p_factory_id: factory.id,
      p_actor_user_id: userId,
    };
    const frozenSkill = await checked(
      admin.rpc("create_factory_skill", {
        ...skillScope,
        p_name: "Continuity instructions",
        p_slug: "continuity-instructions",
        p_content_md: originalSkill,
      }),
    );
    const frozenAgentPrompt = await checked(
      admin.rpc("save_factory_agent_prompt_revision", {
        p_workspace_id: ids.workspaceId,
        p_factory_id: factory.id,
        p_actor_user_id: userId,
        p_agent_id: implementationAgent.id,
        p_expected_revision_number: 1,
        p_prompt_md: originalAgentPrompt,
      }),
    );
    const [nextStageId, firstStageId] = ids.stageIds;
    const frozenStages = [firstStageId, nextStageId].map((id, index) => ({
      id,
      slug: index === 0 ? "frozen-first" : "frozen-next",
      name: index === 0 ? "Frozen First" : "Frozen Next",
      description: "",
      anyoneCanApprove: true,
      approverMemberIds: [],
      previousStageIds: index === 0 ? [] : [firstStageId],
      promptTemplateMd:
        index === 0
          ? "Pinned template frozen-first {{session.title}}"
          : "Pinned template frozen-next {{session.title}} {{artifact.previousStages.frozen-first}}",
    }));
    const originalBundle = {
      schemaVersion: 1,
      kind: "serial",
      pipelineId: ids.pipelineId,
      repositoryId: ids.repositoryId,
      sandboxProvider: "e2b",
      executionPolicyRevisionId: null,
      deliveryPolicyRevisionId: null,
      skillIds: [frozenSkill.id],
      toolIds: [],
      agent: {
        provider: "codex",
        model: "gpt-5.5",
        effort: "high",
        concurrencyLimit: 4,
        stallTimeoutMs: 120_000,
        maxRetries: 2,
        maxTurns: 5,
      },
      implementationAgent: {
        agentId: implementationAgent.id,
        promptRevisionId: frozenAgentPrompt.id,
        promptMd: frozenAgentPrompt.prompt_md,
        promptSha256: frozenAgentPrompt.prompt_sha256,
      },
      operatingRulesMd: "Frozen operating rules",
      operatingRuleStageIds: [],
      stages: frozenStages,
    } satisfies CompiledFactoryDefinition;
    await checked(
      admin.from("user_codex_credentials").insert({
        user_id: userId,
        credential_type: "codex_access_token",
        encrypted_credential: "unused-local-fixture",
      }),
    );
    const connection = await checked(
      admin
        .from("workspace_e2b_sandbox_connections")
        .insert({
          workspace_id: ids.workspaceId,
          encrypted_api_key: "unused-local-fixture",
        })
        .select("connection_revision")
        .single(),
    );
    const probes = getSandboxProviderContract("e2b").capabilityProbes;
    const requiredProbes = [...new Set([...probes.required, ...probes.requiredByAgent.codex])];
    const activationScope = {
      p_workspace_id: ids.workspaceId,
      p_factory_id: factory.id,
      p_actor_user_id: userId,
    };
    const activationRequirements = {
      p_enabled_sandbox_providers: ["e2b"],
      p_required_probes: requiredProbes,
    };
    const recordCandidateTest = async ({
      kind,
      id,
      definitionDigest,
      bundle,
      base,
    }: {
      kind: "draft" | "revision";
      id: string;
      definitionDigest: string;
      bundle: CompiledFactoryDefinition;
      base: number;
    }) => {
      await checked(
        admin.from("sandbox_capability_checks").insert({
          workspace_id: ids.workspaceId,
          github_repository_id: ids.repositoryId,
          status: "success",
          agent_model: bundle.agent.model,
          agent_provider: bundle.agent.provider,
          sandbox_provider: bundle.sandboxProvider,
          sandbox_connection_revision: connection.connection_revision,
          factory_definition_digest: definitionDigest,
          capabilities: Object.fromEntries(
            requiredProbes.map((probe) => [probe, { ok: true, detail: null }]),
          ),
        }),
      );
      // The isolated fixture supplies provider results. Start and finish still
      // record a receipt for the exact candidate through the production RPCs.
      const smoke = await checked(
        admin.rpc("start_factory_definition_smoke_test", {
          ...activationScope,
          ...activationRequirements,
          p_expected_activation_number: base,
          p_target_kind: kind,
          p_target_id: id,
          p_definition_digest: definitionDigest,
        }),
      );
      expect(smoke.status, smoke.error_text ?? undefined).toBe("running");
      expect(
        await checked(
          admin.rpc("finish_factory_definition_smoke_test", {
            p_workspace_id: ids.workspaceId,
            p_test_id: smoke.id,
            p_status: "passed",
            p_evidence: {
              runtimeProfile: bundle.sandboxProvider,
              stageCount: bundle.stages.length,
              completedStageCount: bundle.stages.length,
              stages: bundle.stages.map((stage) => ({
                stageId: stage.id,
                promptDigest: createHash("sha256")
                  .update(`continuity fixture ${definitionDigest} ${stage.id}`)
                  .digest("hex"),
              })),
            },
          }),
        ),
      ).toBe(true);
      return smoke.id;
    };
    const publishCandidate = async (bundle: CompiledFactoryDefinition, base: number) => {
      const { definitionJson, canonicalDigest } = serializeFactoryDefinition({ ...bundle });
      const draft = await checked(
        admin.rpc("save_settings_factory_definition_draft", {
          ...activationScope,
          p_expected_activation_number: base,
          p_definition_json: definitionJson,
          p_canonical_digest: canonicalDigest,
          p_settings_metadata: {},
        }),
      );
      const testId = await recordCandidateTest({
        kind: "draft",
        id: draft.id,
        definitionDigest: canonicalDigest,
        bundle,
        base,
      });
      const activation = await checked(
        admin.rpc("publish_factory_definition_draft", {
          ...activationScope,
          ...activationRequirements,
          p_expected_activation_number: base,
          p_draft_id: draft.id,
        }),
      );
      return { activation, canonicalDigest, testId };
    };
    const readAdmission = (sessionId: string) =>
      checked(
        admin
          .from("session_factory_admission_inputs")
          .select("*")
          .eq("session_id", sessionId)
          .single(),
      );
    const readSession = (sessionId: string) =>
      checked(admin.from("sessions").select("*").eq("id", sessionId).single());
    const readAttempt = (runId: string) =>
      checked(admin.from("session_attempt_manifests").select("*").eq("run_id", runId).single());
    const original = await publishCandidate(originalBundle, 0);
    const frozen = await createFixtureSession("Original pinned session title", [
      firstStageId,
      nextStageId,
    ]);
    await checked(
      admin
        .from("sessions")
        .update({ title: "Edited live session title" })
        .eq("id", frozen.sessionId),
    );
    await checked(
      admin
        .from("pipeline_stages")
        .update({ prompt_template_md: "Edited live template" })
        .eq("id", firstStageId),
    );
    await checked(
      admin
        .from("workspace_agent_config")
        .update({ value_json: "cursor" })
        .eq("workspace_id", ids.workspaceId)
        .eq("key", "agent_provider"),
    );
    phase = "frozen-first";
    const frozenExecution = production.processPipelineJob({
      admin,
      job: await claimJob(admin, frozen.jobId),
    });
    frozenWorker = frozenExecution;
    await Promise.race([
      frozenStarted.promise,
      frozenExecution.then((result) => {
        throw new Error(`Pinned agent stopped before the activation boundary: ${result.result}`);
      }),
    ]);
    expect((await readSession(frozen.sessionId)).phase_status).toBe("in_progress");

    const candidateAgentPrompt = await checked(
      admin.rpc("save_factory_agent_prompt_revision", {
        p_workspace_id: ids.workspaceId,
        p_factory_id: factory.id,
        p_actor_user_id: userId,
        p_agent_id: implementationAgent.id,
        p_expected_revision_number: frozenAgentPrompt.revision_number,
        p_prompt_md: replacementAgentPrompt,
      }),
    );
    const activeAgentPin = await checked(
      admin
        .from("agent_runs")
        .select("agent_id,agent_prompt_revision_id")
        .eq("agent_job_id", frozen.jobId)
        .eq("status", "running")
        .single(),
    );
    expect(activeAgentPin).toEqual({
      agent_id: implementationAgent.id,
      agent_prompt_revision_id: frozenAgentPrompt.id,
    });

    const candidateSkill = await checked(
      admin.rpc("save_factory_skill_revision", {
        ...skillScope,
        p_skill_id: frozenSkill.skill_id,
        p_expected_revision_number: frozenSkill.revision_number,
        p_content_md: replacementSkill,
      }),
    );
    const replacementBundle = {
      ...originalBundle,
      skillIds: [candidateSkill.id],
      implementationAgent: {
        agentId: implementationAgent.id,
        promptRevisionId: candidateAgentPrompt.id,
        promptMd: candidateAgentPrompt.prompt_md,
        promptSha256: candidateAgentPrompt.prompt_sha256,
      },
      agent: { ...originalBundle.agent, model: "gpt-5.6-sol" },
      operatingRulesMd: "Published replacement operating rules",
      stages: [nextStageId, firstStageId].map((id, index) => ({
        ...frozenStages[index],
        id,
        slug: index === 0 ? "replacement-first" : "replacement-next",
        promptTemplateMd: `Published replacement template ${index + 1} {{session.title}}`,
        previousStageIds: index === 0 ? [] : [nextStageId],
      })),
    } satisfies CompiledFactoryDefinition;
    const skillEdit = await mutateFactoryDefinition({
      admin,
      workspaceId: ids.workspaceId,
      actorUserId: userId,
      command: {
        action: "draft",
        expectedActivationNumber: original.activation.activation_number,
        source: {
          kind: "structured",
          value: {
            ...factoryDefinitionFromBundle(replacementBundle),
            skills: ["ungranted-skill@1"],
          },
        },
      },
    });
    expect(skillEdit).toMatchObject({
      ok: false,
      status: 422,
      diagnostics: expect.arrayContaining([expect.objectContaining({ path: ["skills", 0] })]),
    });
    const replacementActivation = await publishCandidate(replacementBundle, 1);
    expect(replacementActivation.activation.activation_number).toBe(2);
    expect(await readAdmission(frozen.sessionId)).toMatchObject({
      activation_number: 1,
      definition_revision_id: original.activation.revision_id,
      model_name: "gpt-5.5",
      selected_stage_ids: [firstStageId, nextStageId],
    });
    releaseFrozen.resolve();
    const firstFrozen = await frozenExecution;
    frozenWorker = undefined;
    expect(firstFrozen.result).toBe("success");
    assert(firstFrozen.runId);
    const frozenSession = await checked(
      admin.from("sessions").select("*").eq("id", frozen.sessionId).single(),
    );
    expect(frozenSession.current_stage_id).toBe(firstStageId);
    assert(frozenSession.current_artifact_id);
    const frozenApproval = await production.handleApproval({
      admin,
      approverMemberId: ids.memberId,
      sessionId: frozen.sessionId,
      expectedWorkspaceId: ids.workspaceId,
      expectedStageId: firstStageId,
      expectedArtifactId: frozenSession.current_artifact_id,
      expectedReviewRevision: frozenSession.artifact_review_revision,
      version: frozenSession.current_artifact_version!,
    });
    expect(frozenApproval.success).toBe(true);
    expect(frozenApproval.session?.currentStageId).toBe(nextStageId);
    assert(frozenApproval.jobId);
    phase = "frozen-next-failure";
    const failedPinnedAttempt = await production.processPipelineJob({
      admin,
      job: await claimJob(admin, frozenApproval.jobId),
    });
    expect(failedPinnedAttempt.result).toBe("error");
    assert(failedPinnedAttempt.runId);
    const queuedPinnedRetry = await checked(
      admin
        .from("agent_jobs")
        .select("status,scheduled_at")
        .eq("id", frozenApproval.jobId)
        .single(),
    );
    expect(queuedPinnedRetry.status).toBe("queued");
    expect(
      await checked(
        admin
          .from("session_git_checkpoints")
          .select("run_id")
          .eq("run_id", failedPinnedAttempt.runId),
      ),
    ).toEqual([]);
    await dueAt(queuedPinnedRetry.scheduled_at);
    phase = "frozen-next";
    const frozenNext = await production.processPipelineJob({
      admin,
      job: await claimJob(admin, frozenApproval.jobId),
    });
    expect(frozenNext.result).toBe("success");
    assert(frozenNext.runId);
    const [failedManifest, frozenManifest, firstManifest] = await Promise.all([
      readAttempt(failedPinnedAttempt.runId),
      readAttempt(frozenNext.runId),
      readAttempt(firstFrozen.runId),
    ]);
    expect(frozenManifest).toMatchObject({
      attempt_count: failedManifest.attempt_count + 1,
      worker_runtime: "node",
      model_provider: "codex",
      model_name: "gpt-5.5",
      definition_revision_id: original.activation.revision_id,
      definition_digest: original.canonicalDigest,
      definition_skill_ids: [frozenSkill.id],
      source_checkpoint_run_id: firstFrozen.runId,
      predecessors: [
        expect.objectContaining({
          status: "approved",
          artifactId: frozenSession.current_artifact_id,
          stageSlug: "frozen-first",
        }),
      ],
    });
    expect(failedManifest).toMatchObject({
      definition_revision_id: frozenManifest.definition_revision_id,
      definition_digest: frozenManifest.definition_digest,
      model_name: frozenManifest.model_name,
      predecessors: frozenManifest.predecessors,
      input_sha: frozenManifest.input_sha,
      definition_skill_ids: frozenManifest.definition_skill_ids,
    });
    expect(firstManifest.definition_revision_id).toBe(original.activation.revision_id);
    const frozenRunPins = await checked(
      admin
        .from("agent_runs")
        .select("agent_id,agent_prompt_revision_id")
        .in("id", [firstFrozen.runId, failedPinnedAttempt.runId, frozenNext.runId]),
    );
    expect(frozenRunPins).toHaveLength(3);
    expect(frozenRunPins).toEqual(
      Array.from({ length: 3 }, () => ({
        agent_id: implementationAgent.id,
        agent_prompt_revision_id: frozenAgentPrompt.id,
      })),
    );
    const retriedReview = await readSession(frozen.sessionId);
    expect(retriedReview.phase_status).toBe("awaiting_review");
    const retryCheckpoint = await checked(
      admin
        .from("session_git_checkpoints")
        .select("artifact_id")
        .eq("run_id", frozenNext.runId)
        .single(),
    );
    expect(retriedReview.current_artifact_id).toBe(retryCheckpoint.artifact_id);
    assert(retriedReview.current_artifact_id && retriedReview.current_artifact_version);
    const pinnedTerminalApproval = await production.handleApproval({
      admin,
      approverMemberId: ids.memberId,
      sessionId: frozen.sessionId,
      expectedWorkspaceId: ids.workspaceId,
      expectedStageId: nextStageId,
      expectedArtifactId: retriedReview.current_artifact_id,
      expectedReviewRevision: retriedReview.artifact_review_revision,
      version: retriedReview.current_artifact_version,
    });
    expect(pinnedTerminalApproval.success).toBe(true);
    expect((await readSession(frozen.sessionId)).phase_status).toBe("approved");

    const nativeSession = await createFixtureSession(
      "Native Workflow pinned replacement",
      [nextStageId, firstStageId],
      "gpt-5.6-sol",
    );
    const replacementAdmission = await readAdmission(nativeSession.sessionId);
    expect(replacementAdmission).toMatchObject({
      activation_number: 2,
      definition_revision_id: replacementActivation.activation.revision_id,
      definition_digest: replacementActivation.canonicalDigest,
      model_name: "gpt-5.6-sol",
      selected_stage_ids: [nextStageId, firstStageId],
    });
    const rollbackTestId = await recordCandidateTest({
      kind: "revision",
      id: original.activation.revision_id,
      definitionDigest: original.canonicalDigest,
      bundle: originalBundle,
      base: 2,
    });
    const rollback = await checked(
      admin.rpc("rollback_factory_definition", {
        ...activationScope,
        ...activationRequirements,
        p_expected_activation_number: 2,
        p_revision_id: original.activation.revision_id,
      }),
    );
    expect(rollback).toMatchObject({
      activation_number: 3,
      revision_id: original.activation.revision_id,
    });
    const nativeStage = await checked(
      admin.from("sessions").select("current_stage_id").eq("id", nativeSession.sessionId).single(),
    );
    const dispatchRows = await checked(
      admin.rpc("claim_next_worker_dispatch", { p_timeout_ms: 120_000 }),
    );
    const nativeDispatch = dispatchRows[0];
    expect(nativeDispatch?.job_id).toBe(nativeSession.jobId);
    assert(nativeDispatch);
    assert(signedIn.data.session);
    await exec(
      process.execPath,
      [
        resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "cloudflare/tests/retained-history.fixture.test.ts",
        "--config",
        "cloudflare/vitest.config.mts",
      ],
      {
        env: {
          ...process.env,
          CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_LOG_PATH: join(root, "workerd-qualification.log"),
          WALLIE_NATIVE_HISTORY_FIXTURE: JSON.stringify({
            url: process.env.WALLIE_CONTINUITY_SUPABASE_URL,
            serviceKey: process.env.WALLIE_CONTINUITY_SERVICE_ROLE_KEY,
            reviewerToken: signedIn.data.session.access_token,
            workspaceId: ids.workspaceId,
            workspaceSlug,
            sessionId: nativeSession.sessionId,
            stageId: nativeStage.current_stage_id,
            repositoryId: ids.repositoryId,
            baseSha,
            jobId: nativeDispatch.job_id,
            attemptCount: nativeDispatch.attempt_count,
            workflowId: nativeDispatch.workflow_id,
            definitionRevisionId: replacementAdmission.definition_revision_id,
            definitionDigest: replacementAdmission.definition_digest,
            modelName: replacementAdmission.model_name,
            agentId: implementationAgent.id,
            agentPromptRevisionId: candidateAgentPrompt.id,
            agentPrompt: replacementAgentPrompt,
            skillRevisionId: candidateSkill.id,
            skillContent: replacementSkill,
          }),
        },
        timeout: 55_000,
        maxBuffer: 1024 * 1024,
      },
    );
    // A skipped child cannot establish this persisted adoption receipt.
    const nativeCheckpoints = await checked(
      admin
        .from("session_git_checkpoints")
        .select("run_id,artifact_id,attempt_count")
        .eq("workspace_id", ids.workspaceId)
        .eq("session_id", nativeSession.sessionId),
    );
    expect(nativeCheckpoints).toHaveLength(1);
    expect(nativeCheckpoints[0]?.attempt_count).toBe(nativeDispatch.attempt_count);

    const nativeManifest = await readAttempt(nativeCheckpoints[0].run_id);
    expect(nativeManifest).toMatchObject({
      worker_runtime: "workerd",
      definition_revision_id: replacementActivation.activation.revision_id,
      definition_digest: replacementActivation.canonicalDigest,
      model_name: "gpt-5.6-sol",
      definition_skill_ids: [candidateSkill.id],
      stage_id: nextStageId,
    });
    expect(
      await checked(
        admin
          .from("agent_runs")
          .select("agent_id,agent_prompt_revision_id")
          .eq("id", nativeManifest.run_id)
          .single(),
      ),
    ).toEqual({
      agent_id: implementationAgent.id,
      agent_prompt_revision_id: candidateAgentPrompt.id,
    });
    const nativeReview = await readSession(nativeSession.sessionId);
    expect(nativeReview.phase_status).toBe("awaiting_review");
    expect(nativeReview.current_artifact_id).toBe(nativeCheckpoints[0].artifact_id);
    assert(nativeReview.current_artifact_id && nativeReview.current_artifact_version);
    const nativeApproval = await production.handleApproval({
      admin,
      approverMemberId: ids.memberId,
      sessionId: nativeSession.sessionId,
      expectedWorkspaceId: ids.workspaceId,
      expectedStageId: nextStageId,
      expectedArtifactId: nativeReview.current_artifact_id,
      expectedReviewRevision: nativeReview.artifact_review_revision,
      version: nativeReview.current_artifact_version,
    });
    expect(nativeApproval.success).toBe(true);
    expect(nativeApproval.session?.currentStageId).toBe(firstStageId);
    expect(await readAdmission(nativeSession.sessionId)).toEqual(replacementAdmission);
    const rolledBackSession = await createFixtureSession("Enrolled after rollback", [
      firstStageId,
      nextStageId,
    ]);
    expect(await readAdmission(rolledBackSession.sessionId)).toMatchObject({
      activation_number: 3,
      definition_revision_id: original.activation.revision_id,
      model_name: "gpt-5.5",
      selected_stage_ids: [firstStageId, nextStageId],
    });

    evidence = {
      schemaVersion: 1,
      fixture: "local-fake-provider-with-real-database-and-git",
      verifiedAt: new Date().toISOString(),
      workspaceId: ids.workspaceId,
      sessionId,
      repository: {
        connectionId: ids.repositoryId,
        numericId: repositoryNumericId,
        fullName: repositoryName,
      },
      initialBaseSha: baseSha,
      pinnedDefinition: {
        originalActivation: original.activation.activation_number,
        originalRevisionId: original.activation.revision_id,
        originalDigest: original.canonicalDigest,
        originalTestId: original.testId,
        replacementActivation: replacementActivation.activation.activation_number,
        replacementRevisionId: replacementActivation.activation.revision_id,
        replacementDigest: replacementActivation.canonicalDigest,
        replacementTestId: replacementActivation.testId,
        rollbackActivation: rollback.activation_number,
        rollbackRevisionId: rollback.revision_id,
        rollbackTestId,
        originalSessionId: frozen.sessionId,
        originalOrder: [firstStageId, nextStageId],
        originalModel: firstManifest.model_name,
        firstRun: firstFrozen.runId,
        failedRun: failedPinnedAttempt.runId,
        retryRun: frozenNext.runId,
        retryArtifactId: retryCheckpoint.artifact_id,
        replacementSessionId: nativeSession.sessionId,
        replacementOrder: replacementAdmission.selected_stage_ids,
        replacementModel: nativeManifest.model_name,
        replacementRun: nativeManifest.run_id,
        replacementArtifactId: nativeReview.current_artifact_id,
        replacementAdvancedStage: nativeApproval.session?.currentStageId,
        rolledBackSessionId: rolledBackSession.sessionId,
        ungrantedSkillEditRejected: true,
        agentId: implementationAgent.id,
        initialAgentPromptRevisionId: initialAgentPrompt.id,
        originalAgentPromptRevisionId: frozenAgentPrompt.id,
        replacementAgentPromptRevisionId: candidateAgentPrompt.id,
        candidatePromptEditPreservedActiveRun: true,
      },
      movingDefaultSha: movedMain,
      checkpoints: lineage.map((row) => ({
        ...row,
        stage: artifacts.find((artifact) => artifact.id === row.artifact_id)?.stage_slug,
        artifactVersion: artifacts.find((artifact) => artifact.id === row.artifact_id)?.version,
      })),
      canonicalPullRequest: {
        transport: "in-process-fake",
        epochId: firstEpoch.id,
        number: firstEpoch.pr_number,
        branch: firstEpoch.branch_name,
        headSha: canonicalBeforeLateWorker,
        fenceSha: await git(remote, "rev-parse", firstEpoch.fence_branch),
      },
      restart: {
        parentPid: process.pid,
        workerPid: restarted.pid,
        inputSha: restarted.inputSha,
        outputSha: restarted.outputSha,
        outputKind: restarted.outputKind,
      },
      feedbackBatch: {
        manualRetryJobId,
        initialFailedRunId,
        id: savedBatch.id,
        jobId: savedBatch.job_id,
        checkpointRunId: savedBatch.checkpoint_run_id,
        reviewedArtifactId: savedBatch.artifact_id,
        reviewRevision: savedBatch.review_revision,
        threadId: savedThread.thread_id,
        submittedThreadRevision: savedThread.thread_revision,
        commentsImmutable: true,
        laterEditAndReplyRemainUnsent: true,
        networkRetrySameGeneration: true,
      },
      retainedHistory: {
        runId: historyScope.runId,
        attemptCount: historyScope.attemptCount,
        checkpointSha: planSha,
        artifactId: acceptedPlan.artifact_id,
        publicationRecoveryPid: recovered.pid,
        canceledRunId: canceledRun,
        mixedClaimRejected: true,
        capturePausedRunId: pausedResult.runId,
        nativeWorkflowRestart: {
          workflowId: nativeDispatch.workflow_id,
          runId: nativeCheckpoints[0]?.run_id,
          artifactId: nativeCheckpoints[0]?.artifact_id,
          attemptCount: nativeDispatch.attempt_count,
        },
      },
      staleWorker: {
        runId: oldExecution.runId,
        attemptCount: oldJob.attempt_count,
        replacementRunId: revised.runId,
        acceptedCheckpoint: false,
        cursorUnchanged: true,
        canonicalHeadUnchanged: true,
      },
      releasePause: {
        capturedCheckpointRecoveredWhilePaused: true,
        canonicalPublicationWaitedForResume: true,
      },
      inlineAcceptance: {
        reviewerMemberIds: [ids.memberId, secondMemberId],
        blockingThreadIds: [thread.id, secondThread.id],
        oneImmutableBatch: true,
        newOutputLeftBlockersOpen: true,
        blockedApprovalCode: "PT409",
        staleResolutionTokenCode: "PT412",
        explicitHumanResolution: true,
        terminalApproval: true,
      },
      cleanup: { completed: false },
    };
    await persistEvidence();
    console.log("[continuity-release] verified", {
      stages: ["plan", "build", "revised-build", "verify"],
      pullRequests: 1,
      subprocessRestart: true,
      staleWorkerFenced: true,
      capturedRecoveryWhilePaused: true,
      nodeAndWorkerdRetainedHistory: true,
      pinnedActivationRetryAndRollback: true,
      captureDisabledLegacyHistory: true,
      immutableInlineFeedback: true,
    });
  } finally {
    finishCanceledRun?.resolve();
    await canceledWorker?.catch(() => undefined);
    staleRelease?.resolve();
    await staleWorker?.catch(() => undefined);
    releaseFrozen.resolve();
    await frozenWorker?.catch(() => undefined);
    await stopSandboxes?.();
    try {
      const restored = await setRelease(
        admin,
        priorRelease.enabled,
        priorRelease.reason || "Restore prior local release state",
      );
      expect(restored.enabled).toBe(priorRelease.enabled);
      expect(restored.reason).toBe(priorRelease.reason || "Restore prior local release state");
    } finally {
      try {
        await signOutReviewer?.();
        await signOutSecondReviewer?.();
        if (secondUserId) await admin.auth.admin.deleteUser(secondUserId);
        if (userId) await cleanupLocalFixture(admin, { workspaceId: ids.workspaceId, userId });
      } finally {
        vi.unstubAllGlobals();
        await rm(root, { recursive: true, force: true });
      }
    }
    if (evidence) {
      evidence.cleanup = {
        completed: true,
        releaseEnabledRestoredTo: priorRelease.enabled,
        fixtureWorkspaceRemoved: true,
        fixtureStorageRemoved: true,
        localSandboxesRemoved: true,
      };
      await persistEvidence();
    }
  }
});

import { createHash } from "node:crypto";

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetPinnedFactoryExecutionCacheForTests } from "@/lib/factory-definitions/runtime-definition";
import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import { packRunContext } from "@/lib/run-context/packing";
import { requiredRunContextInputs } from "@/lib/run-context/server";

import { processPipelineJob } from "./processor";
import { PipelineWorld, type Row } from "./processor-world.fixtures";
import { loadAttemptPredecessors } from "./stages";

const current = vi.hoisted(() => ({ world: undefined as unknown }));
const world = () => current.world as PipelineWorld;

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => world().createRunner(),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (input: Parameters<PipelineWorld["createSandbox"]>[0]) =>
    world().createSandbox(input),
  resolveSandboxImplementation: () => world().sandboxProvider,
  stopSandboxById: (id: string) => world().stopSandboxById(id),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: {
      credentials: { projectId: "project-1", teamId: "team-1", token: "connection-token" },
      provider: "vercel",
      revision: "revision-1",
    },
    provider: "vercel",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => world().installationToken,
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("./auto-approve-plan", () => ({ maybeAutoApprovePlanStage: async () => undefined }));
vi.mock("./canonical-pr-publisher", () => ({
  drainCanonicalPullRequests: async () => ({ failed: 0 }),
}));
vi.mock("@/lib/sandbox/checkout", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox/checkout")>()),
  checkoutSandboxCheckpoint: async () => undefined,
}));
vi.mock("./source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-checkpoint")>()),
  captureCommittedSourceCheckpoint: () => world().captureSource("committed"),
  captureSourceCheckpoint: () => world().captureSource("working tree"),
  readSourceBase: () => world().readHead(),
}));
vi.mock("./source-delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-delivery")>()),
  prepareSourceDelivery: (input: Parameters<PipelineWorld["prepareDelivery"]>[0]) =>
    world().prepareDelivery(input),
}));
vi.mock("./checkpoint-publication", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./checkpoint-publication")>()),
  publishSessionCheckpoint: (input: Parameters<PipelineWorld["publish"]>[0]) =>
    world().publish(input),
}));

const BUDGET = 128 * 1024;
const uuid = (suffix: number) => `77c00000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const [PIPELINE, REPOSITORY, REVISION] = [901, 902, 903].map(uuid);

/** Text of exactly `bytes` UTF-8 bytes. */
const text = (bytes: number, wide: boolean) =>
  wide ? "€".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3) : "x".repeat(bytes);

const approval = (stage: number, body: string): Row => ({
  approval_receipt_id: uuid(200 + stage),
  artifact_digest: createHash("sha256").update(body, "utf8").digest("hex"),
  artifact_id: uuid(300 + stage),
  artifact_text: body,
  artifact_version: 1,
  current_stage_slug: `stage-${stage}`,
  stage_id: uuid(stage),
  stage_slug: `stage-${stage}`,
});

/** A pinned session on stage `at`; every earlier stage (and maybe `at` itself) was approved before. */
function pinnedSession(input: {
  at: number;
  approvals: Row[];
  artifact: string;
  promptMd: string;
  /** Stage `at` is the specification stage, run by the definition's named agent. */
  specification?: boolean;
  stageCount: number;
  title: string;
}) {
  const target = new PipelineWorld();
  const { database } = target;
  const [agentPrompt] = database.rows("factory_agent_prompt_revisions");
  const { definitionJson, canonicalDigest } = serializeFactoryDefinition({
    schemaVersion: 1,
    kind: "serial",
    pipelineId: PIPELINE,
    repositoryId: REPOSITORY,
    sandboxProvider: "vercel",
    agent: {
      provider: "claude-code",
      model: "claude-sonnet-4-5",
      effort: "medium",
      concurrencyLimit: 2,
      stallTimeoutMs: 120_000,
      maxRetries: 2,
      maxTurns: 17,
    },
    ...(input.specification
      ? {
          implementationAgent: {
            agentId: String(agentPrompt.agent_id),
            promptRevisionId: String(agentPrompt.id),
            promptMd: String(agentPrompt.prompt_md),
            promptSha256: String(agentPrompt.prompt_sha256),
          },
        }
      : {}),
    operatingRulesMd: "",
    operatingRuleStageIds: [],
    executionPolicyRevisionId: null,
    deliveryPolicyRevisionId: null,
    skillIds: [],
    toolIds: [],
    stages: Array.from({ length: input.stageCount }, (_, index) => ({
      id: uuid(index),
      slug: `stage-${index}`,
      name: `Stage ${index}`,
      description: "",
      promptTemplateMd: "Do the work.",
      anyoneCanApprove: true,
      approverMemberIds: [],
      previousStageIds: [],
    })),
  });
  const scope = { factory_id: "factory-1", workspace_id: "ws-1" };
  Object.assign(target.session, {
    current_stage_id: uuid(input.at),
    execute_pinned_definition: true,
    factory_definition_provenance: "pinned",
    factory_definition_revision_id: REVISION,
    github_repository_id: REPOSITORY,
    pipeline_id: PIPELINE,
    specification_stage_id: input.specification ? uuid(input.at) : null,
  });
  Object.assign(target.job, {
    stage_id: uuid(input.at),
    stage_name: `Stage ${input.at}`,
    stage_slug: `stage-${input.at}`,
  });
  database.rows("github_repositories")[0].id = REPOSITORY;
  database.rows("predecessor_approvals").push(...input.approvals);
  // Every generated world reuses one revision id for a different definition.
  resetPinnedFactoryExecutionCacheForTests();
  database.rows("factory_definition_revisions").push({
    ...scope,
    canonical_digest: canonicalDigest,
    definition_json: definitionJson,
    id: REVISION,
  });
  database.rows("session_factory_admission_inputs").push({
    ...scope,
    definition_revision_id: REVISION,
    github_repository_id: REPOSITORY,
    original_prompt_md: input.promptMd,
    original_title: input.title,
    session_id: "sess-1",
  });
  target.agent = async function* () {
    yield { finalOutput: input.artifact, summary: "Done", taskComplete: true, type: "completion" };
  };
  const { client } = database;
  const contextFunctions: Record<string, unknown> = {
    pin_factory_run_context: { run_id: "run-1" },
    read_factory_memory_context: [],
    read_factory_run_context_origin: { status: "fresh" },
    read_factory_workflow_delegated_scope: { status: "ordinary" },
    read_factory_workflow_triage_binding: null,
  };
  const frozenContexts: unknown[] = [];
  const rpc = (name: string, args: Row) => {
    if (name === "pin_factory_run_context") frozenContexts.push(args.p_manifest);
    if (!(name in contextFunctions)) {
      return (client.rpc as unknown as (name: string, args: Row) => unknown)(name, args);
    }
    const answer = Promise.resolve({ data: contextFunctions[name], error: null });
    return Object.assign(answer, {
      abortSignal: () => answer,
      maybeSingle: () => answer,
      single: () => answer,
    });
  };
  // Nobody wrote to the session's conversation or was asked for a clarification.
  const noMessages: PromiseLike<unknown> = Object.assign(
    Promise.resolve({ count: 0, data: [], error: null }),
    {
      abortSignal: () => noMessages,
      eq: () => noMessages,
      limit: () => noMessages,
      lte: () => noMessages,
      order: () => noMessages,
      select: () => noMessages,
    },
  );
  const from = (table: string) =>
    ["session_conversation_messages", "session_specification_clarifications"].includes(table)
      ? noMessages
      : (client.from as unknown as (table: string) => unknown)(table);
  return { admin: { ...client, from, rpc } as unknown as typeof client, frozenContexts, target };
}

beforeEach(() => {
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

const scenario = fc
  .record({
    artifactIsWide: fc.boolean(),
    promptMd: fc.stringMatching(/^[a-zé€ ]{1,40}$/).map((value) => `Do ${value}`),
    sizes: fc.array(fc.integer({ min: 1, max: 40_000 }), { maxLength: 2 }),
    stagesAfter: fc.integer({ min: 1, max: 2 }),
    title: fc.stringMatching(/^[a-zé€]{1,20}$/),
  })
  .chain((state) => {
    const room =
      BUDGET -
      Buffer.byteLength(state.title + state.promptMd) -
      state.sizes.reduce((sum, bytes) => sum + bytes, 0);
    return fc.record({
      artifactBytes: fc.oneof(
        fc.constantFrom(room, room + 1),
        fc.integer({ min: room + 1, max: room + 10_000 }),
        fc.integer({ min: 1, max: room }),
      ),
      // An earlier draft was published, so it fitted too.
      earlierDraft: fc.option(fc.integer({ min: 1, max: room }), { nil: undefined }),
      state: fc.constant(state),
    });
  });

describe("a pinned stage whose artifact a later stage carries", () => {
  // Fix: ab549b49 (#1031)
  it("publishes its artifact exactly when the title, prompt, other approved artifacts and it still pack into one run context", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ artifactBytes, earlierDraft, state }) => {
        const at = state.sizes.length;
        const approvals = state.sizes.map((bytes, stage) => approval(stage, text(bytes, false)));
        const artifact = text(artifactBytes, state.artifactIsWide);
        const { admin, target } = pinnedSession({
          approvals:
            earlierDraft === undefined
              ? approvals
              : [...approvals, approval(at, text(earlierDraft, false))],
          artifact,
          at,
          promptMd: state.promptMd,
          stageCount: at + 1 + state.stagesAfter,
          title: state.title,
        });
        current.world = target;

        const { result } = await processPipelineJob({ admin, job: target.job });

        // The next stage's attempt, had a reviewer approved this artifact.
        target.database.tables.predecessor_approvals = [...approvals, approval(at, artifact)];
        const next = await loadAttemptPredecessors(admin, "sess-1");
        let nextStageCanStart = true;
        try {
          packRunContext({
            conversation: { messages: [], olderOmitted: 0, throughSequence: 0 },
            requiredInputs: requiredRunContextInputs({
              feedback: null,
              predecessors: next.predecessors,
              predecessorText: next.promptArtifacts,
              sessionPrompt: { promptMd: state.promptMd, title: state.title },
            }),
            retrieval: { documents: [], receipts: [] },
          });
        } catch {
          nextStageCanStart = false;
        }
        expect({ published: target.artifacts.length === 1, result }).toEqual({
          published: nextStageCanStart,
          result: nextStageCanStart ? "success" : "error",
        });
      }),
      { numRuns: 40 },
    );
  });
});

describe("a pinned stage with a saved repository setup", () => {
  const savedSetup: Row = {
    build_command: "make build",
    env_key_suggestions: [],
    github_repository_id: REPOSITORY,
    install_command: null,
    package_manager: null,
    setup_notes: "",
    test_command: null,
    workspace_id: "ws-1",
  };

  it("gives the agent the current setup without adding it to the frozen run context", async () => {
    const attempt = async (setup: Row[]) => {
      const { admin, frozenContexts, target } = pinnedSession({
        approvals: [],
        artifact: "Done",
        at: 0,
        promptMd: "Do it",
        stageCount: 1,
        title: "Title",
      });
      current.world = target;
      target.database.rows("workspace_repository_profiles").push(...setup);
      const { result } = await processPipelineJob({ admin, job: target.job });
      expect(result).toBe("success");
      return { frozenContexts, prompt: target.prompt };
    };
    const saved = await attempt([savedSetup]);
    const unsaved = await attempt([]);
    expect(saved.prompt).toContain("Source: repo.setupProfile\n");
    expect(saved.prompt).toContain("\nBuild command: make build\n");
    expect(unsaved.prompt).not.toContain("repo.setupProfile");
    // A retry must match its frozen inputs exactly, and this setting can be corrected in between.
    expect(saved.frozenContexts).toHaveLength(1);
    expect(saved.frozenContexts).toEqual(unsaved.frozenContexts);
  });

  it.each([{ specification: true }, { specification: false }])(
    "reads the setup unless the stage is a specification (specification: $specification)",
    async ({ specification }) => {
      const { admin, target } = pinnedSession({
        approvals: [],
        artifact: "Done",
        at: 0,
        promptMd: "Do it",
        specification,
        stageCount: 1,
        title: "Title",
      });
      current.world = target;
      target.database.rows("workspace_repository_profiles").push(savedSetup);

      // Success proves the attempt got past the point where the setup is read.
      expect((await processPipelineJob({ admin, job: target.job })).result).toBe("success");
      expect(target.artifacts).toEqual(["Done"]);
      expect(target.steps.includes("select workspace_repository_profiles")).toBe(!specification);
      expect(target.prompt?.includes("repo.setupProfile")).toBe(!specification);
    },
  );
});

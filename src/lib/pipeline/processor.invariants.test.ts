import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent } from "@/lib/agent-runner/types";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { followUpSessionCommand } from "@/lib/sessions/follow-up-command";
import { Constants } from "@/lib/supabase/database.types";
import { runClaimedJob } from "@/worker/loop";
import { sweepStalledRuns } from "@/worker/stall-detector";

import { handleApproval } from "./approval";
import { processPipelineJob } from "./processor";
import { InMemoryDatabase, PipelineWorld, type Row } from "./processor-world.fixtures";
import { readEnvelopes } from "./prompt-envelopes.fixtures";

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
  loadRequiredWorkspaceSandboxConnection: async () => {
    await world().step("load sandbox connection");
    return {
      connection: {
        credentials: { projectId: "project-1", teamId: "team-1", token: "connection-token" },
        provider: "vercel",
        revision: "revision-1",
      },
      provider: "vercel",
    };
  },
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: () => world().step("check sandbox capabilities"),
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => {
    await world().step("mint repository token");
    return world().installationToken;
  },
}));
vi.mock("@/lib/factory-workflows/join-worker-runtime", () => ({
  processFactoryWorkflowJoinJob: async () => "ordinary",
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("./auto-approve-plan", () => ({ maybeAutoApprovePlanStage: async () => undefined }));
vi.mock("./canonical-pr-publisher", () => ({
  drainCanonicalPullRequests: async () => ({ failed: 0 }),
}));
vi.mock("@/lib/sandbox/checkout", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox/checkout")>()),
  checkoutSandboxCheckpoint: () => world().step("check out input"),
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

const START = "rpc start_session_job_attempt";
const TRIGGERS = Constants.public.Enums.agent_trigger_type;
const HISTORY_WRITES = ["rpc append_agent_run_event", "rpc touch_agent_run_activity"];

function run(
  target: PipelineWorld,
  options: Omit<Parameters<typeof processPipelineJob>[0], "admin" | "job"> = {},
) {
  current.world = target;
  return processPipelineJob({ admin: target.database.client, job: target.job, ...options });
}

/** Database calls report plain objects; providers throw errors. */
function failStep(name: string, message: string): never {
  if (/^(rpc|select|insert|update|upload) ?/.test(name)) throw { code: "XX000", message };
  throw new Error(message);
}

/** The steps of an undisturbed attempt after its run started. */
async function stepsOfStartedRun(options: Parameters<typeof run>[1]) {
  const clean = new PipelineWorld();
  const { result } = await run(clean, options);
  expect(result).toBe("success");
  return clean.steps.map((name, index) => ({ index, name })).slice(clean.steps.indexOf(START) + 1);
}

const plainWords = fc
  .array(fc.stringMatching(/^[a-z]{3,8}$/), { maxLength: 5, minLength: 1 })
  .map((words) => words.join(" "));
const deliverable = fc
  .tuple(fc.constantFrom("", "\n", "    "), plainWords, fc.constantFrom("", "\n"))
  .map(([before, text, after]) => `${before}# Plan\n\n${text}${after}`);
const activity: fc.Arbitrary<AgentEvent> = fc.oneof(
  plainWords.map((text) => ({ text, type: "text" as const })),
  plainWords.map((text) => ({ text, type: "progress" as const })),
  plainWords.map((input) => ({ input, tool: "Bash", type: "tool_use" as const })),
  plainWords.map((output) => ({
    output,
    status: "success" as const,
    tool: "Bash",
    type: "tool_result" as const,
  })),
  fc.nat({ max: 5000 }).map((inputTokens) => ({
    type: "usage" as const,
    usage: { inputTokens, outputTokens: 1 },
  })),
);
const completion = (
  taskComplete: fc.Arbitrary<boolean>,
  finalOutput: fc.Arbitrary<string | undefined>,
): fc.Arbitrary<AgentEvent> =>
  fc
    .record({
      finalOutput,
      summary: fc.oneof(fc.constantFrom("", "Claude Code session completed"), plainWords),
      taskComplete,
    })
    .map((fields) => ({ ...fields, type: "completion" as const }));
const anyCompletion = completion(
  fc.boolean(),
  fc.oneof(fc.constantFrom(undefined, "", " \n "), deliverable),
);
const agentError: fc.Arbitrary<AgentEvent> = plainWords.map((message) => ({
  message,
  type: "error",
}));
const anyStream = fc.array(
  fc.oneof(
    { arbitrary: activity, weight: 5 },
    { arbitrary: anyCompletion, weight: 3 },
    { arbitrary: agentError, weight: 1 },
  ),
  { maxLength: 10 },
);

const emit = (events: readonly AgentEvent[]) =>
  async function* () {
    yield* events;
  };

/** The processor stops reading at the first error the agent reports. */
function readUntilError(events: readonly AgentEvent[]) {
  const error = events.findIndex((event) => event.type === "error");
  return error < 0 ? events : events.slice(0, error + 1);
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a started run that hits an error", () => {
  const MISSING_CONTEXTS: Record<string, (database: InMemoryDatabase) => void> = {
    "archived repository": (database) => {
      database.rows("github_repositories")[0].is_archived = true;
    },
    "no installation": (database) => {
      database.tables.github_installations = [];
    },
    "no repository": (database) => {
      database.tables.github_repositories = [];
    },
    "suspended installation": (database) => {
      database.rows("github_installations")[0].suspended = true;
    },
  };

  async function endAll(captureOrderedEvents: boolean) {
    const ended: Array<{ cause: string; result: string | undefined; world: PipelineWorld }> = [];
    for (const { index, name } of await stepsOfStartedRun({ captureOrderedEvents })) {
      const failing = new PipelineWorld();
      failing.onStep = (_, at) => {
        if (at === index) failStep(name, "the disk is full");
      };
      const outcome = await run(failing, { captureOrderedEvents }).catch(() => undefined);
      ended.push({ cause: `${index} ${name}`, result: outcome?.result, world: failing });
    }
    for (const [cause, remove] of Object.entries(MISSING_CONTEXTS)) {
      const missing = new PipelineWorld();
      remove(missing.database);
      const { result } = await run(missing, { captureOrderedEvents });
      ended.push({ cause, result, world: missing });
    }
    return ended;
  }

  // Fix: 06722b25 (#122)
  it("always ends the run and takes the session out of generating, whichever step fails", async () => {
    for (const captureOrderedEvents of [true, false]) {
      const stuck = (await endAll(captureOrderedEvents)).filter(
        (attempt) =>
          !["error", "success"].includes(String(attempt.world.run?.status)) ||
          attempt.world.session.phase_status === "in_progress",
      );
      expect(stuck.map(({ cause }) => cause)).toEqual([]);
    }
  });

  // Fix: 0e5f5afe (#194)
  it("always leaves an error with the reason in run history when the attempt fails, whichever step fails", async () => {
    for (const captureOrderedEvents of [true, false]) {
      const failed = (await endAll(captureOrderedEvents)).filter(
        ({ result }) => result === "error",
      );
      expect(failed.length).toBeGreaterThan(20);
      const unexplained = failed.filter(({ world: { events, failures, messages } }) => {
        const reason = failures[0].message;
        return !(
          messages.some((row) => row.kind === "worker_error" && row.message_md.includes(reason)) ||
          events.some((row) => row.kind === "terminal" && row.payload.message === reason)
        );
      });
      expect(unexplained.map(({ cause }) => cause)).toEqual([]);
    }
  });
});

describe("the reported failure", () => {
  const thrown = fc
    .record({ message: plainWords, shape: fc.nat({ max: 4 }) })
    .map(({ message, shape }) => ({
      message,
      value: [
        new Error(message),
        new TypeError(message),
        { message },
        { code: "23514", details: null, hint: null, message },
        Object.assign(Object.create(null) as object, { message }),
      ][shape],
    }));

  /** Steps whose failure is reported in fixed words, because the cause may quote private data. */
  const FIXED_REPORTS: Record<string, string> = {
    "capture working tree": "Source checkpoint could not be recorded.",
    "prepare delivery": "Source checkpoint could not be recorded.",
    "select delivery_policies": "Validation policy is unavailable.",
    "select workspace_secrets": "Wallie could not load the workspace secrets for this run.",
  };

  // Fix: 06722b25 (#122)
  it("contains the message of whatever a step threw, Error instance or not, unless that step has a fixed report", async () => {
    const steps = await stepsOfStartedRun({});
    await fc.assert(
      fc.asyncProperty(thrown, fc.constantFrom(...steps), async ({ message, value }, step) => {
        const target = new PipelineWorld();
        target.onStep = (_, index) => {
          if (index === step.index) throw value;
        };
        const outcome = await run(target).then(
          ({ result }) => result,
          (error: unknown) => error,
        );

        // Some steps are optional, and the last one runs after the run succeeded.
        if (outcome === "success" || outcome === value) return;
        const reported = expect.stringContaining(FIXED_REPORTS[step.name] ?? message) as string;
        expect(target.failures.map((failure) => failure.message)).toEqual([reported]);
        expect(target.messages.map((row) => row.message_md)).toEqual([reported]);
      }),
      { numRuns: 200 },
    );
  });

  it("can always be stored and keeps its automatic retry, whatever characters the agent's error has or loses at a cut", async () => {
    const piece = fc.constantFrom("exit 1", "\ud83d\ude00", "\ud83d", "\ude00", "\0", " ");
    await fc.assert(
      fc.asyncProperty(
        // The diagnostic in run history is cut at 1,000 characters.
        fc.oneof(fc.constant(0), fc.integer({ min: 960, max: 1_000 })),
        fc.array(piece, { minLength: 1, maxLength: 20 }),
        async (padding, pieces) => {
          const message = `claude CLI exited: ${"x".repeat(padding)}${pieces.join("")}`;
          const target = new PipelineWorld();
          target.agent = emit([{ message, type: "error" }]);
          await run(target, { captureOrderedEvents: false });
          expect(target.failures).toHaveLength(1);
          expect(target.failures[0].retry).toBe(true);
          const stored = [
            target.failures[0].message,
            ...target.messages.map((row) => row.message_md),
          ];
          expect(stored).toHaveLength(2);
          for (const text of stored) {
            expect(text).toContain("claude CLI exited:");
            // PostgREST refuses a lone surrogate, and Postgres text a NUL.
            expect(text.isWellFormed()).toBe(true);
            expect(text).not.toContain("\0");
          }
        },
      ),
      {
        numRuns: 60,
        examples: [
          [0, ["\ud83d"]],
          [0, ["\0"]],
        ],
      },
    );
  });

  // Fix: 06722b25 (#122)
  it.each(["approval", "follow-up"] as const)(
    "contains the message of whatever preparing the next run threw (%s)",
    async (command) => {
      await fc.assert(
        fc.asyncProperty(thrown, async ({ message, value }) => {
          const { client: admin } = new InMemoryDatabase({}, {}, () => {
            throw value;
          });
          const target = {
            admin,
            expectedArtifactId: "artifact-1",
            expectedStageId: "stage-build",
            expectedWorkspaceId: "ws-1",
            sessionId: "sess-1",
            version: 1,
          };
          const result =
            command === "approval"
              ? await handleApproval({
                  ...target,
                  approverMemberId: "member-1",
                  expectedReviewRevision: 1,
                })
              : await followUpSessionCommand({
                  ...target,
                  factoryId: "factory-1",
                  feedbackText: "Try again",
                  requestedByMemberId: "member-1",
                });

          expect(result).toMatchObject({ error: message, success: false });
        }),
      );
    },
  );

  // Fix: ea034db8 (#665)
  it("and the sandbox stop log never contain a secret the run holds, wherever it appears in an error", async () => {
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    const secret = fc.stringMatching(/^[A-Za-z0-9]{12,30}$/);
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(secret, { maxLength: 4, minLength: 4 }),
        fc.array(fc.oneof(plainWords, fc.nat({ max: 3 })), { maxLength: 6, minLength: 1 }),
        fc.boolean(),
        async (secrets, parts, reportsError) => {
          const [installationToken, workspaceSecret, credential, refreshed] = secrets;
          const target = new PipelineWorld();
          target.installationToken = installationToken;
          target.database.tables.workspace_secrets = [
            {
              encrypted_value: encryptSecretValue(workspaceSecret),
              key: "DATABASE_PASSWORD",
              workspace_id: "ws-1",
            },
          ];
          const text = parts.map((part) => (typeof part === "number" ? secrets[part] : part));
          const message = `Command failed: ${text.join("")} ${secrets.join("/")}`;
          target.agent = async function* (input) {
            input.onSensitiveValue?.(credential);
            input.onSensitiveValue?.(refreshed);
            if (reportsError) yield { message, type: "error" };
            throw new Error(message);
          };
          target.stopSandbox = async () => {
            // The stop log does not redact the repository token, so it is left out here.
            throw new Error(message.replaceAll(installationToken, "***"));
          };
          vi.mocked(console.error).mockClear();
          await run(target, { captureOrderedEvents: false });

          const surfaces = {
            diagnostic: target.messages.map((row) => row.message_md).join("\n"),
            failure: target.failures.map((failure) => failure.message).join("\n"),
            log: JSON.stringify(vi.mocked(console.error).mock.calls),
          };
          const leaks = Object.entries(surfaces).flatMap(([surface, stored]) =>
            secrets.some((value) => stored.includes(value)) ? [surface] : [],
          );
          expect(leaks).toEqual([]);
          for (const stored of Object.values(surfaces)) expect(stored).toContain("Command failed");
        },
      ),
    );
  });
});

describe("the agent's output", () => {
  // Fix: 2e83c3e8 (#614)
  it("is published only as the deliverable the agent declared, and never when it declared none", async () => {
    await fc.assert(
      fc.asyncProperty(anyStream, async (events) => {
        const target = new PipelineWorld();
        target.agent = emit(events);
        const completions = events.flatMap((event) => (event.type === "completion" ? [event] : []));
        const declared = completions.findLast(
          (event) => event.taskComplete && event.finalOutput?.trim(),
        )?.finalOutput;
        const succeeded =
          !events.some((event) => event.type === "error") && completions.at(-1)?.taskComplete;

        await run(target);

        expect(target.artifacts).toEqual(succeeded && declared ? [declared] : []);
      }),
      { numRuns: 200 },
    );
  });

  // Fix: cfa1705e (#125)
  it("without a deliverable fails the stage for missing output, whatever the runner's summaries say", async () => {
    const withoutDeliverable = completion(
      fc.constant(true),
      fc.constantFrom(undefined, "", " \n "),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(activity, withoutDeliverable), { maxLength: 8 }),
        withoutDeliverable,
        async (events, last) => {
          const target = new PipelineWorld();
          target.agent = emit([...events, last]);
          const { result } = await run(target);

          expect(target.artifacts).toEqual([]);
          expect(result).toBe("error");
          expect(target.failures).toEqual([
            expect.objectContaining({
              message: expect.stringContaining("Build supplied no final deliverable") as string,
              retry: false,
            }),
          ]);
        },
      ),
    );
  });

  // Fix: 2e83c3e8 (#614)
  it("is recorded in order up to the end of the stream or its first error, whether or not the run fails", async () => {
    const historyEntry = (event: AgentEvent) => {
      switch (event.type) {
        case "tool_use":
          return ["tool_call", event.input];
        case "tool_result":
          return ["tool_result", event.output];
        case "usage":
          return ["usage", event.usage.inputTokens];
        case "completion":
          return ["terminal", event.summary];
        case "error":
          return ["terminal", event.message];
        case "text":
        case "progress":
          return [event.type, event.text];
        default:
          throw new Error(`The generator does not produce ${event.type}.`);
      }
    };
    await fc.assert(
      fc.asyncProperty(anyStream, async (events) => {
        const target = new PipelineWorld();
        target.agent = emit(events);
        await run(target);

        const started = target.events.findIndex((row) => row.payload.text === "Starting agent…");
        const expected = readUntilError(events).map(historyEntry);
        const recorded = target.events
          .slice(started + 1, started + 1 + expected.length)
          .map(({ kind, payload }) => [
            kind,
            payload.text ??
              payload.input ??
              payload.output ??
              payload.inputTokens ??
              payload.summary ??
              payload.message,
          ]);
        expect(recorded).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 8f359e35 (#176)
  it.each([
    { captureOrderedEvents: true, records: "the event" },
    { captureOrderedEvents: false, records: "only the activity" },
  ])(
    "is never published after the database refused to record $records",
    async ({ captureOrderedEvents }) => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(activity, { maxLength: 6 }),
          fc.nat(),
          plainWords,
          async (events, position, message) => {
            const target = new PipelineWorld();
            const stream: AgentEvent[] = [
              ...events,
              { finalOutput: "Done", summary: "", taskComplete: true, type: "completion" },
            ];
            let agentStarted = false;
            target.agent = async function* () {
              agentStarted = true;
              yield* stream;
            };
            // Ordered capture also records the end of the stream.
            const writes = stream.length + (captureOrderedEvents ? 1 : 0);
            let write = 0;
            target.onStep = (name) => {
              if (agentStarted && HISTORY_WRITES.includes(name) && write++ === position % writes) {
                failStep(name, message);
              }
            };
            const { result } = await run(target, { captureOrderedEvents });

            expect({ artifacts: target.artifacts, result }).toEqual({
              artifacts: [],
              result: "error",
            });
            expect(target.failures[0].message).toBe(message);
          },
        ),
      );
    },
  );

  // Fix: 3ff6f36b (#142)
  it.each([true, false])(
    "refreshes the run's activity before the next event is read (ordered capture %s)",
    async (captureOrderedEvents) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.tuple(fc.oneof(activity, anyCompletion), fc.integer({ max: 3_600_000, min: 1 })),
            {
              minLength: 1,
            },
          ),
          async (timeline) => {
            const target = new PipelineWorld();
            const lags: number[] = [];
            target.agent = async function* () {
              for (const [event, quietMs] of timeline) {
                vi.setSystemTime(Date.now() + quietMs);
                yield event;
                lags.push(Date.now() - Date.parse(String(target.run?.last_activity_at)));
              }
            };
            await run(target, { captureOrderedEvents });

            expect(lags).toEqual(timeline.map(() => 0));
          },
        ),
      );
    },
  );
});

describe("a successful run", () => {
  // Fix: 8f359e35 (#176)
  it("stores one completion message naming the stage, whatever the runner's summary says", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ maxLength: 30, minLength: 1, unit: "grapheme" }),
        fc.oneof(fc.constantFrom("", "Codex session completed"), fc.string({ maxLength: 40 })),
        fc.boolean(),
        async (stageName, summary, captureOrderedEvents) => {
          const target = new PipelineWorld({ stageName });
          target.agent = emit([
            { finalOutput: "The deliverable", summary, taskComplete: true, type: "completion" },
          ]);
          const { result } = await run(target, { captureOrderedEvents });

          expect(result).toBe("success");
          expect(target.messages.filter((row) => row.kind === "worker_completion")).toEqual([
            expect.objectContaining({ message_md: `${stageName} run completed` }),
          ]);
        },
      ),
    );
  });
});

describe("a sandbox whose run is canceled while it is created", () => {
  // Fix: 9675f38a (#198)
  it.each(["fake", "vercel"] as const)(
    "is never attached to the ended run and is stopped or kept for recovery (%s)",
    async (sandboxProvider) => {
      const clean = new PipelineWorld();
      clean.sandboxProvider = sandboxProvider;
      await run(clean);
      const lastSetupStep = clean.steps.indexOf("rpc pin_session_attempt_manifest");

      let created = 0;
      for (let at = clean.steps.indexOf(START) + 1; at <= lastSetupStep; at++) {
        for (const retainsLateSandbox of [false, true]) {
          const target = new PipelineWorld();
          target.sandboxProvider = sandboxProvider;
          target.retainsLateSandbox = retainsLateSandbox;
          let sandboxAtCancel: unknown;
          target.onStep = (_, index) => {
            if (index !== at) return;
            target.cancel();
            sandboxAtCancel = target.run?.sandbox_id;
          };
          await run(target);

          const moment = `canceled before ${clean.steps[at]}`;
          created += target.createdSandboxes.length;
          expect(target.run, moment).toMatchObject({
            sandbox_id: sandboxAtCancel,
            status: "canceled",
          });
          const settled = [...target.stoppedSandboxes, ...target.retainedSandboxes];
          expect(
            target.createdSandboxes.filter((id) => !settled.includes(id)),
            moment,
          ).toEqual([]);
        }
      }
      expect(created).toBeGreaterThan(4);
    },
  );

  // Fix: 323899aa (#1148)
  it("is stopped with a log naming the run, the sandbox and the reason when the database cannot record it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ code: fc.string({ maxLength: 6 }), message: fc.string({ minLength: 1 }) }),
        async (error) => {
          const target = new PipelineWorld();
          target.onStep = (name) => {
            if (name === "create sandbox") target.cancel();
            if (name === "rpc record_late_factory_workflow_sandbox") throw error;
          };
          vi.mocked(console.error).mockClear();
          await run(target);

          expect(vi.mocked(console.error).mock.calls).toEqual([
            [expect.any(String), { error: error.message, runId: "run-1", sandboxId: "sandbox-1" }],
          ]);
          expect(target.stoppedSandboxes).toEqual(["sandbox-1"]);
        },
      ),
    );
  });
});

describe("a failed read", () => {
  // Fix: 323899aa (#1148)
  it("of the GitHub installation is the reported failure and never a missing installation", async () => {
    await fc.assert(
      fc.asyncProperty(plainWords, fc.string({ maxLength: 8 }), async (message, code) => {
        const target = new PipelineWorld();
        target.onStep = (name) => {
          if (name === "select github_installations") throw { code, message };
        };
        const { result } = await run(target);

        expect(result).toBe("error");
        expect(target.failures[0].message).toMatch(/^Could not load the GitHub installation/);
        expect(target.failures[0].message).toContain(message);
        expect(target.failures[0].message).not.toContain("No GitHub installation");
      }),
    );
  });

  // Fix: 323899aa (#1148)
  it("of the retry limit records no failure, and a successful read records the configured limit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.nat({ max: 10 }), { nil: undefined }),
        fc.option(fc.record({ code: fc.string(), message: plainWords }), { nil: undefined }),
        async (configured, readError) => {
          const target = new PipelineWorld();
          target.database.tables.workspace_agent_config = target.database
            .rows("workspace_agent_config")
            .filter((row) => row.key !== "max_retries")
            .concat(
              configured === undefined
                ? []
                : [{ key: "max_retries", value_json: configured, workspace_id: "ws-1" }],
            );
          let agentFailed = false;
          target.agent = async function* () {
            agentFailed = true;
            yield { message: "The build broke", type: "error" };
          };
          target.onStep = (name) => {
            if (agentFailed && readError && name === "select workspace_agent_config") {
              throw readError;
            }
          };
          const outcome = await run(target).then(
            ({ result }) => result,
            (error: unknown) => error,
          );

          if (readError) expect(outcome).toHaveProperty("cause", readError);
          expect(target.failures.map(({ maxRetries }) => maxRetries)).toEqual(
            // A workspace that never chose a limit gets 3.
            readError ? [] : [configured ?? 3],
          );
        },
      ),
    );
  });
});

describe("a stage failure the database did not record", () => {
  const unrecorded = {
    "retry limit read": "select workspace_agent_config",
    "failure record": "rpc fail_session_job_attempt",
  };

  it("keeps the attempt for stall recovery, which retries it exactly while the workspace's limit allows", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.values(unrecorded), null),
        fc.integer({ min: 1, max: 5 }),
        fc.nat({ max: 5 }),
        plainWords,
        async (failing, attempt, limit, message) => {
          const target = new PipelineWorld();
          target.job.attempt_count = attempt;
          target.database
            .rows("workspace_agent_config")
            .find((row) => row.key === "max_retries")!.value_json = limit;
          let agentFailed = false;
          target.agent = async function* () {
            agentFailed = true;
            yield { message: "The build broke", type: "error" };
          };
          // The database recovers at once: only the first call after the stage failed is lost.
          let lost = false;
          target.onStep = (name) => {
            if (!agentFailed || lost || name !== failing) return;
            lost = true;
            throw { code: "57014", message };
          };
          current.world = target;
          await runClaimedJob(target.database.client, target.job, { captureOrderedEvents: false });

          expect(lost).toBe(failing !== null);
          expect(target.stoppedSandboxes).toEqual(target.createdSandboxes);
          if (failing) {
            expect(target.job.status).toBe("running");
            expect(target.run?.status).toBe("running");
          }
          await sweepStalledRuns(target.database.client, 0);
          expect(target.job.status).toBe(attempt < limit ? "queued" : "error");
          expect(target.run?.status).toBe("error");
          expect(target.failures).toHaveLength(1);
        },
      ),
    );
  });

  it("still ends the attempt when the failure may not be retried", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.values(unrecorded)),
        plainWords,
        async (failing, message) => {
          const target = new PipelineWorld();
          let agentDone = false;
          // The agent completed without any reviewable output.
          target.agent = async function* () {
            agentDone = true;
            yield { finalOutput: "", summary: "", taskComplete: true, type: "completion" };
          };
          let lost = false;
          target.onStep = (name) => {
            if (!agentDone || lost || name !== failing) return;
            lost = true;
            throw { code: "57014", message };
          };
          current.world = target;
          await runClaimedJob(target.database.client, target.job, { captureOrderedEvents: false });

          expect(lost).toBe(true);
          expect(target.job.status).toBe("error");
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe("the stage prompt", () => {
  /** The first column of the table of template variables. */
  const documented = readFileSync(
    new URL("../../../docs/architecture/agent-harness.md", import.meta.url),
    "utf8",
  )
    .split(/^\| Variable .*\n.*\n/m)[1]
    .split("\n\n")[0]
    .split("\n")
    .map((row) => row.split("|")[1].trim().slice(1, -1).replace("<slug>", "plan"));

  // Fix: de94f57a (#558)
  it("renders every documented template variable with the session's own value", async () => {
    expect(documented.length).toBeGreaterThan(8);
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.stringMatching(/^[a-z]{12}$/), { maxLength: 7, minLength: 7 }),
        fc.nat({ max: 20 }),
        async ([owner, name, defaultBranch, title, prompt, feedback, plan], rejections) => {
          const values: Record<string, string> = {
            "artifact.previousStages.plan": plan,
            "attempt.feedback": feedback,
            "attempt.number": String(rejections + 1),
            "repo.defaultBranch": defaultBranch,
            "repo.fullName": `${owner}/${name}`,
            "repo.name": name,
            "session.prompt": prompt,
            "session.stageSlug": "build",
            "session.title": title,
          };
          const target = new PipelineWorld();
          const { database } = target;
          Object.assign(target.session, { prompt_md: prompt, rejection_count: rejections, title });
          Object.assign(database.rows("github_repositories")[0], {
            default_branch: defaultBranch,
            full_name: `${owner}/${name}`,
          });
          database.rows("pipeline_stages")[0].prompt_template_md = documented
            .map((variable) => `[${variable}] {{${variable}}} [/${variable}]`)
            .join("\n");
          database.rows("session_artifact_feedback").push({
            feedback_text: feedback,
            session_id: "sess-1",
            stage_id: "stage-build",
            target_version: 1,
          });
          database.rows("predecessor_approvals").push({
            approval_receipt_id: "receipt-1",
            artifact_digest: createHash("sha256").update(plan).digest("hex"),
            artifact_id: "artifact-1",
            artifact_text: plan,
            artifact_version: 1,
            current_stage_slug: "plan",
            stage_id: "stage-plan",
            stage_slug: "plan",
          });
          await run(target);

          const wrong = documented.filter((variable) => {
            const rendered = target.prompt
              ?.split(`[${variable}] `)[1]
              ?.split(` [/${variable}]`)[0]
              // An untrusted value is the line before its END marker.
              .replace(/^<<<\w+_BEGIN>>>[^]*?([^\n]*)\n<<<\w+_END>>>$/, "$1");
            return !values[variable] || rendered !== values[variable];
          });
          expect(wrong, "variables without the session's value").toEqual([]);
        },
      ),
    );
  });

  // Fix: 9411e1b4 (#690)
  it("uses the feedback bound to the job once the attempt has started, not what was stored before", async () => {
    const feedbackState = fc.record({
      batch: fc.boolean(),
      note: fc.boolean(),
      text: plainWords,
    });
    const store = (
      database: InMemoryDatabase,
      state: { batch: boolean; note: boolean; text: string },
      when: string,
    ) => {
      const owner = { session_id: "sess-1", stage_id: "stage-build", workspace_id: "ws-1" };
      const { tables } = database;
      tables.artifact_feedback_batch_jobs = state.batch
        ? [{ ...owner, batch_id: "batch-1", job_id: "job-1" }]
        : [];
      tables.artifact_feedback_batches = state.batch
        ? [{ ...owner, id: "batch-1", rendered_feedback_text: `${when} batch ${state.text}` }]
        : [];
      tables.session_artifact_feedback = state.note
        ? [{ ...owner, feedback_text: `${when} note ${state.text}`, target_version: 1 }]
        : [];
    };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TRIGGERS),
        feedbackState,
        feedbackState,
        async (trigger, before, after) => {
          const target = new PipelineWorld({ trigger });
          target.database.rows("pipeline_stages")[0].prompt_template_md =
            "[feedback]{{attempt.feedback}}";
          store(target.database, before, "early");
          target.onStart = () => store(target.database, after, "bound");
          await run(target);

          const { envelopes } = readEnvelopes(target.prompt ?? "");
          const shown = envelopes
            .filter((body) => body.startsWith("\nSource: attempt.feedback\n"))
            .map((body) => body.trimEnd().split("\n").at(-1));
          const bound = after.batch ? "batch" : after.note ? "note" : undefined;
          expect(shown).toEqual(bound ? [`bound ${bound} ${after.text}`] : []);
        },
      ),
    );
  });

  // Fix: 01bd65a4 (#1185)
  it("of a manual Retry quotes the preceding failed job's error only as untrusted data, and no other trigger sees it", async () => {
    const history = fc.array(
      fc.record({
        error: fc.option(
          fc
            .tuple(plainWords, fc.constantFrom(1, 1200))
            .map(([text, repeat]) => `earlier failure: ${text} `.repeat(repeat).trim()),
          { nil: null },
        ),
        minutesBefore: fc.integer({ max: 500, min: 1 }),
        status: fc.constantFrom("error", "success", "canceled"),
      }),
      { maxLength: 4 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constant("manual_retry" as const), fc.constantFrom(...TRIGGERS)),
        fc.uniqueArray(
          history.chain((rows) => fc.constantFrom(...rows, null)),
          {
            maxLength: 4,
            selector: (row) => row?.minutesBefore ?? null,
          },
        ),
        async (trigger, rows) => {
          const jobs = rows.flatMap((row) => (row ? [row] : []));
          const target = new PipelineWorld({ trigger });
          target.database.rows("agent_jobs").push(
            ...jobs.map(
              (row, index): Row => ({
                created_at: new Date(
                  Date.parse(target.job.created_at) - row.minutesBefore * 60_000,
                ).toISOString(),
                id: `job-0${index}`,
                last_error: row.error,
                session_id: "sess-1",
                stage_id: "stage-build",
                status: row.status,
                workspace_id: "ws-1",
              }),
            ),
          );
          const [preceding] = jobs.toSorted((a, b) => a.minutesBefore - b.minutesBefore);
          const error =
            trigger === "manual_retry" && preceding?.status === "error" ? preceding.error : null;
          await run(target);

          const { control, envelopes } = readEnvelopes(target.prompt ?? "");
          expect(control).not.toContain("earlier failure");
          const quoted = envelopes.filter((body) => body.includes("earlier failure"));
          expect(quoted).toHaveLength(error ? 1 : 0);
          if (error) {
            expect(quoted[0]).toMatch(/^\nSource: retry\.previousFailure\n/);
            expect(quoted[0]).toContain(error.slice(0, 1000));
            expect(quoted[0].length).toBeLessThan(5000);
          }
        },
      ),
    );
  });
});

describe("an agent stopped at its cutoff", () => {
  const MINUTE = 60_000;

  // Fix: cc80dc46 (#1034)
  it("leaves its whole tree for Retry once it confirmed it stopped, and otherwise the last committed backup", async () => {
    const edit = fc.oneof(fc.constant(""), fc.stringMatching(/^[a-z]{1,6}$/));
    await fc.assert(
      fc.asyncProperty(
        fc.record({ early: edit, late: edit, uncommitted: edit }),
        fc.constantFrom("confirms", "cannot confirm", "never answers"),
        async (edits, stop) => {
          vi.useFakeTimers();
          const target = new PipelineWorld();
          const aborted = (signal?: AbortSignal) =>
            new Promise<never>((_, reject) => {
              signal?.addEventListener("abort", () => reject(signal.reason as Error), {
                once: true,
              });
            });
          const running = Promise.withResolvers<void>();
          target.agent = (input) => ({
            [Symbol.asyncIterator]: () => {
              target.tree.committed = edits.early;
              running.resolve();
              return {
                next: () => aborted(input.signal),
                return: () =>
                  stop === "confirms"
                    ? Promise.resolve({ done: true, value: undefined })
                    : stop === "cannot confirm"
                      ? Promise.reject(new Error("The agent process is still running."))
                      : new Promise(() => undefined),
              };
            },
          });
          const attempt = run(target, {
            deadlineAt: new Date(Date.now() + 30 * MINUTE).toISOString(),
          });
          await running.promise;
          // Committed source is backed up a minute before the cutoff at 20 minutes.
          await vi.advanceTimersByTimeAsync(19.5 * MINUTE);
          target.tree.committed += edits.late;
          target.tree.uncommitted = edits.uncommitted;
          await vi.advanceTimersByTimeAsync(10 * MINUTE);
          const { result } = await attempt;

          const saved =
            stop === "confirms" ? { ...target.tree } : { committed: edits.early, uncommitted: "" };
          expect(result).toBe("error");
          expect(target.artifacts).toEqual([]);
          expect(JSON.parse(target.retryCheckpoint ?? "null")).toEqual(
            saved.committed || saved.uncommitted ? saved : null,
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("the setup saved for the session's repository", () => {
  const profile = (id: string, installCommand: string): Row => ({
    build_command: null,
    env_key_suggestions: ["DATABASE_URL"],
    github_repository_id: id,
    install_command: installCommand,
    is_primary: id !== "repo-1",
    package_manager: null,
    setup_notes: "Start the database. {{session.title}}",
    test_command: "make test",
    workspace_id: "ws-1",
  });

  it("reaches the agent as data, from that repository's own profile", async () => {
    const target = new PipelineWorld();
    target.database
      .rows("workspace_repository_profiles")
      .push(profile("repo-2", "make other"), profile("repo-1", "make install"));
    expect((await run(target)).result).toBe("success");

    const { control, envelopes } = readEnvelopes(target.prompt ?? "");
    expect(control).toContain("## Saved repository setup");
    expect(control).not.toContain("make install");
    expect(envelopes.filter((body) => body.includes("Source: repo.setupProfile"))).toEqual([
      expect.stringContaining(
        [
          "Install command: make install",
          "Test command: make test",
          "Environment variable names: DATABASE_URL",
          "Setup notes:",
          "Start the database. {{session.title}}",
        ].join("\n"),
      ),
    ]);
    expect(target.prompt).not.toContain("make other");
  });

  it("is absent from the prompt when nothing is saved", async () => {
    const target = new PipelineWorld();
    expect((await run(target)).result).toBe("success");
    expect(target.prompt).not.toContain("Saved repository setup");
  });
});

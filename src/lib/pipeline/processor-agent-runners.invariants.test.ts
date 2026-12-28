import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  codexCredential,
  findLaunch,
  stdout,
  transport,
} from "@/lib/agent-runner/runner-launch.fixtures";
import { isOpenCodeCatalogRefresh } from "@/lib/agent-runner/test-helpers";
import type { AgentEvent } from "@/lib/agent-runner/types";
import { CODEX_CREDENTIAL_TYPES, type CodexCredentialType } from "@/lib/codex/contracts";
import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecOptions } from "@/lib/sandbox/types";

import { processPipelineJob } from "./processor";
import { PipelineWorld } from "./processor-world.fixtures";

const SECRET = "CREATORS2PERSONAL3CREDENTIAL";
/** The world of the current run, its sandbox and whether its creator may still lend a credential. */
const current = vi.hoisted(() => ({
  authorized: true,
  codexType: "platform_api_key" as CodexCredentialType,
  sandbox: undefined as unknown,
  scriptedAgent: false,
  world: undefined as unknown,
}));
const world = () => current.world as PipelineWorld;

/** The database's answer to a credential read at this moment. */
async function readCredential() {
  if (!current.authorized) throw new Error("The session has no active owner with a credential.");
  return { secret: SECRET };
}

vi.mock("@/lib/agent-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agent-runner")>();
  return {
    ...actual,
    createAgentRunner: (...input: Parameters<typeof actual.createAgentRunner>) =>
      current.scriptedAgent ? world().createRunner() : actual.createAgentRunner(...input),
  };
});
vi.mock("@/lib/claude-code/tokens", () => ({ getClaudeCodeCredentialForSession: readCredential }));
vi.mock("@/lib/codex/tokens", () => ({
  createCodexChatGptAuthStore: () => ({
    loadChatGptAuth: async () => codexCredential("chatgpt_auth_json", SECRET),
    markChatGptAuthReconnectRequired: async () => undefined,
    persistChatGptAuthJson: async () => true,
  }),
  getCodexCredentialForSession: async () =>
    codexCredential(current.codexType, (await readCredential()).secret),
}));
vi.mock("@/lib/cursor/tokens", () => ({
  getCursorCredentialForSession: async () => ({
    ...(await readCredential()),
    expiresAt: "2027-01-01T00:00:00.000Z",
    generation: "generation-1",
    userId: "user-1",
  }),
  markCursorReconnectRequired: async () => undefined,
}));
vi.mock("@/lib/opencode/tokens", () => ({
  getOpenCodeAuthForSession: async (_admin: unknown, _session: unknown, model: string) => {
    const credential = await readCredential();
    return { credential, providerCredentials: { [model.split("/")[0]]: credential } };
  },
  getPiCredentialForSession: readCredential,
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: async (input: Parameters<PipelineWorld["createSandbox"]>[0]) => {
    await world().createSandbox(input);
    return current.sandbox;
  },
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
  mintSandboxRepositoryToken: async () => {
    await world().step("mint repository token");
    return world().installationToken;
  },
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

/** Reports every operation as a step of the attempt, and keeps those that carry the credential. */
class ObservedSandbox extends FakeSandbox {
  readonly deliveries: number[] = [];

  constructor(private readonly target: PipelineWorld) {
    super();
  }

  private async observe(name: string, payload: unknown) {
    if (JSON.stringify(payload).includes(SECRET)) this.deliveries.push(this.target.steps.length);
    await this.target.step(name);
  }

  override async exec(cmd: string, args: string[], opts: SandboxExecOptions = {}) {
    await this.observe(`sandbox exec ${cmd}`, [args, opts.env ?? {}]);
    return super.exec(cmd, args, opts);
  }

  override async writeFile(path: string, data: string | Buffer, opts: { mode?: number } = {}) {
    await this.observe(`sandbox write ${path}`, data.toString());
    return super.writeFile(path, data, opts);
  }
}

function prepare(provider: string) {
  const target = new PipelineWorld();
  target.database.rows("workspace_agent_config")[0].value_json = provider;
  const sandbox = new ObservedSandbox(target);
  Object.assign(current, { authorized: true, sandbox, scriptedAgent: false, world: target });
  return { sandbox, target };
}
const run = (target: PipelineWorld) =>
  processPipelineJob({ admin: target.database.client, job: target.job });

const words = fc
  .array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 4, minLength: 1 })
  .map((parts) => parts.join(" "));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a creator's credential", () => {
  // Fix: 21de1508 (#534)
  it.each([
    ["claude-code", "platform_api_key"],
    ...CODEX_CREDENTIAL_TYPES.map((type) => ["codex", type]),
    ["cursor", "platform_api_key"],
    ["opencode", "platform_api_key"],
    ["pi", "platform_api_key"],
  ] as Array<[string, CodexCredentialType]>)(
    "withdrawn at any step before its delivery never reaches the sandbox of a %s run (%s)",
    async (provider, codexType) => {
      current.codexType = codexType;
      const attempt = async (withdrawnAt: number) => {
        const { sandbox, target } = prepare(provider);
        target.onStep = (_, index) => {
          if (index === withdrawnAt) current.authorized = false;
        };
        await run(target);
        return { deliveries: sandbox.deliveries, steps: target.steps };
      };

      const undisturbed = await attempt(-1);
      const [delivery] = undisturbed.deliveries;
      expect(delivery).toBeGreaterThan(0);
      expect(undisturbed.steps.slice(0, delivery)).toEqual(
        expect.arrayContaining(["create sandbox", "sandbox exec mkdir"]),
      );
      const leaks: string[] = [];
      for (let step = 0; step < delivery; step += 1) {
        const { deliveries, steps } = await attempt(step);
        if (deliveries.some((index) => index > step)) leaks.push(steps[step]);
      }
      expect(leaks).toEqual([]);
    },
  );
});

type Echo = (text: string) => unknown;
const shellCall = (body: unknown, subtype: string) => ({
  call_id: "call-1",
  subtype,
  tool_call: { shellToolCall: body },
  type: "tool_call",
});
const assistant: Echo = (text) => ({
  message: { content: [{ text, type: "text" }] },
  type: "assistant",
});
const finished: Echo = (text) => ({ result: text, subtype: "success", type: "result" });

describe("a Cursor run", () => {
  // Fix: 133a1387 (#388)
  it("stores the GitHub installation token nowhere, wherever Cursor echoes it", async () => {
    const deliverable = finished("# Deliverable");
    const echoes: Array<(text: string) => unknown[]> = [
      (text) => [finished(text)],
      (text) => [assistant(text), deliverable],
      (text) => [{ is_error: true, result: text, type: "result" }],
      (text) => [shellCall({ args: { command: text } }, "started"), deliverable],
      (text) => [
        shellCall({ args: {}, result: { success: { stdout: text } } }, "completed"),
        deliverable,
      ],
      (text) => [
        shellCall({ args: {}, result: { error: { message: text } } }, "completed"),
        deliverable,
      ],
    ];
    const token = fc.string({
      maxLength: 60,
      minLength: 20,
      unit: fc.constantFrom(..."ABCDEFGHJKLMNPQRSTUVWXYZ23456789"),
    });
    await fc.assert(
      fc.asyncProperty(
        token,
        fc.constantFrom(...echoes, undefined),
        fc.oneof(fc.nat({ max: 30 }), fc.integer({ max: 499, min: 470 })),
        async (installationToken, echo, before) => {
          const { sandbox, target } = prepare("cursor");
          target.installationToken = installationToken;
          const text = `${"x".repeat(before)}${installationToken} was printed`;
          sandbox.scriptExec(
            (call) => findLaunch([call], "$cursor_bin") !== undefined,
            echo
              ? stdout(
                  echo(text).map((line) => JSON.stringify(line)),
                  {
                    cuts: [],
                    finalNewline: true,
                  },
                )
              : [{ data: text, stream: "stderr" }],
            { exitCode: echo ? 0 : 1 },
          );
          await run(target);

          const { tables } = target.database;
          const stored = JSON.stringify([
            tables.agent_run_events,
            tables.agent_run_messages,
            tables.session_artifacts,
            target.failures,
          ]);
          expect(stored).toContain("xxx".slice(0, before));
          expect(stored).not.toContain(installationToken.slice(0, 6));
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: ab74360e (#434)
  it("publishes exactly Cursor's result as the artifact, whatever it narrated before", async () => {
    const markdown = fc
      .tuple(fc.constantFrom("", "\n", "  "), words, words, fc.constantFrom("", "\n"))
      .map(([before, title, body, after]) => `${before}# ${title}\n\n${body}${after}`);
    await fc.assert(
      fc.asyncProperty(
        fc.array(words, { maxLength: 5 }),
        markdown,
        transport,
        async (narration, output, split) => {
          const { sandbox, target } = prepare("cursor");
          sandbox.scriptExec(
            (call) => findLaunch([call], "$cursor_bin") !== undefined,
            stdout(
              [...narration.map(assistant), finished(output)].map((line) => JSON.stringify(line)),
              split,
            ),
          );
          await run(target);
          expect(target.artifacts).toEqual([output]);
        },
      ),
    );
  });
});

describe("a run that fails after reporting usage", () => {
  const claudeResult = (subtype: string) => ({
    result: "done",
    subtype,
    type: "result",
    usage: { input_tokens: 12, output_tokens: 8 },
  });
  const openCodeStep = {
    part: { messageID: "m1", reason: "stop", tokens: { input: 12, output: 8 } },
    type: "step_finish",
  };
  const piMessage = {
    message: {
      content: [{ text: "done", type: "text" }],
      role: "assistant",
      stopReason: "stop",
      usage: { cacheRead: 0, cacheWrite: 0, input: 12, output: 8 },
    },
    type: "message_end",
  };
  it.each([
    ["claude-code", "exits nonzero", [claudeResult("success")], 1],
    ["claude-code", "reports an error", [claudeResult("error_during_execution")], 0],
    [
      "claude-code",
      "reports an error after a result",
      [claudeResult("success"), { errors: ["late"], subtype: "error", type: "result" }],
      0,
    ],
    ["opencode", "exits nonzero", [openCodeStep], 1],
    ["opencode", "reports an error", [openCodeStep, { message: "failed", type: "error" }], 0],
    ["pi", "exits nonzero", [piMessage], 1],
  ])("stores its usage and one ending when %s %s", async (provider, _, lines, exitCode) => {
    const { sandbox, target } = prepare(provider);
    sandbox.scriptExec(
      (call) => call.cmd === "bash" && !isOpenCodeCatalogRefresh(call),
      stdout(
        lines.map((line) => JSON.stringify(line)),
        { cuts: [], finalNewline: true },
      ),
      { exitCode },
    );
    const { result } = await run(target);

    expect(result).toBe("error");
    expect(target.artifacts).toEqual([]);
    const outcome = target.events.filter(({ kind }) => kind === "usage" || kind === "terminal");
    expect(outcome).toEqual([
      expect.objectContaining({
        kind: "usage",
        payload: { inputTokens: 12, outputTokens: 8, provenance: "measured" },
      }),
      expect.objectContaining({
        kind: "terminal",
        payload: { message: expect.any(String), status: "failed" },
      }),
    ]);
  });
});

describe("a stage", () => {
  // Fix: de94f57a (#558)
  it("publishes nothing unless the agent's last completion says the task is complete", async () => {
    const completion = fc
      .record({ finalOutput: words, summary: words, taskComplete: fc.boolean() })
      .map((fields): AgentEvent => ({ ...fields, type: "completion" }));
    const activity = words.map((text): AgentEvent => ({ text, type: "progress" }));
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(activity, completion, completion), { maxLength: 6 }),
        async (events) => {
          const { target } = prepare("claude-code");
          current.scriptedAgent = true;
          target.agent = async function* () {
            yield* events;
          };
          const { result } = await run(target);
          const last = events.findLast((event) => event.type === "completion");
          const complete = last?.type === "completion" && last.taskComplete;
          expect({ published: target.artifacts.length, result }).toEqual(
            complete ? { published: 1, result: "success" } : { published: 0, result: "error" },
          );
        },
      ),
    );
  });
});

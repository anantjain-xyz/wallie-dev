import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ upload: vi.fn(), checkpoint: vi.fn() }));
vi.mock("@/lib/workspaces/resource-operations", () => ({ uploadWorkspaceObject: mocks.upload }));
vi.mock("@/lib/pipeline/source-checkpoint", async (original) => ({
  ...(await original<typeof import("./source-checkpoint")>()),
  captureSourceCheckpoint: mocks.checkpoint,
}));

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle } from "@/lib/sandbox/types";
import { validateCheckpoint } from "@/lib/validation-evidence/service";

import {
  AttemptHandoffError,
  handoffSignal,
  observeAgent,
  reserveAttemptHandoff,
} from "./attempt-handoff";

const MINUTE = 60_000;

describe("attempt deadline reserve", () => {
  // Fix: bb1dc9ec (#930)
  it("ends the agent before validation and validation before the deadline, for every remaining time and profile", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 ** 42 }),
        fc.oneof(
          fc.integer({ min: 0, max: 5_999 }),
          fc.integer({ min: 6_000, max: 30 * MINUTE }),
          fc.integer({ min: 30 * MINUTE, max: 24 * 60 * MINUTE }),
        ),
        fc.boolean(),
        (now, remaining, validates) => {
          const deadline = now + remaining;
          const { agentDeadlineMs, validationDeadlineMs } = reserveAttemptHandoff(
            deadline,
            validates,
            now,
          );
          expect(agentDeadlineMs).toBeGreaterThanOrEqual(now);
          expect(validationDeadlineMs).toBeGreaterThanOrEqual(agentDeadlineMs);
          expect(deadline).toBeGreaterThanOrEqual(validationDeadlineMs);
          if (remaining >= 6_000) {
            // Wallie always keeps time to save the work, and validation its own on top.
            expect(deadline - validationDeadlineMs).toBeGreaterThanOrEqual(1_000);
            if (validates) expect(validationDeadlineMs).toBeGreaterThan(agentDeadlineMs);
          }
          if (remaining >= 30 * MINUTE) {
            expect(deadline - validationDeadlineMs).toBe(2 * MINUTE);
            expect(deadline - agentDeadlineMs).toBe(validates ? 10 * MINUTE : 2 * MINUTE);
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});

type ReadEnd = "done" | "throws" | "never" | "ignores-abort-then-yields";
type CloseEnd = "resolves" | "rejects" | "never" | "missing";

describe("agent stream at handoff", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // Fix: bb1dc9ec (#930)
  it("stops consuming any agent stream by the handoff deadline, even when next() or return() never settles", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          gaps: fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 5 }),
          end: fc.constantFrom<ReadEnd>("done", "throws", "never", "ignores-abort-then-yields"),
          close: fc.constantFrom<CloseEnd>("resolves", "rejects", "never", "missing"),
          breakAfter: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
          budget: fc.integer({ min: 1, max: 1_500 }),
        }),
        async ({ gaps, end, close, breakAfter, budget }) => {
          const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
          let index = 0;
          const iterator: AsyncIterator<number> = {
            async next() {
              const gap = gaps[index];
              if (gap !== undefined) {
                await wait(gap);
                return { done: false, value: index++ };
              }
              if (end === "done") return { done: true, value: undefined };
              if (end === "throws") throw new Error("agent failed");
              if (end === "never") return new Promise<never>(() => undefined);
              await wait(5_000);
              return { done: false, value: index++ };
            },
            ...(close === "missing"
              ? {}
              : {
                  return: () =>
                    close === "never"
                      ? new Promise<never>(() => undefined)
                      : close === "rejects"
                        ? Promise.reject(new Error("close failed"))
                        : Promise.resolve({ done: true as const, value: undefined }),
                }),
          };
          const start = Date.now();
          const timeout = new AttemptHandoffError("agent_timeout");
          const window = handoffSignal(start + budget, undefined, timeout);
          const seen: number[] = [];
          let settledAt: number | undefined;
          let failure: unknown;
          const consuming = (async () => {
            for await (const event of observeAgent(
              { [Symbol.asyncIterator]: () => iterator },
              window.signal,
            )) {
              seen.push(event);
              if (seen.length === breakAfter) break;
            }
          })()
            .catch((error: unknown) => (failure = error))
            .finally(() => (settledAt = Date.now()));
          await vi.advanceTimersByTimeAsync(budget);
          expect(settledAt, "consumption outlived the handoff deadline").toBeDefined();
          await consuming;
          window[Symbol.dispose]();
          vi.clearAllTimers();

          // Independent schedule: event k arrives once the first k + 1 gaps have passed.
          // Later waits start inside a timer tick, where fake timers make a 0 ms wait take 1 ms.
          let elapsed = 0;
          const arrivals = gaps.map((gap, k) => (elapsed += k === 0 ? gap : Math.max(gap, 1)));
          const early = arrivals.filter((at) => at < budget).length;
          expect(seen).toEqual(seen.map((_, position) => position));
          expect(seen.length).toBeGreaterThanOrEqual(Math.min(early, breakAfter ?? Infinity));
          const broke = seen.length === breakAfter;
          if (!broke && (end === "never" || end === "ignores-abort-then-yields"))
            expect(failure).toBe(timeout);
        },
      ),
      {
        numRuns: 200,
        examples: [
          [{ gaps: [1, 0], end: "done", close: "resolves", breakAfter: undefined, budget: 2 }],
        ],
      },
    );
  });
});

const runId = "11111111-1111-4111-8111-111111111111";
const sha = "a".repeat(40);
const tree = "b".repeat(40);
const otherSha = "c".repeat(40);

type Identity = { commitSha: string; treeSha: string; clean: boolean };
type PlanValue = { version: number; commands: unknown[]; browser?: unknown[] };
/** Everything validation reads from outside, healthy unless a failure point changes it. */
type World = {
  plan: PlanValue;
  planText?: string;
  planExit: number;
  secrets: string[];
  requiredEvidence: string[];
  identity: (probe: number) => Identity | Error;
  command: () => string;
  pin: (plan: PlanValue) => { data: unknown; error: unknown };
  receipt: { data: unknown; error: unknown };
  evidence: { data: unknown; error: unknown };
  finalSha: string;
};

const command = (text: string) => ({
  key: "unit",
  command: text,
  timeoutSeconds: 30,
  reports: [{ key: "report", path: "tests.json", kind: "report", required: false }],
});
const browserCheck = {
  key: "inbox",
  path: "/inbox",
  timeoutSeconds: 10,
  interactions: [{ action: "click", testId: "open" }],
  regionTestId: "preview",
  excludedTestIds: [],
  evidence: [{ kind: "screenshot", required: false }],
};
const healthy = (version: 1 | 2, note: string): World => ({
  plan: {
    version,
    commands: [command(`pnpm test ${note}`)],
    ...(version === 2 ? { browser: [structuredClone(browserCheck)] } : {}),
  },
  planExit: 0,
  secrets: [],
  requiredEvidence: ["unit"],
  identity: () => ({ commitSha: sha, treeSha: tree, clean: true }),
  command: () =>
    JSON.stringify({ exitCode: 0, error: false, truncated: false, log: "", reports: [] }),
  pin: (plan) => ({
    data: { run_id: runId, attempt_count: 1, commit_sha: sha, validation_tree_sha: tree, plan },
    error: null,
  }),
  receipt: { data: {}, error: null },
  evidence: { data: {}, error: null },
  finalSha: sha,
});

function finished(stdout: string, code = 0): SandboxExecHandle {
  return {
    logs: async function* () {},
    output: async () => ({ stdout, stderr: "" }),
    exitCode: Promise.resolve(code),
    kill: async () => undefined,
  };
}

/** Answers the plan read, each identity probe and each validation command from the world. */
class ValidationSandbox extends FakeSandbox {
  private probes = 0;
  constructor(private readonly world: World) {
    super();
  }
  override async exec(_file: string, args: string[]) {
    const { world } = this;
    if (args[2]?.includes("wallie-validation-plan-"))
      return finished(world.planText ?? JSON.stringify(world.plan), world.planExit);
    if (args[1]?.includes("WALLIE_EVIDENCE_DIR")) return finished(world.command());
    const identity = world.identity(this.probes++);
    if (identity instanceof Error) throw identity;
    return finished(JSON.stringify(identity));
  }
}

async function validate(world: World) {
  mocks.upload.mockResolvedValue({ error: null });
  mocks.checkpoint.mockResolvedValue({ kind: "unchanged", baseSha: sha, headSha: world.finalSha });
  const answer = (value: { data: unknown; error: unknown }) =>
    Object.assign(Promise.resolve(value), { abortSignal: () => Promise.resolve(value) });
  const admin = {
    rpc: (name: string, args: { p_plan?: PlanValue }) =>
      answer(
        name === "pin_session_validation_plan"
          ? world.pin(args.p_plan!)
          : name === "record_session_browser_verification"
            ? world.receipt
            : name === "record_session_validation_evidence_with_visual_proofs"
              ? world.evidence
              : { data: true, error: null },
      ),
  };
  const deadlineMs = Date.now() + 20 * MINUTE;
  return validateCheckpoint({
    admin: admin as never,
    workspaceId: "workspace",
    pipelineId: "pipeline",
    runId,
    sandbox: new ValidationSandbox(world),
    checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
    secrets: world.secrets,
    handoff: {
      profile: { requiredEvidence: world.requiredEvidence },
      requireEvidenceOnUnchanged: true,
      deadlineMs,
      finalizationDeadlineMs: deadlineMs + 2 * MINUTE,
      signal: new AbortController().signal,
      timings: async () => undefined,
      beginFinalization: async () => undefined,
    },
  });
}

const unchanged: Identity = { commitSha: sha, treeSha: tree, clean: true };
/** The checkout is probed for the plan (0), around the command (1 to 4) and for the browser (5). */
const failingProbe = (at: number, result: Identity | Error) => (probe: number) =>
  probe === at ? result : unchanged;

/** Places validation can fail on the exact checkpoint, with the tokens it must surface. */
const failurePoints: Array<{
  stage: string;
  failure: string;
  arrange: (world: World, secret: string) => void;
}> = [
  { stage: "plan", failure: "plan_unreadable", arrange: (w) => void (w.planExit = 1) },
  {
    stage: "plan",
    failure: "invalid_json",
    arrange: (w, secret) => void (w.planText = `{"version":1,${secret}`),
  },
  {
    stage: "plan",
    failure: "invalid_schema",
    arrange: (w, secret) => void (w.plan.commands = [{ ...command("x"), [secret]: secret }]),
  },
  {
    stage: "plan",
    failure: "sensitive_material",
    arrange: (w, secret) => {
      w.secrets = [secret];
      w.plan.commands = [command(`curl ${secret}`)];
    },
  },
  {
    stage: "plan",
    failure: "identity_probe_failed",
    arrange: (w, secret) => void (w.identity = () => new Error(secret)),
  },
  {
    stage: "plan",
    failure: "checkpoint_dirty",
    arrange: (w) => void (w.identity = () => ({ commitSha: sha, treeSha: tree, clean: false })),
  },
  {
    stage: "plan",
    failure: "checkpoint_sha_mismatch",
    arrange: (w) => void (w.identity = () => ({ commitSha: otherSha, treeSha: tree, clean: true })),
  },
  {
    stage: "plan",
    failure: "pin_rpc_failed",
    arrange: (w, secret) =>
      void (w.pin = () => ({ data: null, error: { code: "42501", message: secret } })),
  },
  {
    stage: "plan",
    failure: "pin_response_mismatch",
    arrange: (w, secret) =>
      void (w.pin = (plan) => ({
        data: { run_id: secret, commit_sha: sha, validation_tree_sha: tree, plan },
        error: null,
      })),
  },
  {
    stage: "plan",
    failure: "stored_plan_invalid",
    arrange: (w, secret) =>
      void (w.pin = () => ({
        data: {
          run_id: runId,
          commit_sha: sha,
          validation_tree_sha: tree,
          plan: { version: 1, commands: secret },
        },
        error: null,
      })),
  },
  {
    stage: "admit",
    failure: "missing_required_evidence",
    arrange: (w, secret) => void (w.requiredEvidence = [secret]),
  },
  {
    stage: "commands",
    failure: "checkpoint_changed",
    arrange: (w) =>
      void (w.identity = (probe) => ({
        commitSha: sha,
        treeSha: probe ? otherSha : tree,
        clean: true,
      })),
  },
  {
    stage: "commands",
    failure: "checkpoint_dirty",
    arrange: (w) =>
      void (w.identity = (probe) => ({ commitSha: sha, treeSha: tree, clean: probe !== 1 })),
  },
  {
    stage: "commands",
    failure: "command_harness_error",
    arrange: (w, secret) => void (w.command = () => secret),
  },
  {
    stage: "commands",
    failure: "command_execution_error",
    arrange: (w) =>
      void (w.command = () =>
        JSON.stringify({ exitCode: null, error: true, truncated: false, log: "", reports: [] })),
  },
  {
    stage: "commands",
    failure: "unexpected",
    arrange: (w, secret) => void (w.identity = failingProbe(1, new Error(secret))),
  },
  {
    stage: "browser",
    failure: "checkpoint_changed",
    arrange: (w) => void (w.identity = failingProbe(5, { ...unchanged, treeSha: otherSha })),
  },
  {
    stage: "browser",
    failure: "checkpoint_dirty",
    arrange: (w) => void (w.identity = failingProbe(5, { ...unchanged, clean: false })),
  },
  {
    stage: "browser",
    failure: "unexpected",
    arrange: (w, secret) => void (w.identity = failingProbe(5, new Error(secret))),
  },
  {
    stage: "browser",
    failure: "receipt_persist_failed",
    arrange: (w, secret) =>
      void (w.receipt = { data: null, error: { code: "PGRST301", message: secret } }),
  },
  {
    stage: "final_checkpoint",
    failure: "checkpoint_changed",
    arrange: (w) => void (w.finalSha = otherSha),
  },
  {
    stage: "persist",
    failure: "evidence_persist_failed",
    arrange: (w, secret) =>
      void (w.evidence = { data: null, error: { code: "23514", message: secret } }),
  },
];

const secretText = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789"), {
    minLength: 16,
    maxLength: 40,
  })
  .map((characters) => `zq${characters.join("")}`);

async function failureOf(world: World) {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const error = await validate(world).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    return { error, logged: JSON.stringify(warn.mock.calls) };
  } finally {
    warn.mockRestore();
  }
}

describe("validation failure diagnostics", () => {
  // Fix: 8a36b309 (#1043)
  it("names the stage and failure in the error and the log at every listed validation failure point, without plan text or a secret", async () => {
    for (const { stage, failure, arrange } of failurePoints) {
      await fc.assert(
        fc.asyncProperty(secretText, secretText, async (secret, note) => {
          const world = healthy(2, note);
          arrange(world, secret);
          const { error, logged } = await failureOf(world);
          const label = `${stage}/${failure}`;
          expect(error, label).toBeInstanceOf(AttemptHandoffError);
          const { message, code } = error as AttemptHandoffError;
          expect(code, label).toBe("validation_incomplete");
          expect(message, label).toContain(`stage=${stage} failure=${failure}`);
          expect(logged, label).toContain(`"stage":"${stage}","failure":"${failure}"`);
          for (const text of [secret, note]) expect(message + logged, label).not.toContain(text);
        }),
        { numRuns: 6 },
      );
    }
    // The points above fail only because of the one change each makes.
    expect((await failureOf(healthy(2, "note"))).error).toBeUndefined();
  });

  // Fix: 8a36b309 (#1043)
  it("names the exact path of any invalid plan field and never the rejected value", async () => {
    type Path = Array<string | number>;
    const pathsIn = (value: unknown, prefix: Path): Path[] =>
      value && typeof value === "object"
        ? Object.entries(value).flatMap(([key, child]) => {
            const path = [...prefix, Array.isArray(value) ? Number(key) : key];
            return [path, ...pathsIn(child, path)];
          })
        : [];
    // Every object, list and value in a plan that uses each kind of field.
    const fields = pathsIn(healthy(2, "note").plan, []);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...fields),
        fc.nat(3),
        secretText,
        async (field, position, secret) => {
          const world = healthy(2, "note");
          // Move an invalid command to any position, so the index is not always 0.
          if (field[0] === "commands" && field.length > 1) {
            const fillers = Array.from({ length: position }, (_, index) => ({
              ...command("true"),
              key: `filler-${index}`,
            }));
            world.plan.commands = [...fillers, ...world.plan.commands];
            field = [field[0], position, ...field.slice(2)];
          }
          let target = world.plan as unknown as Record<string | number, unknown>;
          for (const segment of field.slice(0, -1))
            target = target[segment] as Record<string | number, unknown>;
          target[field.at(-1)!] = { [secret]: secret };
          const { error, logged } = await failureOf(world);
          expect((error as Error).message).toMatch(
            /stage=plan failure=invalid_schema path=\S+ issue=[a-z_]+\.$/,
          );
          expect((error as Error).message).toContain(` path=${field.join(".")}`);
          expect((error as Error).message + logged).not.toContain(secret);
        },
      ),
      { numRuns: 100 },
    );
  });
});

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AttemptHandoffError, VALIDATION_COMMAND_TAIL_MS } from "@/lib/pipeline/attempt-handoff";
import type { SourceCheckpoint } from "@/lib/pipeline/source-checkpoint";
import type { SandboxHandle } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

import { persistValidationEvidence, validateCheckpoint } from "./service";

const edge = vi.hoisted(() => ({
  checkpoint: undefined as unknown,
  /** Returns false when storage refuses the object. */
  upload: undefined as unknown as (path: string, bytes: Buffer) => boolean,
}));
vi.mock("@/lib/workspaces/resource-operations", () => ({
  uploadWorkspaceObject: async (_: unknown, object: { bytes: Buffer; path: string }) => ({
    error: edge.upload(object.path, object.bytes) ? null : { message: "refused" },
    operationId: "40000000-0000-4000-8000-000000000000",
  }),
}));
vi.mock("@/lib/pipeline/source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pipeline/source-checkpoint")>()),
  captureSourceCheckpoint: async () => edge.checkpoint,
}));

const commitSha = "a".repeat(40);
const treeSha = "b".repeat(40);
const runId = "30000000-0000-4000-8000-000000000000";
/** One pixel. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC",
  "base64",
);
const accepted: SourceCheckpoint = { baseSha: commitSha, headSha: commitSha, kind: "unchanged" };

beforeEach(() => {
  edge.checkpoint = accepted;
  edge.upload = () => true;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

type Report = { required: boolean; stored: boolean; written: boolean };
type Command = {
  exitCode: number;
  reports: Report[];
  requiredByPolicy: boolean;
  timeoutSeconds: number;
};
/** What fails around the commands. `at` picks the probe or command it happens on. */
type Fault = {
  at: number;
  kind:
    | "changed checkpoint"
    | "command not started"
    | "dirty checkout"
    | "evidence not saved"
    | "failed probe"
    | "invalid plan"
    | "missing required check"
    | "plan not saved"
    | "supervisor failure"
    | "unreadable plan";
};
/** One browser screenshot check: how its capture ends, who requires it and whether it is recorded. */
type Browser = {
  capture: "captured" | "failed" | "no runtime" | "not approved" | "not stored" | "revoked";
  recorded: boolean;
  requiredBy: "nobody" | "plan" | "policy";
};
type Attempt = {
  browser?: Browser;
  commands: Command[];
  fault?: Fault;
  windowMs?: number;
};

/** Runs the plan of one attempt. Only the sandbox, the database, storage and git are simulated. */
async function validate({ browser, commands, fault, windowMs = 600_000 }: Attempt) {
  const reportText = (command: number, report: number) => `report ${command}/${report}`;
  const plan = {
    commands: commands.map(({ reports, timeoutSeconds }, index) => ({
      command: `check ${index}`,
      key: `check-${index}`,
      reports: reports.map(({ required }, report) => ({
        key: `report-${report}`,
        kind: report % 2 ? "preview" : "report",
        path: `report-${report}.txt`,
        required,
      })),
      timeoutSeconds,
    })),
    ...(browser
      ? {
          browser: [
            {
              evidence: [{ kind: "screenshot", required: browser.requiredBy === "plan" }],
              excludedTestIds: [],
              interactions: [],
              key: "page",
              path: "/",
              regionTestId: "page",
              timeoutSeconds: 10,
            },
          ],
          version: 2,
        }
      : { version: 1 }),
  };
  const failsAt = (kind: Fault["kind"], at: number, of: number) =>
    fault?.kind === kind && fault.at % of === at;

  let probes = 0;
  const probe = () => {
    // Pinning, the start and end of capture and the browser probe once each, every command twice.
    const total = 3 + 2 * commands.length + (browser ? 1 : 0);
    const at = probes++;
    return failsAt("failed probe", at, total)
      ? null
      : { clean: !failsAt("dirty checkout", at, total), commitSha, treeSha };
  };
  const ran: string[] = [];
  const runCommand = ({ command }: { command: string }) => {
    ran.push(command);
    const index = ran.length - 1;
    if (failsAt("supervisor failure", index, commands.length)) return null;
    const started = !failsAt("command not started", index, commands.length);
    return {
      clipped: false,
      error: !started,
      exitCode: started ? commands[index].exitCode : null,
      log: "",
      reports: commands[index].reports.map(({ written }, report) => ({
        bytes: written ? Buffer.from(reportText(index, report)).toString("base64") : null,
        key: `report-${report}`,
      })),
      timedOut: false,
      truncated: false,
    };
  };
  const sandbox: SandboxHandle = {
    exec: async (_, [, , ...args]) => {
      const result = !args.length
        ? probe()
        : args[0].startsWith("{")
          ? runCommand(JSON.parse(args[0]) as { command: string })
          : fault?.kind === "unreadable plan"
            ? null
            : fault?.kind === "invalid plan"
              ? { ...plan, passed: true }
              : plan;
      return {
        exitCode: Promise.resolve(result ? 0 : 1),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({ stderr: "", stdout: JSON.stringify(result) }),
      };
    },
    id: "sandbox",
    readFile: async () => null,
    repoPath: "/repo",
    stop: async () => undefined,
    writeFile: async () => undefined,
  };
  const admin = {
    rpc: (name: string) => {
      const error =
        (fault?.kind === "plan not saved" && name === "pin_session_validation_plan") ||
        (fault?.kind === "evidence not saved" && name.startsWith("record_session_validation_ev")) ||
        (browser?.recorded === false && name.startsWith("record_session_browser_"))
          ? { code: "08006", message: "connection lost" }
          : null;
      if (name === "authorize_session_browser_screenshot") {
        const answer = Promise.resolve({ data: browser?.capture !== "revoked", error: null });
        return Object.assign(answer, { abortSignal: () => answer });
      }
      const data = {
        attempt_count: 1,
        commit_sha: commitSha,
        plan,
        run_id: runId,
        validation_tree_sha: treeSha,
      };
      const response = Promise.resolve({ data: error ? null : data, error });
      return Object.assign(response, { abortSignal: () => response });
    },
  } as unknown as SupabaseClient<Database>;

  const refused = new Set(
    commands.flatMap(({ reports }, command) =>
      reports.flatMap(({ stored }, report) => (stored ? [] : [reportText(command, report)])),
    ),
  );
  edge.upload = (path, bytes) =>
    path.includes("/browser/") ? browser?.capture !== "not stored" : !refused.has(bytes.toString());
  if (fault?.kind === "changed checkpoint")
    edge.checkpoint = { ...accepted, headSha: "c".repeat(40), kind: "changed" };
  else edge.checkpoint = accepted;

  const deadlineMs = Date.now() + windowMs;
  const outcome = await validateCheckpoint({
    admin,
    approvedToolIds: browser?.capture === "not approved" ? [] : ["browser"],
    browserRuntime:
      browser?.capture === "no runtime"
        ? undefined
        : {
            approvalScopeId: "browser",
            captureScreenshot: async ({ check, identity }) =>
              browser?.capture === "failed"
                ? { reason: "capture_failed", status: "failed" }
                : {
                    browserSessionId: runId,
                    bytes: PNG,
                    identity,
                    path: check.path,
                    status: "captured",
                  },
          },
    checkpoint: accepted,
    handoff: {
      beginFinalization: async () => undefined,
      deadlineMs,
      finalizationDeadlineMs: deadlineMs + 120_000,
      profile: {
        requiredEvidence: [
          ...commands.flatMap(({ requiredByPolicy }, index) =>
            requiredByPolicy ? [`check-${index}`] : [],
          ),
          ...(browser?.requiredBy === "policy" ? ["browser:screenshot:page"] : []),
          ...(fault?.kind === "missing required check" ? ["not-planned"] : []),
        ],
      },
      requireEvidenceOnUnchanged: true,
      signal: new AbortController().signal,
      timings: async () => undefined,
    },
    pipelineId: "pipeline",
    runId,
    sandbox,
    secrets: [],
    workspaceId: "10000000-0000-4000-8000-000000000000",
  }).then(
    (checkpoint) => ({ checkpoint }),
    (error: unknown) => ({ error }),
  );
  return { outcome, ran };
}

const usually = <T>(common: T, rare: fc.Arbitrary<T>) =>
  fc.oneof({ arbitrary: fc.constant(common), weight: 3 }, { arbitrary: rare, weight: 1 });
const report: fc.Arbitrary<Report> = fc.record({
  required: fc.boolean(),
  stored: usually(true, fc.constant(false)),
  written: usually(true, fc.constant(false)),
});
const command: fc.Arbitrary<Command> = fc.record({
  exitCode: usually(0, fc.integer({ max: 255, min: 1 })),
  reports: fc.array(report, { maxLength: 2 }),
  requiredByPolicy: fc.boolean(),
  timeoutSeconds: fc.integer({ max: 600, min: 1 }),
});
const browser: fc.Arbitrary<Browser> = fc.record({
  capture: fc.oneof(
    { arbitrary: fc.constant("captured" as const), weight: 2 },
    {
      arbitrary: fc.constantFrom<Browser["capture"][]>(
        "failed",
        "no runtime",
        "not approved",
        "not stored",
        "revoked",
      ),
      weight: 3,
    },
  ),
  recorded: fc.boolean(),
  requiredBy: fc.constantFrom<Browser["requiredBy"][]>("nobody", "plan", "policy"),
});
const fault: fc.Arbitrary<Fault> = fc.record({
  at: fc.nat(),
  kind: fc.constantFrom<Fault["kind"][]>(
    "changed checkpoint",
    "command not started",
    "dirty checkout",
    "evidence not saved",
    "failed probe",
    "invalid plan",
    "missing required check",
    "plan not saved",
    "supervisor failure",
    "unreadable plan",
  ),
});

describe("validateCheckpoint in an attempt with a handoff deadline", () => {
  // Fix: bb1dc9ec (#930)
  it("returns a checkpoint if and only if validation completed and every required command, report and browser screenshot is there", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(command, { maxLength: 3, minLength: 1 }),
        fc.option(fault, { freq: 2, nil: undefined }),
        fc.option(browser, { freq: 2, nil: undefined }),
        async (commands, around, visual) => {
          const complete =
            !around &&
            (!visual ||
              (visual.recorded &&
                (visual.capture === "captured" || visual.requiredBy === "nobody"))) &&
            commands.every(
              ({ exitCode, reports, requiredByPolicy }) =>
                (exitCode === 0 || !requiredByPolicy) &&
                reports.every(({ required, stored, written }) => !required || (stored && written)),
            );
          const { outcome } = await validate({ browser: visual, commands, fault: around });
          expect(outcome).toEqual(
            complete
              ? { checkpoint: accepted }
              : { error: expect.any(AttemptHandoffError) as AttemptHandoffError },
          );
        },
      ),
      { numRuns: 2_000 },
    );
  });

  // Fix: 0826c783 (#1033)
  it("runs every command of a plan that finishes in time, whatever its declared timeouts add up to", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ max: 86_400, min: 1 }), { maxLength: 20, minLength: 1 }),
        fc.integer({ max: 600_000, min: VALIDATION_COMMAND_TAIL_MS + 20_000 }),
        async (timeouts, windowMs) => {
          const { outcome, ran } = await validate({
            commands: timeouts.map((timeoutSeconds, index) => ({
              exitCode: 0,
              reports: [],
              requiredByPolicy: index % 2 === 0,
              timeoutSeconds,
            })),
            windowMs,
          });
          expect(outcome).toEqual({ checkpoint: accepted });
          expect(ran).toEqual(timeouts.map((_, index) => `check ${index}`));
        },
      ),
    );
  });
});

describe("persistValidationEvidence before a finalization deadline", () => {
  // Fix: bb1dc9ec (#930)
  it("uploads every required report and screenshot before any optional one, in whatever order they were captured", async () => {
    const items = fc.uniqueArray(
      fc.record({ id: fc.uuid(), isStored: fc.boolean(), required: fc.boolean() }),
      { maxLength: 8, selector: ({ id }) => id },
    );
    await fc.assert(
      fc.asyncProperty(items, items, async (assets, proofs) => {
        const captured = new Map([...assets, ...proofs].map((item) => [item.id, item]));
        const uploaded: string[] = [];
        edge.upload = (path) => {
          const id = path.split("/").at(-1)!.replace(".png", "");
          uploaded.push(id);
          return captured.get(id)?.isStored ?? false;
        };
        const response = Promise.resolve({ data: {}, error: null });
        await persistValidationEvidence({
          admin: { rpc: () => response } as unknown as SupabaseClient<Database>,
          evidence: {
            assets: assets.map(({ id, required }) => ({
              bytes: Buffer.from("report"),
              contentType: "text/plain",
              id,
              key: `tests/${id}`,
              kind: "report",
              required,
            })),
            commitSha,
            records: [],
            treeSha,
            visualProofs: proofs.map(({ id, required }) => ({
              bytes: Buffer.from("png"),
              commandKey: "tests",
              height: 1,
              id,
              key: `tests/${id}`,
              label: id,
              required,
              width: 1,
            })),
          },
          finalizationDeadlineMs: Date.now() + 120_000,
          runId,
          workspaceId: "workspace",
        });
        const required = uploaded.map((id) => captured.get(id)?.required);
        expect(required).toEqual([...required].sort((a, b) => Number(b) - Number(a)));
        expect([...uploaded].sort()).toEqual([...captured.keys()].sort());
      }),
      { numRuns: 200 },
    );
  });
});

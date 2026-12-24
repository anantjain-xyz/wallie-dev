import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";
import type { SourceRestoreInput } from "./source-delivery-git-core";

const mocked = vi.hoisted(() => ({
  bundle: vi.fn(),
  repository: vi.fn(),
  push: vi.fn(),
  pullRequests: vi.fn(),
}));
vi.mock("./source-delivery", () => ({
  readSourceDeliveryBundle: mocked.bundle,
  resolveSourceDeliveryRepository: mocked.repository,
}));
vi.mock("./source-delivery-sandbox", () => ({ restoreAndPushSourceInSandbox: mocked.push }));
vi.mock("./canonical-pr-publisher", () => ({ drainCanonicalPullRequests: mocked.pullRequests }));

import { drainCheckpointPublications, publishSessionCheckpoint } from "./checkpoint-publication";
import { SOURCE_CHECKPOINT_REF } from "./source-checkpoint";
import { restoreAndPushSourceWithWorkspace } from "./source-delivery-git-core";

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const otherSha = "c".repeat(40);
const runId = "00000000-0000-4000-8000-000000000001";
const retainedRef = `refs/wallie/checkpoints/${runId}/${headSha}`;
const bytes = Buffer.from("# v2 git bundle\n\nobjects");
const secret = "ghp_0123456789abcdefghijABCDEFGHIJ012345";

type Result = { data: unknown; error: unknown };
type Step =
  | "claim"
  | "load publication"
  | "assert before source"
  | "load source"
  | "read bundle"
  | "resolve repository"
  | "assert before restore"
  | "read remote"
  | "assert before push"
  | "push"
  | "verify remote"
  | "assert before adoption"
  | "adopt"
  | "release"
  | "auto-approve";
/** `lost` takes effect and loses the response; the others never take effect. */
type Failure = { step: Step; kind: "lost" | "rejection" | "error result"; error?: unknown };

/** The publication row and the GitHub remote; both outlive a failed drain. */
class World {
  status: "pending" | "adopted" = "pending";
  claimId: string | null = null;
  attempts = 0;
  refs = new Map<string, string>();
  /** The retained ref's commit at the instant the session moved to review. */
  refAtAdoption: string | undefined;
  /** Another writer creates the ref between Wallie's read and its push. */
  raced = false;
  failures: Failure[] = [];
  /** Microtasks each database response takes, so an abort can land inside it. */
  latency = 0;
  private asserts = 0;
  private remoteReads = 0;

  constructor(readonly code = true) {}

  private publication() {
    return {
      run_id: runId,
      workspace_id: "workspace",
      session_id: "session",
      job_id: "job",
      attempt_count: 2,
      publication_attempt_count: this.attempts,
      retained_ref: this.code ? retainedRef : null,
      claim_id: this.claimId,
      status: this.status,
    };
  }

  /** Run one step's effect, unless it is set to fail first or lose its response. */
  private step(step: Step, effect: () => unknown): Result {
    const failure = this.failures.find((candidate) => candidate.step === step);
    const error = failure?.error ?? { message: "connection lost" };
    if (failure?.kind === "rejection") throw error;
    if (failure?.kind === "error result") return { data: null, error };
    const data = effect();
    return failure ? { data: null, error } : { data, error: null };
  }

  private rpc(name: string, args: Record<string, unknown>): Result {
    const live = this.status === "pending" && this.claimId !== null;
    switch (name) {
      case "prepare_session_checkpoint_publication":
        return { data: true, error: null };
      case "claim_session_checkpoint_publication":
        this.asserts = 0;
        this.remoteReads = 0;
        return this.step("claim", () => {
          if (this.status === "adopted") return null;
          this.claimId = `claim ${++this.attempts}`;
          return this.claimId;
        });
      case "assert_session_checkpoint_publication_claim": {
        const names = [
          "assert before source",
          ...(this.code ? (["assert before restore", "assert before push"] as const) : []),
          "assert before adoption",
        ] as const;
        // A ref that already holds a commit is not pushed, so its third check is the last one.
        const present = this.refs.get(retainedRef) !== undefined && this.asserts === 2;
        const name = present ? "assert before adoption" : names[this.asserts];
        this.asserts++;
        return this.step(name!, () => live && args.p_claim_id === this.claimId);
      }
      case "adopt_session_checkpoint_publication":
        return this.step("adopt", () => {
          if (!live || args.p_claim_id !== this.claimId) return false;
          if (this.code && (args.p_remote_ref !== retainedRef || args.p_remote_sha !== headSha))
            throw new Error("Remote proof does not match the checkpoint.");
          this.refAtAdoption = this.refs.get(retainedRef);
          this.status = "adopted";
          return true;
        });
      case "release_session_checkpoint_publication":
        return this.step("release", () => true);
    }
    throw new Error(`Unexpected RPC ${name}`);
  }

  private select(table: string): Result {
    if (table === "session_checkpoint_publications")
      return this.step("load publication", () => this.publication());
    if (table === "session_source_deliveries")
      return this.step("load source", () => ({
        ...this.publication(),
        base_sha: baseSha,
        head_sha: this.code ? headSha : baseSha,
        bundle_sha256: createHash("sha256").update(bytes).digest("hex"),
      }));
    if (table === "sessions") return this.step("auto-approve", () => null);
    throw new Error(`Unexpected table ${table}`);
  }

  /** A database request: its effect starts now, and an abort turns its response into an error. */
  private request(run: () => Result) {
    let signal: AbortSignal | undefined;
    let settled: Promise<Result> | undefined;
    const settle = async () => {
      const result = run();
      for (let tick = 0; tick < this.latency; tick++) await Promise.resolve();
      return signal?.aborted ? { data: null, error: { message: "AbortError" } } : result;
    };
    const request = {
      select: () => request,
      eq: () => request,
      single: () => request,
      maybeSingle: () => request,
      abortSignal: (next: AbortSignal) => {
        signal = next;
        return request;
      },
      then: <T>(resolve: (value: Result) => T, reject: (reason: unknown) => T) =>
        (settled ??= settle()).then(resolve, reject),
    };
    return request;
  }

  admin = {
    rpc: (name: string, args: Record<string, unknown> = {}) =>
      this.request(() => this.rpc(name, args)),
    from: (table: string) => this.request(() => this.select(table)),
  } as unknown as SupabaseClient<Database>;

  private async io(step: Step, effect: () => unknown) {
    const { data, error } = this.step(step, effect);
    if (error) throw error;
    return data;
  }

  /** The Git commands the source restore issues, against `refs`. */
  private execGit = async (args: string[]) => {
    const output = (stdout: unknown) => ({ stdout: String(stdout ?? ""), stderr: "" });
    if (args[0] === "bundle" && args[1] === "unbundle")
      return output(`${headSha} ${SOURCE_CHECKPOINT_REF}`);
    if (args[0] === "ls-remote")
      return output(
        await this.io(this.remoteReads++ ? "verify remote" : "read remote", () => {
          const sha = this.refs.get(args.at(-1)!);
          return sha ? `${sha}\t${args.at(-1)}` : "";
        }),
      );
    if (args[0] === "push")
      return output(
        await this.io("push", () => {
          const [sha, ref] = args.at(-1)!.split(/:(.*)/);
          if (this.raced) this.refs.set(ref!, otherSha);
          if (this.refs.has(ref!)) throw new Error("stale info");
          this.refs.set(ref!, sha!);
          return "";
        }),
      );
    return output("");
  };

  install() {
    mocked.bundle.mockImplementation(() => this.io("read bundle", () => bytes));
    mocked.repository.mockImplementation(() =>
      this.io("resolve repository", () => ({
        delivery: { repository_full_name: "acme/app" },
        token: "token",
      })),
    );
    mocked.push.mockImplementation((input: SourceRestoreInput) =>
      restoreAndPushSourceWithWorkspace(input, {
        execGit: this.execGit,
        createWorkspace: async () => ({
          path: "/tmp/fake",
          writeBundle: async () => {},
          close: async () => {},
        }),
      }),
    );
    return this;
  }
}

const warn = vi.spyOn(console, "warn");
beforeEach(() => {
  warn.mockImplementation(() => undefined);
  mocked.pullRequests.mockResolvedValue({ processed: 0, failed: 0 });
});
afterEach(() => {
  vi.resetAllMocks();
});

/** Errors as transports, GitHub and Postgres shape them, each quoting a credential. */
const credentialError = fc
  .record({
    shape: fc.constantFrom("Error", "HTTP error", "Postgres error", "nested cause"),
    text: fc.string({ maxLength: 30 }),
    status: fc.integer({ min: 400, max: 599 }),
  })
  .map(({ shape, text, status }) => {
    const message = `${text} https://x-access-token:${secret}@github.com/acme/app.git`;
    if (shape === "Error") return new Error(message);
    if (shape === "HTTP error")
      return Object.assign(new Error(message), { status, response: { status, data: message } });
    if (shape === "Postgres error") return { message, code: secret, details: message, hint: null };
    return new Error("Request failed", { cause: new Error(message) });
  });

const logged = (label: string) =>
  warn.mock.calls.filter(([first]) => first === `[checkpoint-publication] ${label}`);

describe("checkpoint publication", () => {
  // Fix: f0ffe04a (#575)
  it("moves a session to review only once the retained ref holds exactly the checkpoint commit", async () => {
    const steps: Step[] = [
      "claim",
      "load publication",
      "load source",
      "read bundle",
      "resolve repository",
      "read remote",
      "push",
      "verify remote",
      "adopt",
    ];
    const failure = fc.record({
      step: fc.oneof(
        fc.constantFrom(...steps),
        fc.constantFrom<Step>("push", "verify remote", "adopt"),
      ),
      kind: fc.constantFrom<Failure["kind"]>("lost", "rejection"),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(failure, { maxLength: 2 }), { maxLength: 4 }),
        fc.constantFrom("absent", "absent", "delivered", "other commit", "raced"),
        async (drains, remote) => {
          const world = new World().install();
          if (remote === "delivered") world.refs.set(retainedRef, headSha);
          if (remote === "other commit") world.refs.set(retainedRef, otherSha);
          world.raced = remote === "raced";
          for (const failures of [...drains, []]) {
            world.failures = failures;
            await drainCheckpointPublications(world.admin, { runId, limit: 1 });
            if (world.status === "adopted") expect(world.refAtAdoption).toBe(headSha);
          }
          const deliverable = remote === "absent" || remote === "delivered";
          expect(world.status).toBe(deliverable ? "adopted" : "pending");
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: 0c6842dd (#607)
  it("logs each failed publication once, naming the operation that failed and none of the error's credentials, at every step that can fail it", async () => {
    const operations = {
      claim: "claim_publication",
      "load publication": "load_publication",
      "assert before source": "assert_claim",
      "load source": "load_source",
      "read bundle": "read_bundle",
      "resolve repository": "resolve_repository",
      "assert before restore": "assert_claim",
      "read remote": "restore_push",
      // The restore reports every failure inside it, this check included, as its own.
      "assert before push": "restore_push",
      push: "restore_push",
      "verify remote": "restore_push",
      "assert before adoption": "assert_claim",
      adopt: "adopt_checkpoint",
    } as const;
    for (const step of Object.keys(operations) as (keyof typeof operations)[])
      await fc.assert(
        fc.asyncProperty(
          credentialError,
          // A push that lands and only loses its response is verified, so it does not fail.
          fc.constantFrom<Failure["kind"]>(
            ...(step === "push" ? [] : (["lost"] as const)),
            "rejection",
            "error result",
          ),
          async (error, kind) => {
            warn.mockClear();
            const world = new World().install();
            world.failures = [{ step, kind, error }];
            const result = await drainCheckpointPublications(world.admin, { runId, limit: 1 });
            expect(result).toMatchObject({ adopted: 0, failed: 1 });
            expect(logged("retry scheduled")).toEqual([
              [
                "[checkpoint-publication] retry scheduled",
                expect.objectContaining({ runId, operation: operations[step] }),
              ],
            ]);
            expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
          },
        ),
        { numRuns: 15 },
      );
  });

  // Fix: a89e53b4 (#1047)
  it("reports an adopted checkpoint as adopted at whatever instant the caller aborts", async () => {
    let adopted = 0;
    let unadopted = 0;
    for (const [latency, code] of [
      [0, false],
      [3, false],
      [2, true],
    ] as const)
      for (let tick = 0; tick < 300; tick++) {
        const world = new World(code).install();
        world.latency = latency;
        const controller = new AbortController();
        const publication = publishSessionCheckpoint({
          admin: world.admin,
          runId,
          jobId: "job",
          attemptCount: 2,
          workspaceId: "workspace",
          expectedArtifactVersion: 0,
          artifactMarkdown: "Output",
          signal: controller.signal,
        }).catch((error: unknown) => error);
        for (let waited = 0; waited < tick; waited++) await Promise.resolve();
        controller.abort(new Error("Attempt deadline."));
        const outcome = await publication;
        if (world.status === "adopted") {
          adopted++;
          expect(outcome, `abort after ${tick} microtasks`).toBe("adopted");
        } else {
          unadopted++;
          expect(outcome).toBeInstanceOf(Error);
        }
      }
    expect(Math.min(adopted, unadopted)).toBeGreaterThan(10);
  });

  // Fix: 2f9e0d55 (#1172)
  it("logs each failed follow-up of a recovered adoption once and still reports the adoption", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(credentialError, { nil: undefined }),
        fc.option(credentialError, { nil: undefined }),
        fc.constantFrom<Failure["kind"]>("rejection", "error result"),
        async (drainError, approvalError, kind) => {
          warn.mockClear();
          const world = new World().install();
          mocked.pullRequests.mockImplementation(async () => {
            if (drainError) throw drainError;
            return { processed: 1, failed: 0 };
          });
          if (approvalError)
            world.failures = [{ step: "auto-approve", kind, error: approvalError }];
          const result = await drainCheckpointPublications(world.admin, { limit: 1 });
          expect(result).toMatchObject({ adopted: 1, failed: 0, events: [{ runId }] });
          expect(world.status).toBe("adopted");
          expect(
            logged("adoption follow-up failed").map(
              ([, detail]) => (detail as { followUp: string }).followUp,
            ),
          ).toEqual([
            ...(drainError ? ["canonical_pr_drain"] : []),
            ...(approvalError ? ["plan_auto_approval"] : []),
          ]);
          expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 2f9e0d55 (#1172)
  it("logs a claim release that fails after a failed publication, whether it rejects or returns an error", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Failure["kind"] | null>("rejection", "error result", null),
        credentialError,
        async (kind, error) => {
          warn.mockClear();
          const world = new World().install();
          world.failures = [
            { step: "read bundle", kind: "rejection" },
            ...(kind ? [{ step: "release" as const, kind, error }] : []),
          ];
          const result = await drainCheckpointPublications(world.admin, { limit: 1 });
          expect(result).toMatchObject({ adopted: 0, failed: 1 });
          expect(logged("claim release failed")).toHaveLength(kind ? 1 : 0);
          expect(logged("retry scheduled")).toHaveLength(1);
          expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
        },
      ),
      { numRuns: 40 },
    );
  });
});

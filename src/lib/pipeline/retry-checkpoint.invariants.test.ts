import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";

import { restoreRetryInput, saveRetryCheckpoint } from "./retry-checkpoint";
import { restoreRetryCheckpoint } from "./retry-checkpoint-git";

const BASE_SHA = "a".repeat(40);
const HEAD_SHA = "b".repeat(40);

vi.mock("./retry-checkpoint-git", () => ({ restoreRetryCheckpoint: vi.fn() }));
vi.mock("./source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-checkpoint")>()),
  readSourceBase: async () => "b".repeat(40),
  captureCommittedSourceCheckpoint: async () => ({
    kind: "bundle",
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    bytes: Buffer.from("source"),
    sha256: "c".repeat(64),
  }),
}));

const checkpointRow = {
  source_run_id: "run-0",
  source_attempt_count: 1,
  input_sha: BASE_SHA,
  head_sha: HEAD_SHA,
  checkpoint_path: "workspace-1/run-0-retry-1.bundle",
  bundle_sha256: "c".repeat(64),
};
type Lookup = {
  data: Array<typeof checkpointRow> | null;
  error: { code: string; message: string } | null;
};
const anyRows: fc.Arbitrary<Lookup["data"]> = fc.constantFrom(null, [], [checkpointRow]);
const failedRead = fc.record({
  data: anyRows,
  error: fc.record({
    // PGRST202 is PostgREST's "function not found".
    code: fc.oneof(
      fc.constant("PGRST202"),
      fc.constantFrom("PGRST116", "PGRST301", "42501", "57014", ""),
      fc.string({ maxLength: 8 }),
    ),
    message: fc.string({ maxLength: 20 }),
  }),
});
const lookup = fc.oneof(failedRead, fc.record({ data: anyRows, error: fc.constant(null) }));

function attempt(result: Lookup) {
  const storageCalls: string[] = [];
  const answers: Record<string, { data: unknown; error: unknown }> = {
    get_session_retry_checkpoint: result,
    begin_workspace_resource_operation: { data: "reservation-1", error: null },
    save_session_retry_checkpoint: { data: true, error: null },
  };
  const admin = {
    rpc: (name: string) => ({ abortSignal: async () => answers[name] }),
    storage: {
      from: () => ({
        download: async () => {
          storageCalls.push("download");
          return { data: new Blob(["source"]), error: null };
        },
        upload: async (path: string) => {
          storageCalls.push("upload");
          return { data: { fullPath: path, id: "object-1", path }, error: null };
        },
      }),
    },
  };
  const input = {
    admin: admin as never,
    attemptCount: 2,
    baseSha: BASE_SHA,
    deadlineAt: "2099-01-01T00:00:00.000Z",
    jobId: "job-1",
    runId: "11111111-1111-4111-8111-111111111111",
    sandbox: new FakeSandbox(),
    sensitiveValues: async () => [],
    signal: new AbortController().signal,
    workspaceId: "workspace-1",
  };
  return { input, storageCalls };
}

const outcomeOf = (operation: Promise<boolean>) =>
  operation.then(
    (value) => value,
    (error: Error) => error.message,
  );

describe("reading a Retry checkpoint", () => {
  // Fix: f2da2c0e (#908)
  it("fails a restore on every read error and starts clean only after a successful empty read", async () => {
    await fc.assert(
      fc.asyncProperty(lookup, async (result: Lookup) => {
        vi.mocked(restoreRetryCheckpoint).mockClear();
        const { input, storageCalls } = attempt(result);
        const found = !result.error && (result.data?.length ?? 0) > 0;

        const outcome = await outcomeOf(restoreRetryInput(input));

        expect(outcome).toBe(result.error ? "Could not read the Retry checkpoint." : found);
        expect(storageCalls).toEqual(found ? ["download"] : []);
        expect(restoreRetryCheckpoint).toHaveBeenCalledTimes(found ? 1 : 0);
      }),
      { numRuns: 200 },
    );
  });

  // Fix: f2da2c0e (#908)
  it("fails a save on every read error and stores the work after every successful read", async () => {
    await fc.assert(
      fc.asyncProperty(lookup, async (result: Lookup) => {
        const { input, storageCalls } = attempt(result);

        const outcome = await outcomeOf(saveRetryCheckpoint(input));

        expect(outcome).toBe(result.error ? "Could not read the Retry checkpoint." : true);
        expect(storageCalls).toEqual(result.error ? [] : ["upload"]);
      }),
      { numRuns: 200 },
    );
  });
});

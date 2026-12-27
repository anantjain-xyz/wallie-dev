import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ upload: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/workspaces/resource-operations", () => ({ uploadWorkspaceObject: mocked.upload }));
vi.mock("@/features/github/sandbox-token", () => ({ mintSandboxRepositoryToken: mocked.token }));

import { SourceCaptureError } from "./source-checkpoint";
import {
  prepareSourceDelivery,
  readSourceDeliveryBundle,
  resolveSourceDeliveryRepository,
  SourcePreservationError,
  sourcePreservationDiagnostic,
  type SourceDelivery,
} from "./source-delivery";

const bytes = Buffer.from("private synthetic source");
const checkpoint = {
  kind: "bundle" as const,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  bytes,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
function query<T>(value: T) {
  return Object.assign(Promise.resolve(value), {
    abortSignal: vi.fn(() => Promise.resolve(value)),
  });
}
function makeAdmin(
  input: {
    fallback?: boolean;
    download?: Promise<unknown>;
    prepareError?: boolean;
  } = {},
) {
  const row = {
    run_id: "run",
    workspace_id: "workspace",
    session_id: "session",
    job_id: "job",
    attempt_count: 1,
    repository_id: "repository",
    installation_id: 12,
    repository_full_name: "acme/app",
    branch_name: "wallie/attempt1",
    base_branch: "trunk",
    base_sha: checkpoint.baseSha,
    head_sha: checkpoint.headSha,
    bundle_sha256: checkpoint.sha256,
    bundle_base64: input.fallback ? bytes.toString("base64") : null,
    checkpoint_path: input.fallback ? null : "workspace/run.bundle",
    created_at: "2026-10-01T00:00:00Z",
  } as SourceDelivery;
  const rpc = vi.fn((name: string) => {
    if (name === "prepare_run_source_and_checkpoint_publication")
      return query({
        data: !input.prepareError,
        error: input.prepareError
          ? {
              code: "40001",
              message: "payload private synthetic source",
              details: "payload private synthetic detail",
            }
          : null,
      });
    throw new Error(`Unexpected RPC ${name}`);
  });
  const download = vi.fn(
    () => input.download ?? Promise.resolve({ data: new Blob([bytes]), error: null }),
  );
  const repository = {
    full_name: "acme/app",
    github_installation_id: "installation",
    repo_id: 777,
    is_archived: false,
  };
  const installation = { installation_id: 12 };
  const admin = {
    rpc,
    from: vi.fn((table: string) => {
      const chain = {
        select: () => chain,
        eq: vi.fn(() => chain),
        abortSignal: () => chain,
        maybeSingle: () =>
          query({ data: table === "github_repositories" ? repository : installation, error: null }),
      };
      return chain;
    }),
    storage: { from: vi.fn(() => ({ download })) },
  } as unknown as SupabaseClient<Database>;
  return { admin, rpc, row, download, repository, installation };
}
const prepare = (
  overrides: Pick<Parameters<typeof prepareSourceDelivery>[0], "admin" | "publication"> &
    Partial<Parameters<typeof prepareSourceDelivery>[0]>,
) =>
  prepareSourceDelivery({
    baseBranch: "trunk",
    checkpoint,
    onDurable: vi.fn(),
    repositoryId: "repository",
    runId: "run",
    workspaceId: "workspace",
    ...overrides,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocked.upload.mockResolvedValue({ error: null });
  mocked.token.mockResolvedValue("scoped-token");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => Response.json({ id: 777, full_name: "acme/app" })),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses the deterministic tenant key but confirms the source row before releasing custody", async () => {
  const { admin, rpc } = makeAdmin();
  const durable = vi.fn();
  expect(
    await prepare({
      admin,
      onDurable: durable,
      publication: { artifactMarkdown: "done", expectedArtifactVersion: 0 },
    }),
  ).toBe(true);
  expect(mocked.upload).toHaveBeenCalledWith(
    admin,
    expect.objectContaining({
      path: "workspace/run.bundle",
      bucket: "session-source-checkpoints",
      bytes,
    }),
  );
  expect(mocked.upload.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
  expect(durable).toHaveBeenCalledOnce();
  expect(durable.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[0]);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_run_source_and_checkpoint_publication",
    expect.objectContaining({ p_checkpoint_path: "workspace/run.bundle", p_bundle_base64: "" }),
  );
});

it("atomically prepares source and the full original artifact intent with its version and deadline", async () => {
  const { admin, rpc } = makeAdmin();
  const durable = vi.fn();
  const artifactMarkdown = `# Original output\n${"Detailed artifact output\n".repeat(10_000)}END`;
  const deadlineAt = "2026-11-05T12:30:00.000Z";
  expect(
    await prepare({
      admin,
      onDurable: durable,
      publication: { artifactMarkdown, expectedArtifactVersion: 7, deadlineAt },
    }),
  ).toBe(true);
  expect(durable).toHaveBeenCalledOnce();
  expect(durable.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[0]);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_run_source_and_checkpoint_publication",
    expect.objectContaining({
      p_run_id: "run",
      p_repository_id: "repository",
      p_checkpoint_path: "workspace/run.bundle",
      p_artifact_md: artifactMarkdown,
      p_expected_artifact_version: 7,
      p_deadline_at: deadlineAt,
    }),
  );
  expect((rpc.mock.calls[0] as unknown[])[1]).not.toHaveProperty("p_input_tokens");
  expect((rpc.mock.calls[0] as unknown[])[1]).not.toHaveProperty("p_output_tokens");
});

it.each([
  { inputTokens: 10, outputTokens: 20 },
  { inputTokens: 0, outputTokens: 0 },
])("prepares both usage counts atomically with source and intent: %j", async (usage) => {
  const { admin, rpc } = makeAdmin();
  expect(
    await prepare({
      admin,
      publication: { artifactMarkdown: "Done", expectedArtifactVersion: 1, usage },
    }),
  ).toBe(true);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_run_source_and_checkpoint_publication",
    expect.objectContaining({
      p_run_id: "run",
      p_input_tokens: usage.inputTokens,
      p_output_tokens: usage.outputTokens,
      p_artifact_md: "Done",
      p_checkpoint_path: "workspace/run.bundle",
    }),
  );
});

it("stores the private bundle fallback and publication intent in the same transaction", async () => {
  mocked.upload.mockRejectedValueOnce(new Error("Storage offline"));
  const { admin, rpc } = makeAdmin();
  const durable = vi.fn();
  expect(
    await prepare({
      admin,
      onDurable: durable,
      publication: { artifactMarkdown: "Full original artifact", expectedArtifactVersion: 3 },
    }),
  ).toBe(true);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_run_source_and_checkpoint_publication",
    expect.objectContaining({
      p_checkpoint_path: "",
      p_bundle_base64: bytes.toString("base64"),
      p_artifact_md: "Full original artifact",
      p_expected_artifact_version: 3,
    }),
  );
  expect((rpc.mock.calls[0] as unknown[])[1]).not.toHaveProperty("p_deadline_at");
  expect(durable).toHaveBeenCalledOnce();
  expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(durable.mock.invocationCallOrder[0]);
});

it("prepares no-code source and artifact intent together without uploading or inventing Git output", async () => {
  const { admin, rpc } = makeAdmin();
  expect(
    await prepare({
      admin,
      checkpoint: { kind: "unchanged", baseSha: checkpoint.baseSha, headSha: checkpoint.baseSha },
      publication: { artifactMarkdown: "No code changed", expectedArtifactVersion: 0 },
    }),
  ).toBe(true);
  expect(mocked.upload).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_run_source_and_checkpoint_publication",
    expect.objectContaining({
      p_base_sha: checkpoint.baseSha,
      p_head_sha: checkpoint.baseSha,
      p_bundle_sha256: "",
      p_bundle_base64: "",
      p_checkpoint_path: "",
      p_artifact_md: "No code changed",
    }),
  );
});

it.each([false, true])(
  "keeps combined source-publication errors private (Storage unavailable: %s)",
  async (storageUnavailable) => {
    if (storageUnavailable) mocked.upload.mockRejectedValueOnce(new Error("Storage offline"));
    const { admin } = makeAdmin({ prepareError: true });
    const durable = vi.fn();
    const preparing = prepare({
      admin,
      onDurable: durable,
      publication: { artifactMarkdown: "Private original artifact", expectedArtifactVersion: 3 },
    });
    await expect(preparing).rejects.toThrow("No artifact was published");
    await expect(preparing).rejects.toThrow(
      "Diagnostic: stage=prepare failure=record error=40001.",
    );
    await expect(preparing).rejects.not.toThrow("private synthetic");
    await expect(preparing).rejects.not.toThrow("Private original artifact");
    expect(durable).not.toHaveBeenCalled();
  },
);

it("reports a failed preparation without retrying it", async () => {
  const { admin, rpc } = makeAdmin({ prepareError: true });
  await expect(
    prepare({
      admin,
      publication: { artifactMarkdown: "Done", expectedArtifactVersion: 0 },
    }),
  ).rejects.toThrow("Diagnostic: stage=prepare failure=record error=40001.");
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_run_source_and_checkpoint_publication",
    expect.anything(),
  );
});

it("reads the private DB fallback without Storage", async () => {
  const { admin, row, download } = makeAdmin({ fallback: true });
  const signal = new AbortController().signal;
  expect(await readSourceDeliveryBundle(admin, row, signal)).toEqual(bytes);
  expect(download).not.toHaveBeenCalled();
});

it("reads a durable checkpoint from private Storage when the record has no fallback", async () => {
  const { admin, row, download } = makeAdmin();
  const signal = new AbortController().signal;
  expect(await readSourceDeliveryBundle(admin, row, signal)).toEqual(bytes);
  expect(download).toHaveBeenCalledOnce();
});

it("reloads renamed repository and replacement installation identity on every resolution", async () => {
  const { admin, row, repository, installation } = makeAdmin();
  const signal = new AbortController().signal;
  expect(await resolveSourceDeliveryRepository(admin, row, signal)).toMatchObject({
    token: "scoped-token",
    repositoryNumericId: 777,
    delivery: { repository_full_name: "acme/app", installation_id: 12 },
  });
  repository.full_name = "new-owner/renamed";
  repository.github_installation_id = "new-installation";
  installation.installation_id = 99;
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ id: 777, full_name: "new-owner/renamed" }),
  );
  expect(await resolveSourceDeliveryRepository(admin, row, signal)).toMatchObject({
    delivery: { repository_full_name: "new-owner/renamed", installation_id: 99 },
  });
  expect(mocked.token).toHaveBeenLastCalledWith({
    installationId: 99,
    repositoryFullName: "new-owner/renamed",
    repositoryId: 777,
    purpose: "execution",
    signal,
  });
  expect(row.repository_full_name).toBe("acme/app");
});

it("refuses a reused repository name whose GitHub numeric identity has changed", async () => {
  const { admin, row } = makeAdmin({ fallback: true });
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: 888, full_name: "acme/app" }));
  await expect(
    resolveSourceDeliveryRepository(admin, row, new AbortController().signal),
  ).rejects.toThrow("Source repository identity changed.");
  expect(row.bundle_base64).toBe(bytes.toString("base64"));
});

it.each([
  [
    "names the capture step and exit status",
    "capture" as const,
    new SourceCaptureError("Could not preserve the source checkpoint.", {
      kind: "script",
      step: "index-refresh",
      exitCode: 128,
    }),
    "Diagnostic: stage=capture failure=script step=index-refresh exit=128.",
  ],
  [
    "names a lost sandbox call by its error class",
    "capture" as const,
    new SourceCaptureError("Could not preserve the source checkpoint.", {
      kind: "transport",
      errorName: "TimeoutError",
    }),
    "Diagnostic: stage=capture failure=transport error=TimeoutError.",
  ],
  [
    "keeps only the class of an unexpected error",
    "validation" as const,
    new TypeError("payload private synthetic message"),
    "Diagnostic: stage=validation failure=unexpected error=TypeError.",
  ],
  [
    "drops a free-form error name",
    "validation" as const,
    Object.assign(new Error("payload private synthetic message"), {
      name: "payload private synthetic name",
    }),
    "Diagnostic: stage=validation failure=unexpected.",
  ],
  [
    "keeps the database code from a failed source record",
    "prepare" as const,
    new SourcePreservationError(false, undefined, {
      stage: "prepare",
      failure: "record",
      errorName: "PGRST116",
    }),
    "Diagnostic: stage=prepare failure=record error=PGRST116.",
  ],
])("%s in a preservation failure", (_, stage, cause, diagnostic) => {
  const error = new SourcePreservationError(
    false,
    undefined,
    sourcePreservationDiagnostic(stage, cause),
  );
  expect(error.message).toBe(
    "Source checkpoint could not be recorded. No artifact was published. " +
      `The sandbox is retained until its provider expiry for recovery. ${diagnostic}`,
  );
  expect(error.message).not.toContain("payload private synthetic");
});

it("leaves typed preservation reasons unchanged", () => {
  expect(new SourcePreservationError(true, "lfs").message).toBe(
    "Changed Git LFS files require external payload storage and cannot be checkpointed. " +
      "No artifact was published. The durable checkpoint is retained for recovery.",
  );
});

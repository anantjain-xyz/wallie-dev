import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ upload: vi.fn(), push: vi.fn(), pr: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/workspaces/resource-operations", () => ({ uploadWorkspaceObject: mocked.upload }));
vi.mock("@/features/github/sandbox-token", () => ({ mintSandboxRepositoryToken: mocked.token }));
vi.mock("./source-delivery-sandbox", () => ({ restoreAndPushSourceInSandbox: mocked.push }));
vi.mock("./source-pull-request", () => ({ ensureSourcePullRequest: mocked.pr }));

import { SourceCaptureError } from "./source-checkpoint";
import {
  drainSourceDeliveries,
  prepareSourceDelivery,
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
  input: { fallback?: boolean; download?: Promise<unknown>; prepareError?: boolean } = {},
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
    title: "Build",
    body: "Done",
    status: "pending",
    delivery_attempt_count: 0,
    claim_id: null,
    lease_expires_at: null,
    next_attempt_at: "2026-10-01T00:00:00Z",
    created_at: "2026-10-01T00:00:00Z",
    delivered_at: null,
    delivered_ref: null,
    last_error_code: null,
  } as SourceDelivery;
  const rpc = vi.fn((name: string, args?: Record<string, unknown>) => {
    if (
      name === "prepare_session_source_delivery" ||
      name === "prepare_session_source_and_checkpoint_publication"
    )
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
    if (name === "claim_session_source_delivery") {
      if (row.status !== "pending") return query({ data: null, error: null });
      row.status = "claimed";
      row.claim_id = `lease-${++row.delivery_attempt_count}`;
      return query({ data: row.claim_id, error: null });
    }
    if (name === "assert_session_source_delivery_claim")
      return query({
        data: row.status === "claimed" && row.claim_id === args?.p_claim_id,
        error: null,
      });
    if (
      name === "finish_session_source_delivery" ||
      name === "finish_session_source_delivery_with_ref"
    ) {
      if (row.claim_id !== args?.p_claim_id) return query({ data: false, error: null });
      const delivered = name === "finish_session_source_delivery_with_ref" || args?.p_delivered;
      row.status = delivered ? "delivered" : "pending";
      if (delivered) row.bundle_base64 = null;
      if (name === "finish_session_source_delivery_with_ref")
        row.delivered_ref = (args?.p_delivered_ref as string | null | undefined) ?? null;
      row.claim_id = null;
      return query({ data: true, error: null });
    }
    if (name === "record_session_pull_request") return query({ data: null, error: null });
    throw new Error(`Unexpected RPC ${name}`);
  });
  const download = vi.fn(
    () => input.download ?? Promise.resolve({ data: new Blob([bytes]), error: null }),
  );
  const single = vi.fn(() => query({ data: { ...row }, error: null }));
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
        single,
        maybeSingle: () =>
          query({ data: table === "github_repositories" ? repository : installation, error: null }),
      };
      return chain;
    }),
    storage: { from: vi.fn(() => ({ download })) },
  } as unknown as SupabaseClient<Database>;
  return { admin, rpc, row, download, repository, installation };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocked.upload.mockResolvedValue({ error: null });
  mocked.push.mockResolvedValue("wallie/attempt1");
  mocked.pr.mockResolvedValue(undefined);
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
    await prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "done",
      checkpoint,
      onDurable: durable,
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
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
  expect(rpc).toHaveBeenCalledWith(
    "prepare_session_source_delivery",
    expect.objectContaining({ p_checkpoint_path: "workspace/run.bundle", p_bundle_base64: "" }),
  );
});

it("atomically prepares source and the full original artifact intent with its version and deadline", async () => {
  const { admin, rpc } = makeAdmin();
  const durable = vi.fn();
  const artifactMarkdown = `# Original output\n${"Detailed artifact output\n".repeat(10_000)}END`;
  const deadlineAt = "2026-11-05T12:30:00.000Z";
  expect(
    await prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: artifactMarkdown,
      checkpoint,
      onDurable: durable,
      publication: { artifactMarkdown, expectedArtifactVersion: 7, deadlineAt },
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    }),
  ).toBe(true);
  expect(durable).toHaveBeenCalledOnce();
  expect(durable.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[0]);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_session_source_and_checkpoint_publication",
    expect.objectContaining({
      p_run_id: "run",
      p_repository_id: "repository",
      p_checkpoint_path: "workspace/run.bundle",
      p_artifact_md: artifactMarkdown,
      p_expected_artifact_version: 7,
      p_deadline_at: deadlineAt,
      p_body: artifactMarkdown.slice(0, 60_000),
    }),
  );
  expect(mocked.push).not.toHaveBeenCalled();
  expect(mocked.pr).not.toHaveBeenCalled();
  expect(rpc.mock.calls[0][1]).not.toHaveProperty("p_input_tokens");
  expect(rpc.mock.calls[0][1]).not.toHaveProperty("p_output_tokens");
});

it.each([
  { inputTokens: 10, outputTokens: 20 },
  { inputTokens: 0, outputTokens: 0 },
  { inputTokens: 0, outputTokens: 20 },
  { inputTokens: 10, outputTokens: 0 },
])("prepares both usage counts atomically with source and intent: %j", async (usage) => {
  const { admin, rpc } = makeAdmin();
  expect(
    await prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "Done",
      checkpoint,
      onDurable: vi.fn(),
      publication: { artifactMarkdown: "Done", expectedArtifactVersion: 1, usage },
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    }),
  ).toBe(true);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_session_source_and_checkpoint_publication",
    expect.objectContaining({
      p_run_id: "run",
      p_input_tokens: usage.inputTokens,
      p_output_tokens: usage.outputTokens,
      p_artifact_md: "Done",
      p_checkpoint_path: "workspace/run.bundle",
    }),
  );
  expect(mocked.push).not.toHaveBeenCalled();
});

it("waits for the source, artifact and usage transaction receipt before resolving preparation", async () => {
  const { admin, rpc } = makeAdmin();
  const durable = vi.fn();
  let acknowledge!: (value: { data: boolean; error: null }) => void;
  const receipt = new Promise<{ data: boolean; error: null }>((resolve) => {
    acknowledge = resolve;
  });
  rpc.mockImplementationOnce(() => Object.assign(receipt, { abortSignal: vi.fn(() => receipt) }));
  let resolved = false;
  const preparing = prepareSourceDelivery({
    admin,
    baseBranch: "trunk",
    body: "Done",
    checkpoint,
    onDurable: durable,
    publication: {
      artifactMarkdown: "Done",
      expectedArtifactVersion: 1,
      usage: { inputTokens: 10, outputTokens: 20 },
    },
    repositoryId: "repository",
    runId: "run",
    title: "Build",
    workspaceId: "workspace",
  }).then((prepared) => {
    resolved = true;
    return prepared;
  });
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce());
  expect(rpc).toHaveBeenCalledWith(
    "prepare_session_source_and_checkpoint_publication",
    expect.objectContaining({ p_input_tokens: 10, p_output_tokens: 20 }),
  );
  expect(resolved).toBe(false);
  expect(durable).not.toHaveBeenCalled();
  expect(mocked.push).not.toHaveBeenCalled();
  acknowledge({ data: true, error: null });
  await expect(preparing).resolves.toBe(true);
  expect(durable).toHaveBeenCalledOnce();
});

it("stores the private bundle fallback and publication intent in the same transaction", async () => {
  mocked.upload.mockRejectedValueOnce(new Error("Storage offline"));
  const { admin, rpc } = makeAdmin();
  const durable = vi.fn();
  expect(
    await prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "PR summary",
      checkpoint,
      onDurable: durable,
      publication: { artifactMarkdown: "Full original artifact", expectedArtifactVersion: 3 },
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    }),
  ).toBe(true);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_session_source_and_checkpoint_publication",
    expect.objectContaining({
      p_checkpoint_path: "",
      p_bundle_base64: bytes.toString("base64"),
      p_artifact_md: "Full original artifact",
      p_expected_artifact_version: 3,
    }),
  );
  expect(rpc.mock.calls[0][1]).not.toHaveProperty("p_deadline_at");
  expect(durable).toHaveBeenCalledOnce();
  expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(durable.mock.invocationCallOrder[0]);
});

it("prepares no-code source and artifact intent together without uploading or inventing Git output", async () => {
  const { admin, rpc } = makeAdmin();
  expect(
    await prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "No code changed",
      checkpoint: { kind: "unchanged", baseSha: checkpoint.baseSha, headSha: checkpoint.baseSha },
      onDurable: vi.fn(),
      publication: { artifactMarkdown: "No code changed", expectedArtifactVersion: 0 },
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    }),
  ).toBe(true);
  expect(mocked.upload).not.toHaveBeenCalled();
  expect(mocked.push).not.toHaveBeenCalled();
  expect(mocked.pr).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "prepare_session_source_and_checkpoint_publication",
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
    const preparing = prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "Private PR body",
      checkpoint,
      onDurable: durable,
      publication: { artifactMarkdown: "Private original artifact", expectedArtifactVersion: 3 },
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    });
    await expect(preparing).rejects.toThrow("No artifact was published");
    await expect(preparing).rejects.toThrow(
      "Diagnostic: stage=prepare failure=record error=40001.",
    );
    await expect(preparing).rejects.not.toThrow("private synthetic");
    await expect(preparing).rejects.not.toThrow("Private original artifact");
    expect(durable).not.toHaveBeenCalled();
    expect(mocked.push).not.toHaveBeenCalled();
    expect(mocked.pr).not.toHaveBeenCalled();
  },
);

it("uses the bounded private DB fallback during a Storage outage and restores it on retry", async () => {
  mocked.upload.mockRejectedValue(new Error("Storage offline"));
  const { admin, rpc, row, download } = makeAdmin({ fallback: true });
  const durable = vi.fn();
  await prepareSourceDelivery({
    admin,
    baseBranch: "trunk",
    body: "done",
    checkpoint,
    onDurable: durable,
    repositoryId: "repository",
    runId: "run",
    title: "Build",
    workspaceId: "workspace",
  });
  expect(rpc).toHaveBeenCalledWith(
    "prepare_session_source_delivery",
    expect.objectContaining({ p_checkpoint_path: "", p_bundle_base64: bytes.toString("base64") }),
  );
  expect(durable).toHaveBeenCalledOnce();
  mocked.push.mockRejectedValueOnce(new Error("Git unavailable"));
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 0, failed: 1 });
  expect(row.bundle_base64).toBe(bytes.toString("base64"));
  expect(row.status).toBe("pending");
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 1, failed: 0 });
  expect(download).not.toHaveBeenCalled();
  expect(mocked.push).toHaveBeenLastCalledWith(
    expect.objectContaining({ bytes, remoteUrl: "https://github.com/acme/app.git" }),
    expect.objectContaining({ runId: "run", workspaceId: "workspace" }),
  );
  expect(row.bundle_base64).toBeNull();
  expect(row.status).toBe("delivered");
});

it("uses the recovered Git branch for both the pull request and its recorded identity", async () => {
  const branch = `wallie/recovery/${"c".repeat(64)}`;
  const { admin, rpc } = makeAdmin({ fallback: true });
  const { ensureSourcePullRequest } =
    await vi.importActual<typeof import("./source-pull-request")>("./source-pull-request");
  mocked.push.mockResolvedValue(branch);
  mocked.pr.mockImplementation(ensureSourcePullRequest);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id: 777, full_name: "acme/app" }))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(
      Response.json({
        number: 42,
        html_url: "https://github.com/acme/app/pull/42",
        draft: false,
        state: "open",
        merged_at: null,
        updated_at: "2026-10-01T00:00:00Z",
        head: { ref: branch, sha: checkpoint.headSha, repo: { full_name: "acme/app" } },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 1, failed: 0 });
  expect(mocked.pr).toHaveBeenCalledWith(
    expect.objectContaining({ delivery: expect.objectContaining({ branch_name: branch }) }),
  );
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({ head: branch });
  expect(rpc).toHaveBeenCalledWith(
    "record_session_pull_request",
    expect.objectContaining({ target_branch_name: branch, source_pull_request_number: 42 }),
  );
  expect(rpc).toHaveBeenCalledWith(
    "finish_session_source_delivery_with_ref",
    expect.objectContaining({ p_delivered_ref: `refs/heads/${branch}` }),
  );
});

it("records no remote ref for no-code output instead of inventing a pushed branch", async () => {
  const { admin, rpc, row } = makeAdmin();
  row.head_sha = row.base_sha;
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 1, failed: 0 });
  expect(mocked.push).not.toHaveBeenCalled();
  expect(mocked.pr).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith(
    "finish_session_source_delivery_with_ref",
    expect.not.objectContaining({ p_delivered_ref: expect.anything() }),
  );
  expect(row.delivered_ref).toBeNull();
});

it("does not report durability when both storage and database writes fail or expose source in its error", async () => {
  mocked.upload.mockRejectedValue(new Error("Storage offline"));
  const { admin } = makeAdmin({ prepareError: true });
  const durable = vi.fn();
  await expect(
    prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "done",
      checkpoint,
      onDurable: durable,
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    }),
  ).rejects.toThrow("No artifact was published");
  expect(durable).not.toHaveBeenCalled();
});

it("keeps the sandbox recoverable when the upload succeeds but the source receipt fails", async () => {
  const { admin } = makeAdmin({ prepareError: true });
  const durable = vi.fn();
  await expect(
    prepareSourceDelivery({
      admin,
      baseBranch: "trunk",
      body: "done",
      checkpoint,
      onDurable: durable,
      repositoryId: "repository",
      runId: "run",
      title: "Build",
      workspaceId: "workspace",
    }),
  ).rejects.toThrow("The sandbox is retained until its provider expiry for recovery.");
  expect(durable).not.toHaveBeenCalled();
  expect(mocked.upload).toHaveBeenCalledWith(
    admin,
    expect.objectContaining({ path: "workspace/run.bundle" }),
  );
});

it("retries PR or metadata failure without discarding the durable checkpoint", async () => {
  const { admin, row } = makeAdmin();
  mocked.pr.mockRejectedValueOnce(new Error("PR failed"));
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 0, failed: 1 });
  expect(row.checkpoint_path).toBe("workspace/run.bundle");
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 1, failed: 0 });
  expect(mocked.push).toHaveBeenCalledTimes(2);
  expect(mocked.pr).toHaveBeenCalledTimes(2);
});

it("bounds a hung download and fences its late continuation before GitHub writes", async () => {
  let resolve!: (value: unknown) => void;
  const { admin, row } = makeAdmin({
    download: new Promise((r) => {
      resolve = r;
    }),
  });
  expect(await drainSourceDeliveries(admin, { limit: 1, timeoutMs: 10 })).toEqual({
    delivered: 0,
    failed: 1,
  });
  expect(row.status).toBe("claimed");
  resolve({ data: new Blob([bytes]), error: null });
  await new Promise((r) => setTimeout(r, 0));
  expect(mocked.token).not.toHaveBeenCalled();
  expect(mocked.push).not.toHaveBeenCalled();
});

it("reloads renamed repository and replacement installation identity on every retry", async () => {
  const { admin, row, repository, installation } = makeAdmin();
  mocked.push.mockRejectedValueOnce(new Error("temporary failure"));
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 0, failed: 1 });
  repository.full_name = "new-owner/renamed";
  repository.github_installation_id = "new-installation";
  installation.installation_id = 99;
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ id: 777, full_name: "new-owner/renamed" }),
  );
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 1, failed: 0 });
  expect(mocked.token).toHaveBeenLastCalledWith({
    installationId: 99,
    repositoryFullName: "new-owner/renamed",
    repositoryId: 777,
    purpose: "execution",
    signal: expect.any(AbortSignal),
  });
  expect(mocked.push).toHaveBeenLastCalledWith(
    expect.objectContaining({ remoteUrl: "https://github.com/new-owner/renamed.git" }),
    expect.objectContaining({ runId: "run", workspaceId: "workspace" }),
  );
  expect(mocked.pr).toHaveBeenLastCalledWith(
    expect.objectContaining({
      delivery: expect.objectContaining({
        repository_full_name: "new-owner/renamed",
        installation_id: 99,
      }),
    }),
  );
  expect(row.repository_full_name).toBe("acme/app");
});

it("refuses a reused repository name whose GitHub numeric identity has changed", async () => {
  const { admin, row } = makeAdmin({ fallback: true });
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: 888, full_name: "acme/app" }));
  expect(await drainSourceDeliveries(admin, { limit: 1 })).toEqual({ delivered: 0, failed: 1 });
  expect(mocked.push).not.toHaveBeenCalled();
  expect(mocked.pr).not.toHaveBeenCalled();
  expect(row.bundle_base64).toBe(bytes.toString("base64"));
  expect(row.status).toBe("pending");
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

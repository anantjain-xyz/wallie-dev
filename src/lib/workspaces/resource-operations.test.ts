import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateSessionSandboxInput } from "@/lib/sandbox/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const mocked = vi.hoisted(() => ({ createSessionSandbox: vi.fn() }));
vi.mock("@/lib/sandbox", () => ({ createSessionSandbox: mocked.createSessionSandbox }));

import { createWorkspaceSessionSandbox, uploadWorkspaceObject } from "./resource-operations";

const input = {
  agentProvider: "codex",
  baseBranch: "main",
  branch: "wallie/test",
  implementation: "fake",
  onSandboxCreated: async () => undefined,
  installationToken: "fixture-token",
  repoFullName: "test/repo",
  sessionId: "session-1",
  workspaceId: "workspace-1",
} satisfies CreateSessionSandboxInput;

function client(
  options: { deleting?: boolean; recordFailure?: boolean; reserveFailure?: boolean } = {},
) {
  const operations: Array<{ id: string; resourceId: string | null; settled: boolean }> = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "begin_workspace_resource_operation") {
      if (options.reserveFailure)
        return { data: null, error: new Error("Workspace deletion is in progress.") };
      operations.push({ id: "operation-1", resourceId: null, settled: false });
      return { data: "operation-1", error: null };
    }
    if (name === "record_workspace_resource_operation") {
      if (options.recordFailure) return { data: null, error: new Error("Database unavailable") };
      operations[0]!.resourceId = args.p_resource_id as string;
      return { data: !options.deleting, error: null };
    }
    if (name === "settle_workspace_resource_operation") {
      if (args.p_transferred && !options.deleting) operations.splice(0);
      else operations[0]!.settled = true;
      return { data: null, error: null };
    }
    throw new Error(`Unexpected RPC ${name}`);
  });
  const eq = vi.fn(async () => ({ error: null }));
  const update = vi.fn(() => ({ eq }));
  return { admin: { from: () => ({ update }), rpc } as never, eq, operations, rpc, update };
}

describe("workspace resource admission", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    "workspace-1/%2e%2e/file",
    "workspace-1/../file",
    "workspace-1/./file",
    "workspace-1//file",
    "workspace-1/file?x",
    "workspace-1/file#x",
    "workspace-1\\file",
    "",
  ])("refuses the storage path %j before reserving or uploading", async (path) => {
    const state = client();
    await expect(
      uploadWorkspaceObject(state.admin, {
        bucket: "workspace-avatars",
        bytes: Buffer.from("image"),
        contentType: "image/png",
        path,
        workspaceId: "workspace-1",
      }),
    ).rejects.toThrow("Storage object path is invalid.");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("persists the sandbox identity before the run ownership callback and transfers only after setup", async () => {
    const state = client();
    const owned: string[] = [];
    const onSandboxCreated = vi.fn(async ({ sandboxId }: { sandboxId: string }) => {
      expect(state.operations).toEqual([
        { id: "operation-1", resourceId: "sandbox-1", settled: false },
      ]);
      owned.push(sandboxId);
    });
    mocked.createSessionSandbox.mockImplementationOnce(
      async (request: CreateSessionSandboxInput) => {
        await request.onSandboxCreated?.({ provider: "fake", sandboxId: "sandbox-1" });
        return { id: "sandbox-1" };
      },
    );
    expect(
      await createWorkspaceSessionSandbox(state.admin, { ...input, onSandboxCreated }),
    ).toEqual({ id: "sandbox-1" });
    expect(owned).toEqual(["sandbox-1"]);
    expect(state.operations).toEqual([]);
  });

  it("shortens the recovery wait once the sandbox ID is recorded", async () => {
    const state = client();
    const recordedRecoveryAfter = new Date("2026-12-01T00:15:00Z");
    mocked.createSessionSandbox.mockImplementationOnce(
      async (request: CreateSessionSandboxInput) => {
        expect(state.update).not.toHaveBeenCalled();
        await request.onSandboxCreated?.({ provider: "fake", sandboxId: "sandbox-1" });
        expect(state.operations[0]).toMatchObject({ resourceId: "sandbox-1", settled: false });
        expect(state.update).toHaveBeenCalledExactlyOnceWith({
          recovery_after: "2026-12-01T00:15:00.000Z",
        });
      },
    );
    await createWorkspaceSessionSandbox(state.admin, { ...input, recordedRecoveryAfter });
    expect(state.update).toHaveBeenCalledOnce();
    expect(state.eq).toHaveBeenCalledExactlyOnceWith("id", "operation-1");
  });

  it("rejects remote creation when deletion already fenced admission", async () => {
    const state = client({ reserveFailure: true });
    await expect(createWorkspaceSessionSandbox(state.admin, input)).rejects.toThrow(
      "Workspace deletion is in progress.",
    );
    expect(state.operations).toEqual([]);
    expect(mocked.createSessionSandbox).not.toHaveBeenCalled();
  });

  it("checks the exact saved reservation before issuing provider work", async () => {
    const state = client();
    const onSandboxReserved = vi.fn(async (operationId: string) => {
      expect(state.operations).toEqual([{ id: operationId, resourceId: null, settled: false }]);
      expect(mocked.createSessionSandbox).not.toHaveBeenCalled();
      throw new Error("Workflow no longer owns this attempt.");
    });
    await expect(
      createWorkspaceSessionSandbox(state.admin, { ...input, onSandboxReserved }),
    ).rejects.toThrow("Workflow no longer owns this attempt.");
    expect(onSandboxReserved).toHaveBeenCalledExactlyOnceWith("operation-1");
    expect(mocked.createSessionSandbox).not.toHaveBeenCalled();
  });

  it("retains a late sandbox ID for deletion cleanup without granting run ownership", async () => {
    const state = client({ deleting: true });
    const owner = vi.fn();
    mocked.createSessionSandbox.mockImplementationOnce(
      async (request: CreateSessionSandboxInput) => {
        await request.onSandboxCreated?.({ provider: "fake", sandboxId: "late-sandbox" });
      },
    );
    await expect(
      createWorkspaceSessionSandbox(state.admin, { ...input, onSandboxCreated: owner }),
    ).rejects.toThrow("Workspace deletion is in progress.");
    expect(state.operations).toEqual([
      { id: "operation-1", resourceId: "late-sandbox", settled: true },
    ]);
    expect(owner).not.toHaveBeenCalled();
  });

  it("leaves an unknown acquisition pending when saving its ID fails", async () => {
    const state = client({ recordFailure: true });
    mocked.createSessionSandbox.mockImplementationOnce(
      async (request: CreateSessionSandboxInput) => {
        await request.onSandboxCreated?.({ provider: "fake", sandboxId: "unrecorded-sandbox" });
      },
    );
    await expect(createWorkspaceSessionSandbox(state.admin, input)).rejects.toThrow(
      "Database unavailable",
    );
    expect(state.operations).toEqual([{ id: "operation-1", resourceId: null, settled: false }]);
  });

  it("passes the persisted reservation into provider create before a response can be lost", async () => {
    const state = client();
    mocked.createSessionSandbox.mockImplementationOnce(
      async (request: CreateSessionSandboxInput) => {
        expect(request.acquisition).toEqual({
          operationId: "operation-1",
          workspaceId: "workspace-1",
        });
        expect(state.operations[0]).toEqual({
          id: "operation-1",
          resourceId: null,
          settled: false,
        });
        throw new Error("Create response lost");
      },
    );
    await expect(createWorkspaceSessionSandbox(state.admin, input)).rejects.toThrow(
      "Create response lost",
    );
    expect(state.operations).toEqual([{ id: "operation-1", resourceId: null, settled: false }]);
  });

  it("retains cleanup ownership when a canceled run refuses its sandbox", async () => {
    const state = client();
    mocked.createSessionSandbox.mockImplementationOnce(
      async (request: CreateSessionSandboxInput) => {
        await request.onSandboxCreated?.({ provider: "fake", sandboxId: "canceled-sandbox" });
      },
    );
    await expect(
      createWorkspaceSessionSandbox(state.admin, {
        ...input,
        onSandboxCreated: async () => {
          throw new Error("Canceled attempt");
        },
      }),
    ).rejects.toThrow("Canceled attempt");
    expect(state.operations).toEqual([
      { id: "operation-1", resourceId: "canceled-sandbox", settled: true },
    ]);
  });

  it("reserves the exact upload path and keeps ambiguous upload failures recoverable", async () => {
    const state = client();
    const upload = vi.fn().mockResolvedValue({ error: { message: "Lost upload acknowledgement" } });
    const admin = { rpc: state.rpc, storage: { from: vi.fn(() => ({ upload })) } };
    const result = await uploadWorkspaceObject(admin as never, {
      bucket: "session-attachments",
      bytes: Buffer.from("image"),
      contentType: "image/png",
      path: "workspace-1/attachment.png",
      workspaceId: "workspace-1",
    });
    expect(result.error).toEqual({ message: "Lost upload acknowledgement" });
    expect(state.rpc).toHaveBeenCalledWith(
      "begin_workspace_resource_operation",
      expect.objectContaining({
        p_kind: "upload",
        p_storage_bucket: "session-attachments",
        p_resource_id: "workspace-1/attachment.png",
        p_workspace_id: "workspace-1",
      }),
    );
    expect(state.operations).toEqual([{ id: "operation-1", resourceId: null, settled: false }]);
  });

  it("cancels the real Storage request without settling its recoverable reservation", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (resource: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(resource instanceof Request ? resource.url : resource).pathname;
      requests.push(path);
      if (path.includes("/rpc/begin_workspace_resource_operation"))
        return Response.json("operation-1");
      if (path.includes("/storage/v1/object/")) {
        const signal = init?.signal;
        if (!signal) throw new Error("Storage transport did not receive the upload signal.");
        started.resolve(signal);
        return new Promise<Response>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return Response.json([]);
    });
    try {
      const admin = createSupabaseAdminClient({
        NEXT_PUBLIC_SUPABASE_URL: "https://upload.fixture.test",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-only",
        SUPABASE_SECRET_KEY: "fixture-only",
      });
      const cancel = new AbortController();
      const reason = new Error("Upload deadline");
      const outcome = expect(
        uploadWorkspaceObject(admin, {
          bucket: "session-source-checkpoints",
          bytes: Buffer.from("fixture"),
          contentType: "application/octet-stream",
          path: "workspace-1/checkpoint.bundle",
          workspaceId: "workspace-1",
          signal: cancel.signal,
        }),
      ).rejects.toThrow("Upload deadline");
      const transport = await started.promise;
      cancel.abort(reason);
      await outcome;
      expect(transport.reason).toBe(reason);
      expect((await admin.from("workspaces").select("id")).error).toBeNull();
      expect(requests).toEqual([
        "/rest/v1/rpc/begin_workspace_resource_operation",
        "/storage/v1/object/session-source-checkpoints/workspace-1/checkpoint.bundle",
        "/rest/v1/workspaces",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a successful deferred upload reserved for its metadata transaction", async () => {
    const state = client();
    const upload = vi.fn().mockResolvedValue({ error: null });
    const admin = { rpc: state.rpc, storage: { from: vi.fn(() => ({ upload })) } };
    const result = await uploadWorkspaceObject(admin as never, {
      bucket: "session-source-checkpoints",
      bytes: Buffer.from("source"),
      contentType: "application/octet-stream",
      deferTransfer: true,
      path: "workspace-1/source.bundle",
      workspaceId: "workspace-1",
    });

    expect(result).toEqual({ error: null, operationId: "operation-1" });
    expect(upload).toHaveBeenCalledOnce();
    expect(state.operations).toEqual([{ id: "operation-1", resourceId: null, settled: false }]);
  });
});

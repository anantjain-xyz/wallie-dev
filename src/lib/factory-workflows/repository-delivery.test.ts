import { expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ read: vi.fn(), repository: vi.fn() }));
vi.mock("@/lib/pipeline/source-delivery", () => ({
  resolveSourceDeliveryRepository: mocked.repository,
}));
vi.mock("@/lib/pipeline/source-delivery-sandbox", () => ({
  readRetainedSourceRefInSandbox: mocked.read,
  restoreAndPushSourceInSandbox: vi.fn(),
}));

import { drainFactoryWorkflowRepositoryDeliveries } from "./repository-delivery";

it("runs the publication pass when secondary validation dispatch fails", async () => {
  const dispatchFailure = new Error("Secondary validation queue unavailable");
  const scope = {
    root_session_id: "root",
    workspace_id: "workspace",
    factory_id: "factory",
    generation: 1,
    ownership_token: "owner",
    join_id: "join",
    repository_id: "repository",
  };
  const rpc = vi.fn((name: string) => ({
    abortSignal: async () => {
      if (name === "dispatch_next_factory_workflow_repository_validation") {
        return { data: null, error: dispatchFailure };
      }
      if (name === "list_factory_workflow_repository_deliveries") {
        return { data: [scope], error: null };
      }
      if (name === "claim_factory_workflow_repository_delivery") {
        return { data: null, error: null };
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  }));

  await expect(drainFactoryWorkflowRepositoryDeliveries({ rpc } as never)).rejects.toBe(
    dispatchFailure,
  );
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    "dispatch_next_factory_workflow_repository_validation",
    "list_factory_workflow_repository_deliveries",
    "claim_factory_workflow_repository_delivery",
  ]);
});

it.each([
  ["publishes to a renamed repository by its current name", 82, true],
  ["refuses another repository", 83, false],
])("%s", async (_label, repositoryNumericId, published) => {
  const id = (n: number) => `67500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const scope = {
    root_session_id: id(1),
    workspace_id: id(2),
    factory_id: id(3),
    generation: 1,
    ownership_token: id(4),
    join_id: id(5),
    repository_id: id(6),
  };
  const sha = "a".repeat(40);
  const retainedRef = `refs/wallie/checkpoints/${id(7)}/${sha}`;
  const claim = {
    target: {
      workspace_id: scope.workspace_id,
      factory_id: scope.factory_id,
      root_session_id: scope.root_session_id,
      join_id: scope.join_id,
      repository_id: scope.repository_id,
      parent_session_id: id(8),
      installation_numeric_id: 81,
      repository_numeric_id: 82,
      repository_full_name: "fixture/before",
      expected_head_receipt_id: id(9),
      base_sha: "b".repeat(40),
      grant_id: id(10),
      grant_version: 1,
    },
    intent: {
      candidate_sha: sha,
      tree_sha: "c".repeat(40),
      bundle_sha256: "d".repeat(64),
      retained_ref: retainedRef,
    },
    validation: { validation_run_id: id(7) },
    generation: scope.generation,
    leaseId: id(11),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const answers: Record<string, unknown> = {
    list_factory_workflow_repository_deliveries: [scope],
    claim_factory_workflow_repository_delivery: claim,
    settle_factory_workflow_repository_delivery: "current",
  };
  const rpc = vi.fn((name: string) => ({
    abortSignal: async () => ({ data: answers[name] ?? null, error: null }),
  }));
  mocked.repository.mockResolvedValue({
    repositoryNumericId,
    token: "synthetic-token",
    delivery: { installation_id: 81, repository_full_name: "fixture/after" },
  });
  mocked.read.mockResolvedValue(sha);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  mocked.read.mockClear();
  await drainFactoryWorkflowRepositoryDeliveries({ rpc } as never);
  if (published)
    expect(mocked.read).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteUrl: "https://github.com/fixture/after.git",
        ref: retainedRef,
      }),
      expect.anything(),
    );
  else expect(mocked.read).not.toHaveBeenCalled();
});

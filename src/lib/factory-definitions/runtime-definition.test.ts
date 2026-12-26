import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadActiveFactoryExecution,
  loadPinnedFactoryExecution,
  resetPinnedFactoryExecutionCacheForTests,
} from "./runtime-definition";

const uuid = (suffix: number) => `10000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const workspaceId = uuid(1);
const revisionId = uuid(2);
const definitionJson = JSON.stringify({
  schemaVersion: 1,
  kind: "serial",
  pipelineId: uuid(3),
  repositoryId: uuid(4),
  sandboxProvider: "e2b",
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: "high",
    concurrencyLimit: 1,
    stallTimeoutMs: 300_000,
    maxRetries: 2,
    maxTurns: 5,
  },
  executionPolicyRevisionId: null,
  deliveryPolicyRevisionId: null,
  skillIds: [],
  toolIds: [],
  operatingRuleStageIds: [],
  stages: [{ id: uuid(5), slug: "plan", name: "Plan", previousStageIds: [] }],
});
const row = {
  definition_json: definitionJson,
  canonical_digest: createHash("sha256").update(definitionJson).digest("hex"),
};
const pin = (revision = revisionId, workspace = workspaceId) => ({
  workspace_id: workspace,
  factory_definition_revision_id: revision,
  execute_pinned_definition: true,
});

type Result = { data: unknown; error: unknown };

function fakeClient(revision: () => Result = () => ({ data: row, error: null })) {
  const revisionReads = vi.fn(revision);
  const from = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      abortSignal: () => query,
      maybeSingle: async (): Promise<Result> => {
        if (table === "factory_definition_revisions") return revisionReads();
        if (table === "factory_definition_activations")
          return { data: { revision_id: revisionId, activation_number: 1 }, error: null };
        return { data: { id: uuid(6) }, error: null };
      },
    };
    return query;
  };
  return { client: { from } as never, revisionReads };
}

describe("loadPinnedFactoryExecution", () => {
  beforeEach(resetPinnedFactoryExecutionCacheForTests);

  it("reads a pinned revision once for the four loads of an approval", async () => {
    const { client, revisionReads } = fakeClient();
    const loads = [];
    for (let load = 0; load < 4; load += 1) {
      loads.push(await loadPinnedFactoryExecution(client, pin()));
    }
    expect(revisionReads).toHaveBeenCalledTimes(1);
    expect(loads[0]).toMatchObject({ canonicalDigest: row.canonical_digest });
    expect(loads.slice(1)).toEqual([loads[0], loads[0], loads[0]]);
  });

  it("does not share changes between callers", async () => {
    const { client } = fakeClient();
    for (let load = 0; load < 3; load += 1) {
      const execution = await loadPinnedFactoryExecution(client, pin());
      expect(execution?.stages[0]?.name).toBe("Plan");
      execution!.stages[0]!.name = "Changed";
    }
  });

  it("keeps workspaces and revisions apart", async () => {
    const { client, revisionReads } = fakeClient();
    await loadPinnedFactoryExecution(client, pin());

    const other = fakeClient(() => ({ data: null, error: null }));
    await expect(
      loadPinnedFactoryExecution(other.client, pin(revisionId, uuid(7))),
    ).rejects.toThrow("unavailable in this workspace");
    await loadPinnedFactoryExecution(client, pin(uuid(8)));
    expect(revisionReads).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a query error", { data: null, error: new Error("read failed") }, "read failed"],
    ["a missing row", { data: null, error: null }, "unavailable in this workspace"],
    [
      "a corrupt row",
      { data: { ...row, canonical_digest: "0".repeat(64) }, error: null },
      "failed validation",
    ],
  ])("retries after %s", async (_name, failure, message) => {
    const { client, revisionReads } = fakeClient();
    revisionReads.mockReturnValueOnce(failure);
    await expect(loadPinnedFactoryExecution(client, pin())).rejects.toThrow(message);
    await expect(loadPinnedFactoryExecution(client, pin())).resolves.not.toBeNull();
    expect(revisionReads).toHaveBeenCalledTimes(2);
  });

  it("still honours an aborted signal on a cached revision", async () => {
    const { client } = fakeClient();
    await loadPinnedFactoryExecution(client, pin());
    await expect(
      loadPinnedFactoryExecution(client, pin(), AbortSignal.abort(new Error("stopped"))),
    ).rejects.toThrow("stopped");
  });

  it("drops the oldest revision past 50 entries", async () => {
    const { client, revisionReads } = fakeClient();
    for (let index = 0; index <= 50; index += 1) {
      await loadPinnedFactoryExecution(client, pin(uuid(100 + index)));
    }
    revisionReads.mockClear();
    await loadPinnedFactoryExecution(client, pin(uuid(101)));
    expect(revisionReads).not.toHaveBeenCalled();
    await loadPinnedFactoryExecution(client, pin(uuid(100)));
    expect(revisionReads).toHaveBeenCalledTimes(1);
  });

  it("leaves the active-revision path on its own query", async () => {
    const { client, revisionReads } = fakeClient();
    await loadPinnedFactoryExecution(client, pin());
    await loadActiveFactoryExecution(client, workspaceId);
    await loadActiveFactoryExecution(client, workspaceId);
    expect(revisionReads).toHaveBeenCalledTimes(3);
  });
});

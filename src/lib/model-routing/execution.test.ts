import { describe, expect, it, vi } from "vitest";

import {
  loadRoutedFactoryExecution,
  resolveRoutedFactoryExecutionProfile,
  type RoutedFactoryExecution,
} from "./execution";

const id = (suffix: number) => `7c000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const [planId, buildId, reviewId] = [id(1), id(2), id(3)];

const routed: RoutedFactoryExecution = {
  version: 1,
  configuration: {
    agentId: id(4),
    definitionRevisionId: id(5),
    experimentId: id(6),
    qualificationId: id(7),
    modelKey: "openai/gpt-4.1-2025-04-14",
    harness: "codex",
    workerRuntime: "node",
  },
  benchmarkCandidateKey: "a".repeat(64),
  definitionDigest: "b".repeat(64),
  modelName: "gpt-4.1-2025-04-14",
  effort: "medium",
  sandboxProvider: "vercel",
  sandboxConnectionRevision: id(8),
  credentialBindingId: null,
  implementationAgent: { agentId: id(4), promptRevisionId: id(9), promptSha256: "c".repeat(64) },
};

const definition = {
  agent: { provider: "claude-code", model: "claude-sonnet-4-5", effort: "max" },
  sandboxProvider: "vercel",
  stages: [
    { id: planId },
    { id: buildId, agent: { provider: "codex", model: "gpt-5.5", effort: "low" } },
    { id: reviewId },
  ],
} as Parameters<typeof resolveRoutedFactoryExecutionProfile>[0];

const session = {
  id: id(10),
  workspace_id: id(11),
  factory_id: id(12),
  execute_pinned_definition: true,
};

function routingClient(byStage: (stageId: unknown) => RoutedFactoryExecution | null) {
  return {
    rpc: vi.fn(async (_fn: string, args: { p_stage_id?: string }) => ({
      data: byStage(args.p_stage_id),
      error: null,
    })),
  };
}

describe("loadRoutedFactoryExecution", () => {
  it("requests the routed execution of the stage it acts on", async () => {
    const client = routingClient((stageId) => (stageId === buildId ? routed : null));

    await expect(loadRoutedFactoryExecution(client as never, session, buildId)).resolves.toEqual(
      routed,
    );
    await expect(loadRoutedFactoryExecution(client as never, session, planId)).resolves.toBeNull();
    expect(client.rpc.mock.calls).toEqual([
      [
        "get_session_factory_routing_execution",
        {
          p_workspace_id: session.workspace_id,
          p_factory_id: session.factory_id,
          p_session_id: session.id,
          p_stage_id: buildId,
        },
      ],
      [
        "get_session_factory_routing_execution",
        {
          p_workspace_id: session.workspace_id,
          p_factory_id: session.factory_id,
          p_session_id: session.id,
          p_stage_id: planId,
        },
      ],
    ]);
  });

  it("runs a stage routed to an OpenRouter candidate on that exact model", async () => {
    const modelKey = "openrouter/deepseek/deepseek-chat-v3.1";
    const execution: RoutedFactoryExecution = {
      ...routed,
      configuration: { ...routed.configuration, modelKey, harness: "opencode" },
      modelName: modelKey,
      effort: null,
    };
    const loaded = await loadRoutedFactoryExecution(
      routingClient(() => execution) as never,
      session,
      buildId,
    );
    expect(loaded).toEqual(execution);
    expect(resolveRoutedFactoryExecutionProfile(definition, loaded, null, buildId)).toMatchObject({
      provider: "opencode",
      model: modelKey,
    });
  });

  it("lets the database read the current stage only when the caller has none", async () => {
    const client = routingClient(() => routed);
    await loadRoutedFactoryExecution(client as never, session, null);
    expect(client.rpc).toHaveBeenCalledExactlyOnceWith("get_session_factory_routing_execution", {
      p_workspace_id: session.workspace_id,
      p_factory_id: session.factory_id,
      p_session_id: session.id,
    });
  });

  it("does not request routing for a session that does not execute its pinned definition", async () => {
    const client = routingClient(() => routed);
    await expect(
      loadRoutedFactoryExecution(
        client as never,
        { ...session, execute_pinned_definition: false },
        planId,
      ),
    ).resolves.toBeNull();
    expect(client.rpc).not.toHaveBeenCalled();
  });
});

describe("resolveRoutedFactoryExecutionProfile", () => {
  it("prefers a stage's routed execution over its own runtime", () => {
    expect(resolveRoutedFactoryExecutionProfile(definition, routed, null, buildId)).toMatchObject({
      provider: "codex",
      model: routed.modelName,
      effort: "medium",
    });
  });

  it("falls back to the stage runtime, then the definition agent, when the stage is not routed", () => {
    expect(resolveRoutedFactoryExecutionProfile(definition, null, null, buildId)).toMatchObject({
      provider: "codex",
      model: "gpt-5.5",
      effort: "low",
    });
    expect(resolveRoutedFactoryExecutionProfile(definition, null, null, planId)).toMatchObject({
      provider: "claude-code",
      model: "claude-sonnet-4-5",
      effort: "max",
    });
  });

  it("keeps session-scoped routing identical for every stage", async () => {
    // Session scope: the database returns the same execution whatever the stage.
    const client = routingClient(() => routed);
    const profiles = await Promise.all(
      [planId, buildId, reviewId].map(async (stageId) =>
        resolveRoutedFactoryExecutionProfile(
          definition,
          await loadRoutedFactoryExecution(client as never, session, stageId),
          null,
          stageId,
        ),
      ),
    );
    const sessionWide = resolveRoutedFactoryExecutionProfile(definition, routed, null);
    expect(profiles).toEqual([sessionWide, sessionWide, sessionWide]);
    expect(sessionWide).toMatchObject({ provider: "codex", model: routed.modelName });
  });
});

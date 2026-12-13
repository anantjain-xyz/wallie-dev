"use client";

import { useState } from "react";

import { NodeFields } from "@/features/factory-workflows/editor-fields";
import type {
  WorkflowEditorChoices,
  WorkflowGraphDraft,
} from "@/features/factory-workflows/editor-graph";
import { foremanProfileBlocker } from "@/lib/factory-workflows/foreman-provider-route";

const digest = (character: string) => character.repeat(64);

function profile(slot: number, name: string, provider: string, model: string) {
  const providerLabel =
    provider === "codex" ? "Codex" : provider === "claude-code" ? "Claude Code" : provider;
  const foremanBlocker = foremanProfileBlocker({ provider, model });
  return {
    id: `00000000-0000-4000-8000-00000000000${slot}`,
    digest: digest(String(slot)),
    label: `${name} · ${providerLabel} ${model} · acme/app · Activation ${slot} · 2026-12-0${slot}`,
    agent: { provider, model },
    ...(foremanBlocker ? { foremanBlocker } : {}),
  };
}

const choices: WorkflowEditorChoices = {
  prompts: [{ id: "00000000-0000-4000-8000-000000000101", label: "Triage incoming tickets" }],
  approvers: [],
  profiles: [
    profile(1, "Triage", "codex", "gpt-6.3-astra"),
    profile(2, "Triage", "opencode", "openrouter/anthropic/claude-opus-5.5"),
    profile(3, "Implementation", "codex", "gpt-5.3-codex"),
    profile(4, "Review", "claude-code", "claude-opus-5-5"),
  ],
  grant: null,
  nextCursors: { approvers: null, prompts: null, profiles: null, writers: null },
  writers: [],
};

function routeGraph(selectedProfileId: string): WorkflowGraphDraft {
  const selected = choices.profiles.find(({ id }) => id === selectedProfileId)!;
  return {
    schemaVersion: 1,
    kind: "graph",
    entryNodeId: "triage",
    nodes: [
      { id: "triage", kind: "route", agentPromptRevisionId: choices.prompts[0]!.id },
      { id: "checkpoint", kind: "deterministic", operation: "checkpoint" },
    ],
    edges: [{ id: "triage-route", from: "triage", to: "checkpoint", kind: "route" }],
    grants: [],
    routePolicy: {
      maxNodeVisits: 32,
      maxLoopTraversals: 4,
      nodes: {
        triage: {
          minimumConfidence: 0.8,
          allowedDestinationIds: ["checkpoint"],
          fallback: { kind: "clarification" },
          foremanProfile: {
            definitionRevisionId: selected.id,
            definitionDigest: selected.digest,
          },
        },
      },
    },
  };
}

export function ForemanProfileFixture({
  title,
  selectedProfileId,
}: {
  title: string;
  selectedProfileId: string;
}) {
  const [graph, setGraph] = useState(() => routeGraph(selectedProfileId));
  return (
    <section className="ui-sheet grid gap-4 p-4 sm:p-5" data-fixture={selectedProfileId}>
      <h2 className="type-label">{title}</h2>
      <NodeFields graph={graph} edit={setGraph} diagnostics={[]} choices={choices} index={0} />
    </section>
  );
}

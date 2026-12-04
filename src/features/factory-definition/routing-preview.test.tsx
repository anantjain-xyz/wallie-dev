// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FactoryRoutingPreview } from "@/features/factory-definition/routing-preview";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";

const fixtureId = (n: number) => `56500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const digest = "d".repeat(64);
const configuration = {
  agentId: fixtureId(1),
  definitionRevisionId: fixtureId(2),
  experimentId: fixtureId(3),
  qualificationId: fixtureId(4),
  modelKey: "openai/gpt-5.5",
  harness: "codex",
  workerRuntime: "node",
} as const;

function draft(version: 1 | 2) {
  return {
    id: fixtureId(10),
    digest,
    source: {
      stages: [
        { id: fixtureId(20), slug: "plan", name: "Plan" },
        { id: fixtureId(21), slug: "build", name: "Build" },
      ],
      modelRouting: {
        version,
        taskClasses: [{ id: fixtureId(30), slug: "plan", name: "Plan" }],
        rules: [],
        onUnmatched: { kind: "escalate" },
      },
    },
  } as unknown as FactoryEditorDocument;
}

function respond(decision: unknown) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    Response.json({ draftId: fixtureId(10), draftDigest: digest, decision }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const decisionFields = { version: 1, taskClassId: null, ruleId: null, initialReason: null };

function choose(field: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: field }));
  fireEvent.click(
    within(screen.getByRole("listbox", { name: field })).getByRole("option", { name: option }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("routing preview", () => {
  it("previews one stage of a per-stage policy and says how it runs", async () => {
    const fetch = respond({
      ...decisionFields,
      taskClassSlug: "plan",
      taskClassId: fixtureId(30),
      ruleId: fixtureId(31),
      disposition: "selected",
      source: "primary",
      reason: "qualified",
      configuration,
      benchmarkCandidateKey: "a".repeat(64),
    });
    render(
      <FactoryRoutingPreview
        activationNumber={1}
        api="/api/definition"
        disabled={false}
        disabledReason={null}
        draft={draft(2)}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "Task class slug" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Stage to preview" })).toHaveTextContent(
      "Plan (plan)",
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview routing" }));
    expect(
      await screen.findByText("The Plan stage is routed by the rule for class plan."),
    ).toBeVisible();
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toMatchObject({
      taskClassSlug: "plan",
    });
  });

  it("explains that a stage without a rule runs unrouted", async () => {
    respond({
      ...decisionFields,
      taskClassSlug: "build",
      disposition: "escalated",
      source: null,
      reason: "unmatched_class",
      configuration: null,
      benchmarkCandidateKey: null,
    });
    render(
      <FactoryRoutingPreview
        activationNumber={1}
        api="/api/definition"
        disabled={false}
        disabledReason={null}
        draft={draft(2)}
      />,
    );
    choose("Stage to preview", "Build (build)");
    fireEvent.click(screen.getByRole("button", { name: "Preview routing" }));
    expect(
      await screen.findByText("The Build stage runs unrouted on the definition agent."),
    ).toBeVisible();
    expect(screen.getByText("No task class matches this slug.")).toBeVisible();
  });

  it("keeps the task class slug field for a session-wide policy", () => {
    render(
      <FactoryRoutingPreview
        activationNumber={1}
        api="/api/definition"
        disabled={false}
        disabledReason={null}
        draft={draft(1)}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Task class slug" })).toHaveValue("plan");
    expect(screen.queryByRole("combobox", { name: "Stage to preview" })).toBeNull();
  });
});

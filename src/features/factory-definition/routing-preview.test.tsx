// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FactoryRoutingPreview } from "@/features/factory-definition/routing-preview";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import { routingConfigurationKey } from "@/lib/factory-definitions/named-reference-contracts";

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
      await screen.findByText(
        "The Build stage has no rule for class build, so no routing decision is recorded. It runs unrouted on the definition agent.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "No rule for this stage" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Escalated" })).toBeNull();
    expect(screen.getByText("No task class matches this slug.")).toBeVisible();
  });

  it("keeps Escalated for a stage whose rule escalates", async () => {
    respond({
      ...decisionFields,
      taskClassSlug: "plan",
      taskClassId: fixtureId(30),
      ruleId: fixtureId(31),
      disposition: "escalated",
      source: null,
      reason: "threshold_not_met",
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
    fireEvent.click(screen.getByRole("button", { name: "Preview routing" }));
    expect(await screen.findByRole("heading", { name: "Escalated" })).toBeVisible();
    expect(
      screen.getByText(
        "The Plan stage's rule escalates, so the stage runs unrouted on the definition agent.",
      ),
    ).toBeVisible();
  });

  it("names the benchmark configuration and candidate that tell one model's targets apart", async () => {
    respond({
      ...decisionFields,
      taskClassSlug: "plan",
      taskClassId: fixtureId(30),
      ruleId: fixtureId(31),
      disposition: "selected",
      source: "primary",
      reason: "qualified",
      configuration,
      benchmarkCandidateKey: "b".repeat(64),
    });
    const { rerender } = render(
      <FactoryRoutingPreview
        activationNumber={1}
        api="/api/definition"
        disabled={false}
        disabledReason={null}
        draft={draft(2)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview routing" }));
    // Without a loaded reference, the definition revision tells them apart.
    expect(await screen.findByText("Definition revision 56500000")).toBeVisible();
    expect(screen.getByText("b".repeat(12))).toBeVisible();
    rerender(
      <FactoryRoutingPreview
        activationNumber={1}
        api="/api/definition"
        disabled={false}
        disabledReason={null}
        draft={draft(2)}
        references={[
          { id: routingConfigurationKey(configuration), label: "High effort · candidate 2" },
        ]}
      />,
    );
    expect(screen.getByText("High effort · candidate 2")).toBeVisible();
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

// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RunContextInspection } from "./run-context-inspection";

const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const sha256 = "a".repeat(64);
const commit = "b".repeat(40);
const now = "2026-12-28T10:00:00.000Z";

function show(
  keys: string[],
  repairReason?: "ci_failure" | "review_comments",
  limits = { maxUtf8Bytes: 1000, maxEstimatedTokens: 1000 },
) {
  const { container } = render(
    <RunContextInspection
      initialNow={now}
      result={{
        kind: "recorded",
        repairReason,
        context: {
          factoryId: id(1),
          canManage: false,
          originRunId: null,
          manifestSha256: sha256,
          createdAt: now,
          manifest: {
            version: 1,
            required: keys.map((key) => ({ key, sha256, utf8Bytes: 1 })),
            documents: [],
            conversation: { messages: [], olderOmitted: 0, throughSequence: 0 },
            budget: {
              ...limits,
              usedUtf8Bytes: keys.length,
              estimatedTokens: keys.length,
            },
          },
        },
      }}
      workspaceSlug="acme"
    />,
  );
  return [...container.querySelectorAll("details li")].map((item) => {
    const terms = [...item.querySelectorAll("dt")].map((term) => term.textContent);
    const values = [...item.querySelectorAll("dd code")].map((value) => value.textContent);
    return { terms, records: values.filter((value) => value !== sha256) };
  });
}

afterEach(cleanup);

describe("RunContextInspection context size", () => {
  // Manifests frozen before the two limits matched stopped packing at the smaller one.
  it.each([
    ["matching limits", { maxUtf8Bytes: 131072, maxEstimatedTokens: 131072 }, "131,072"],
    ["an earlier, smaller limit", { maxUtf8Bytes: 131072, maxEstimatedTokens: 32768 }, "32,768"],
  ])("shows the measured bytes and the limit that applied with %s", (_, limits, limit) => {
    show(["session/title", "session/prompt"], undefined, limits);

    expect(screen.queryAllByText(/token/i).map((item) => item.textContent)).toEqual([]);
    expect(screen.getByText("Context size").nextElementSibling?.textContent).toBe(
      `2 bytes · limit ${limit} bytes`,
    );
  });
});

describe("RunContextInspection required inputs", () => {
  it("names each kind of input in words and keeps its exact record IDs", () => {
    expect(
      show([
        "session/title",
        "session/prompt",
        `feedback/batch/${id(2)}`,
        `predecessor/${id(3)}/plan/${id(4)}/${id(5)}/2`,
        `repository/${id(6)}/${commit}`,
        "specification/clarification-available",
        "specification/prior-draft",
        "specification/clarification-history",
        `approved-scope/${id(7)}/${id(8)}/3/${sha256}`,
        `workflow-review/${id(9)}`,
      ]),
    ).toEqual([
      { terms: ["Session title", "Size"], records: [] },
      { terms: ["Session prompt", "Size"], records: [] },
      { terms: ["Feedback", "Size", "Feedback ID"], records: [id(2)] },
      {
        terms: ["Approved plan · Version 2", "Size", "Stage ID", "Approval ID", "Artifact ID"],
        records: [id(3), id(4), id(5)],
      },
      {
        terms: ["Read-only context repository", "Size", "Repository ID", "Commit"],
        records: [id(6), commit],
      },
      { terms: ["Whether a clarification could be asked", "Size"], records: [] },
      { terms: ["Previous draft", "Size"], records: [] },
      { terms: ["Clarification history", "Size"], records: [] },
      {
        terms: ["Approved scope · Version 3", "Size", "Approval ID", "Artifact ID"],
        records: [id(7), id(8)],
      },
      { terms: ["Workflow review findings", "Size", "Repair receipt ID"], records: [id(9)] },
    ]);
    expect(screen.queryByText(/\w\/\w/)).toBeNull();
  });

  it.each([
    ["review_comments", "Review comments to repair"],
    ["ci_failure", "Failed CI to repair"],
    [undefined, "Automatic repair evidence"],
  ] as const)("names a repair recorded for %s as %s", (reason, label) => {
    expect(show([`feedback/ci-repair/${id(3)}`], reason)).toEqual([
      { terms: [label, "Size", "Repair ID"], records: [id(3)] },
    ]);
  });

  it("names whole-stage feedback by the version it was given on", () => {
    expect(show([`feedback/artifact/${id(4)}/1`])).toEqual([
      { terms: ["Feedback on version 1", "Size", "Feedback ID"], records: [id(4)] },
    ]);
  });

  it("shows a key it does not know as recorded", () => {
    expect(show(["stage-prompt", "predecessor/unreadable"])).toEqual([
      { terms: ["stage-prompt", "Size"], records: [] },
      { terms: ["predecessor/unreadable", "Size"], records: [] },
    ]);
  });
});

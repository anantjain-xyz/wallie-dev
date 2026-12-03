// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { FactoryEditorExecutionProfileResponse } from "@/lib/factory-definitions/execution-profile-contracts";

import { FactoryExecutionProfilePanel } from "./execution-profile-panel";

const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const profile: FactoryEditorExecutionProfileResponse["profile"] = {
  provider: "codex",
  model: "gpt-5.5",
  effort: "high",
  maxTurns: null,
  sandboxProvider: "vercel",
  credentialAuthority: { kind: "human", memberId: id(9) },
};
const ready = { status: "checked", credential: { status: "ready" }, sandbox: { status: "ready" } };

function renderPanel(body: FactoryEditorExecutionProfileResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body)),
  );
  render(
    <FactoryExecutionProfilePanel
      api="/api/factory"
      refresh={0}
      target={{
        id: id(1),
        kind: "draft",
        digest: "a".repeat(64),
        bundle: {
          stages: [
            { id: id(2), name: "Plan" },
            { id: id(3), name: "Build" },
          ],
        },
      }}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows readiness for each stage runtime", async () => {
  renderPanel({
    profile,
    readiness: ready as FactoryEditorExecutionProfileResponse["readiness"],
    stageRuntimes: [
      {
        provider: "claude-code",
        model: "claude-sonnet-4-6",
        effort: null,
        maxTurns: 40,
        stageIds: [id(3)],
        readiness: {
          status: "checked",
          credential: {
            status: "unavailable",
            reason: "Connect the session owner’s Claude Code credential in Settings.",
          },
          sandbox: { status: "ready" },
        },
      },
    ],
  });
  expect(await screen.findByRole("heading", { name: "Stage runtimes" })).toBeVisible();
  expect(screen.getByText("Build stage")).toBeVisible();
  expect(screen.getByText("Claude Code")).toBeVisible();
  expect(
    screen.getByText("Connect the session owner’s Claude Code credential in Settings."),
  ).toBeVisible();
});

it("keeps the single profile when no stage has its own runtime", async () => {
  renderPanel({
    profile,
    readiness: ready as FactoryEditorExecutionProfileResponse["readiness"],
  });
  expect(await screen.findByText("Codex")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Stage runtimes" })).toBeNull();
});

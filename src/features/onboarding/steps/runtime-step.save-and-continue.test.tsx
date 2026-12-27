// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PortalRootProvider } from "@/components/ui/portal-root";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { verificationData } from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import { DEFAULT_WORKSPACE_CONCURRENCY_LIMIT } from "@/lib/agent-config/contracts";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// Render the shipped Agent step directly; other steps are placeholders.
vi.mock("@/features/onboarding/steps/active-step", async () => {
  const runtime = await import("@/features/onboarding/steps/runtime-step");
  return {
    ActiveOnboardingStep: ({
      items: _items,
      step,
      ...props
    }: OnboardingStepProps & { items: unknown; step: string }) => {
      void _items;
      return step === "runtime"
        ? createElement(runtime.default, props)
        : createElement("p", null, `The ${step} step`);
    },
  };
});

const fetchMock = vi.fn<typeof fetch>();
let agentConfigResponse: () => Response;

beforeEach(() => {
  vi.clearAllMocks();
  agentConfigResponse = () => Response.json({ entries: [{ key: "concurrency_limit", value: 3 }] });
  fetchMock.mockReset();
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (url === "/api/agent-config" && init?.method === "POST") {
      return Promise.resolve(agentConfigResponse());
    }
    if (url.endsWith("/onboarding") && init?.method === "PATCH") {
      const data = agentStepData();
      return Promise.resolve(
        Response.json({
          kind: "onboarding-mutation",
          onboarding: {
            ...data.onboarding,
            completedSteps: [...data.onboarding.completedSteps, "runtime"],
            currentStep: "verify",
            updatedAt: "2026-05-16T18:05:00.000Z",
          },
        }),
      );
    }
    // Provider panels load their status on mount; leave those requests pending.
    return new Promise<Response>(() => undefined);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A workspace on the Agent step with Codex connected and a sandbox ready. */
function agentStepData(): WorkspaceOnboardingData {
  const data = verificationData();
  data.onboarding.completedSteps = ["github", "repository", "pipeline", "sandbox"];
  data.onboarding.currentStep = "runtime";
  return data;
}

function renderSetup(data = agentStepData()) {
  render(
    <PortalRootProvider>
      <OverlayProvider>
        <OnboardingPageClient initialData={data} />
      </OverlayProvider>
    </PortalRootProvider>,
  );
}

function footer() {
  const element = document.querySelector<HTMLElement>("[data-onboarding-step-footer]");
  if (!element) throw new Error("The step footer was not rendered.");
  return within(element);
}

function requests() {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")
    .map(([input, init]) => ({
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      method: init?.method,
      url: String(input),
    }));
}

async function editConcurrency(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText("Concurrency, stall timeout and retries"));
  const concurrency = screen.getByRole("spinbutton", { name: "Concurrency" });
  await user.clear(concurrency);
  await user.type(concurrency, "3");
}

describe("Agent step Save and continue", () => {
  it("offers plain Continue until a setting changes", async () => {
    const user = userEvent.setup();
    renderSetup();

    expect(await footer().findByRole("button", { name: "Continue" })).toBeEnabled();
    await editConcurrency(user);
    expect(footer().getByRole("button", { name: "Save and continue" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Save agent settings/ })).not.toBeInTheDocument();
  });

  it("shows the limit the worker applies when none is saved, and can save a limit of 1", async () => {
    const user = userEvent.setup();
    renderSetup();
    await user.click(await screen.findByText("Concurrency, stall timeout and retries"));
    const concurrency = screen.getByRole("spinbutton", { name: "Concurrency" });
    expect(concurrency).toHaveValue(DEFAULT_WORKSPACE_CONCURRENCY_LIMIT);

    await user.clear(concurrency);
    await user.type(concurrency, "1");
    await user.click(footer().getByRole("button", { name: "Save and continue" }));

    await waitFor(() =>
      expect(requests()[0]?.body).toMatchObject({ config: { concurrency_limit: 1 } }),
    );
  });

  it("saves the changed settings, then advances", async () => {
    const user = userEvent.setup();
    renderSetup();
    await editConcurrency(user);

    await user.click(footer().getByRole("button", { name: "Save and continue" }));

    expect(await screen.findByText("The verify step")).toBeInTheDocument();
    expect(requests()).toEqual([
      {
        body: { config: { concurrency_limit: 3 }, workspaceId: "workspace-1" },
        method: "POST",
        url: "/api/agent-config",
      },
      expect.objectContaining({
        body: expect.objectContaining({ action: "continue", step: "runtime" }),
        method: "PATCH",
      }),
    ]);
    // Nothing was left to discard, so no prompt interrupted the save.
    expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
  });

  it("stays on the step and shows the error when the save fails", async () => {
    agentConfigResponse = () => Response.json({ error: "Database unavailable." }, { status: 503 });
    const user = userEvent.setup();
    renderSetup();
    await editConcurrency(user);

    await user.click(footer().getByRole("button", { name: "Save and continue" }));

    await waitFor(() =>
      expect(
        screen
          .getAllByRole("alert")
          .map((alert) => alert.textContent)
          .filter(Boolean),
      ).toEqual(["Couldn’t save agent settings. Your edits are still here."]),
    );
    await waitFor(() =>
      expect(footer().getByRole("button", { name: "Save and continue" })).toBeEnabled(),
    );
    expect(screen.getByRole("spinbutton", { name: "Concurrency" })).toHaveValue(3);
    expect(screen.queryByText("The verify step")).not.toBeInTheDocument();
    expect(requests().map((request) => request.method)).toEqual(["POST"]);
  });

  it("keeps Continue blocked on a setting the server rejected until it changes", async () => {
    agentConfigResponse = () =>
      Response.json(
        {
          error: "Review the highlighted agent settings.",
          fieldErrors: { concurrency_limit: "Use at most 2 for this workspace." },
        },
        { status: 400 },
      );
    const user = userEvent.setup();
    renderSetup();
    await editConcurrency(user);

    await user.click(footer().getByRole("button", { name: "Save and continue" }));

    expect(await screen.findByText("Use at most 2 for this workspace.")).toBeInTheDocument();
    expect(footer().getByRole("button", { name: "Save and continue" })).toBeDisabled();
    expect(footer().getByText("Fix the highlighted agent settings to continue.")).toBeVisible();
    expect(screen.queryByText("The verify step")).not.toBeInTheDocument();
    expect(requests().map((request) => request.method)).toEqual(["POST"]);
  });

  it("saves edits from the footer without leaving the step once setup has finished", async () => {
    const data = agentStepData();
    data.onboarding.completedSteps = [...data.onboarding.completedSteps, "runtime", "verify"];
    data.onboarding.completedAt = "2026-05-16T18:04:00.000Z";
    data.onboarding.status = "completed";
    const user = userEvent.setup();
    renderSetup(data);

    expect(footer().queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    await editConcurrency(user);
    await user.click(footer().getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Changes saved.")).toBeInTheDocument();
    await waitFor(() =>
      expect(footer().queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument(),
    );
    expect(footer().getByRole("button", { name: "Review verification" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Choose your coding agent" })).toBeInTheDocument();
    expect(requests()).toEqual([
      {
        body: { config: { concurrency_limit: 3 }, workspaceId: "workspace-1" },
        method: "POST",
        url: "/api/agent-config",
      },
    ]);
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import { onboardingData, workspaceSecret } from "@/features/onboarding/fixtures";
import LinearStep from "@/features/onboarding/steps/linear-step";
import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";

const fetchMock = vi.fn<typeof fetch>();
const savedKey = workspaceSecret("LINEAR_API_KEY", { valuePreview: "lin_api_…4f2c" });
let actionState: OnboardingStepActionState | null = null;
let draftState: OnboardingStepDraftState | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  actionState = null;
  draftState = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stepData({ canManage = true, keySaved = false } = {}) {
  return onboardingData({
    canManage,
    linearSecret: keySaved ? savedKey : null,
    onboarding: { completedSteps: ["github", "repository", "pipeline"], currentStep: "linear" },
  });
}

/** Renders the step with a refresh that returns the saved key, as the onboarding API does. */
function Harness({
  initialData,
  refreshFails = false,
}: {
  initialData: WorkspaceOnboardingData;
  refreshFails?: boolean;
}) {
  const [data, setData] = useState(initialData);
  return (
    <LinearStep
      data={data}
      isSaving={false}
      onCompleteStep={vi.fn()}
      onDataChange={vi.fn()}
      onDraftStateChange={(state) => (draftState = state)}
      onRefresh={async () => {
        if (refreshFails) return false;
        setData((current) => ({ ...current, linearSecret: savedKey }));
        return true;
      }}
      onRepositoryOnboardingChange={vi.fn()}
      onRepositorySetupMessage={vi.fn()}
      onSelectGithubRepository={vi.fn()}
      onSelectStep={vi.fn()}
      onStepActionStateChange={(state) => (actionState = state)}
    />
  );
}

function mockLinear(test: Response) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/secrets") return Response.json({ secret: savedKey });
    if (url.startsWith("/api/linear/test-connection")) return test.clone();
    throw new Error(`Unexpected request ${url}`);
  });
}

async function saveKey(value = "lin_api_fixture") {
  fireEvent.change(screen.getByLabelText("Linear API key"), { target: { value } });
  expect(draftState).toEqual({ dirty: true, pending: false });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save and test key" })));
}

describe("Linear step", () => {
  it("asks for one key with a link to create it, and no routing", () => {
    render(<Harness initialData={stepData()} />);

    expect(screen.getAllByText(/Linear API key/u)).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Create a key in Linear/u })).toHaveAttribute(
      "href",
      "https://linear.app/settings/account/security",
    );
    expect(screen.queryByText(/routing/iu)).toBeNull();
    expect(screen.queryByRole("button", { name: /Save routing/u })).toBeNull();
    expect(actionState).toEqual({
      continueBlockedReason: "Save a Linear API key to continue.",
      skipLabel: "Skip Linear",
    });
  });

  it("tests the key on save and lets Continue through once Linear accepts it", async () => {
    mockLinear(Response.json({ ok: true }));
    render(<Harness initialData={stepData()} />);

    await saveKey();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      key: "LINEAR_API_KEY",
      value: "lin_api_fixture",
    });
    expect(screen.getByRole("status")).toHaveTextContent("Linear accepted the API key.");
    expect(screen.getByText(/Linear issues route with the default settings/u)).toBeVisible();
    expect(screen.getByRole("link", { name: "Integrations → Linear" })).toHaveAttribute(
      "href",
      "/w/northwind/workspace/integrations#linear",
    );
    expect(actionState?.continueBlockedReason).toBeNull();
    expect(draftState).toEqual({ dirty: false, pending: false });
  });

  it("keeps Continue blocked while a key saved on this visit fails its test", async () => {
    mockLinear(Response.json({ error: "Provider detail." }, { status: 400 }));
    render(<Harness initialData={stepData()} />);

    await saveKey();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Key saved, but Wallie couldn’t verify it with Linear.",
    );
    expect(screen.queryByText("Provider detail.")).toBeNull();
    expect(screen.queryByText(/default settings/u)).toBeNull();
    expect(actionState?.continueBlockedReason).toBe(
      "Linear didn’t accept the key. Test it again or replace it to continue.",
    );

    mockLinear(Response.json({ ok: true }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Test key" })));
    expect(actionState?.continueBlockedReason).toBeNull();
  });

  it("counts a key that was already saved, so a reload keeps the step done", () => {
    render(<Harness initialData={stepData({ keySaved: true })} />);

    expect(screen.getByText("lin_api_…4f2c")).toBeVisible();
    expect(screen.queryByLabelText("Linear API key")).toBeNull();
    expect(screen.getByText(/Linear issues route with the default settings/u)).toBeVisible();
    expect(actionState?.continueBlockedReason).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("replaces a saved key on request and can cancel", async () => {
    mockLinear(Response.json({ ok: true }));
    render(<Harness initialData={stepData({ keySaved: true })} />);

    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    fireEvent.change(screen.getByLabelText("New Linear API key"), {
      target: { value: "lin_api_new" },
    });
    expect(screen.queryByText(/default settings/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("New Linear API key")).toBeNull();
    expect(draftState).toEqual({ dirty: false, pending: false });

    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    fireEvent.change(screen.getByLabelText("New Linear API key"), {
      target: { value: "lin_api_new" },
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save and test key" })),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText("New Linear API key")).toBeNull();
    expect(actionState?.continueBlockedReason).toBeNull();
  });

  it.each([true, false])(
    "asks to reconnect the connector after the key was replaced (can manage: %s)",
    (canManage) => {
      const data = stepData({ canManage, keySaved: true });
      data.setupHealth.linearKey.configured = true;
      data.setupHealth.linearConnector = "needs_reconnect";
      render(<Harness initialData={data} />);

      expect(screen.getByText(/The Linear API key changed/u)).toBeVisible();
      expect(screen.getByRole("link", { name: "Factory → Connectors" })).toHaveAttribute(
        "href",
        "/w/northwind/connectors",
      );
      // Reconnecting happens outside setup, so it doesn’t hold up the step.
      expect(actionState?.continueBlockedReason).toBeNull();
    },
  );

  it("shows the replacement key when the refresh after saving it fails", async () => {
    mockLinear(Response.json({ ok: true }));
    const oldKey = {
      ...savedKey,
      updatedAt: "2026-01-01T00:00:00.000Z",
      valuePreview: "lin_…old",
    };
    render(<Harness initialData={{ ...stepData(), linearSecret: oldKey }} refreshFails />);
    expect(screen.getByText("lin_…old")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    fireEvent.change(screen.getByLabelText("New Linear API key"), {
      target: { value: "lin_api_new" },
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save and test key" })),
    );
    expect(screen.queryByText("lin_…old")).toBeNull();
    expect(screen.getByText(savedKey.valuePreview!)).toBeVisible();
  });

  it("only reports whether a key is saved to members who can't manage it", () => {
    render(<Harness initialData={stepData({ canManage: false, keySaved: true })} />);

    expect(screen.getByText("A Linear API key is saved.")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

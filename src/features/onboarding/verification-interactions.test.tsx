// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verificationCheck, verificationData } from "@/features/onboarding/fixtures";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import VerifyStep from "@/features/onboarding/steps/verify-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/features/onboarding/steps/active-step", () => ({
  ActiveOnboardingStep: (props: OnboardingStepProps & { step: string }) =>
    props.step === "verify" ? <VerifyStep {...props} /> : <p>Editing {props.step}</p>,
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function verifyPanel() {
  return within(screen.getByRole("region", { name: "Verify setup" }));
}

function stepFooter() {
  const element = document.querySelector<HTMLElement>("[data-onboarding-step-footer]");
  if (!element) throw new Error("The step footer was not rendered.");
  return within(element);
}

/**
 * The Verify step's primary action. The shared footer carries it in Continue's place, apart
 * from any setup-check row action with the same name.
 */
function verificationButton(name: string) {
  return stepFooter().getByRole("button", { name });
}

function setupChecks() {
  return verifyPanel().getByRole("table", { name: "Setup checks" });
}

function checkRow(label: string) {
  return within(setupChecks()).getByRole("rowheader", { name: label }).closest("tr")!;
}

function lastCheckDetails() {
  return screen.getByText("Last check details", { exact: true }).closest("details")!;
}

function stepList() {
  return screen.getByRole("navigation", { name: "Setup steps" });
}

function stepListToggle() {
  return within(stepList()).getByRole("button", { name: /^Step \d of 7/u });
}

function openStepList() {
  const toggle = stepListToggle();
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  return within(stepList());
}

describe("onboarding verification", () => {
  it("shows recommended agent defaults when provider and model were not explicitly saved", () => {
    const data = verificationData();
    data.agentConfig = { agent_effort: "high" };
    render(<OnboardingPageClient initialData={data} />);
    const agentSummary = checkRow("Agent settings");
    expect(agentSummary).toHaveTextContent("Codex · gpt-6.3-astra");
    expect(agentSummary).not.toHaveTextContent("undefined");
  });

  it.each([false, true])(
    "uses saved Agent configuration after completed setup clears skip history (configured: %s)",
    (configured) => {
      const data = verificationData();
      data.onboarding.status = "completed";
      data.onboarding.completedSteps = [...WORKSPACE_ONBOARDING_STEPS];
      data.onboarding.skippedSteps = [];
      if (!configured) data.agentConfig = {};
      data.setupHealth.agentConfig = {
        configured,
        configuredKeys: configured ? ["agent_provider", "agent_model"] : [],
        status: configured ? "present" : "missing",
        values: data.agentConfig,
      };
      render(<OnboardingPageClient initialData={data} />);
      const agentSummary = checkRow("Agent settings");
      expect(agentSummary).toHaveAttribute("data-status", "done");
      expect(agentSummary).toHaveTextContent(
        configured ? "Codex · gpt-5.6-sol" : "Codex · gpt-6.3-astra (defaults)",
      );
      if (configured) expect(agentSummary).not.toHaveTextContent("(defaults)");
    },
  );

  it.each([false, true])(
    "uses Linear configuration health after completed setup clears skip history (configured: %s)",
    (configured) => {
      const data = verificationData();
      data.onboarding.status = "completed";
      data.onboarding.completedSteps = [...WORKSPACE_ONBOARDING_STEPS];
      data.onboarding.skippedSteps = [];
      data.setupHealth.linearKey.configured = configured;
      data.setupHealth.linearRouting.configured = configured;
      render(<OnboardingPageClient initialData={data} />);
      const linearSummary = checkRow("Linear (optional)");
      expect(linearSummary).toHaveAttribute("data-status", configured ? "done" : "skipped");
      expect(linearSummary).toHaveTextContent(configured ? "Done" : "Skipped");
      expect(linearSummary).toHaveTextContent(
        configured ? "Linear key and status routing are saved." : "Linear isn’t connected.",
      );
    },
  );

  it("keeps saved connections distinct from verification and collapses configuration", () => {
    render(<OnboardingPageClient initialData={verificationData()} />);
    expect(screen.getByText("Setup isn’t verified yet")).toBeVisible();
    expect(screen.queryByText("Setup status")).not.toBeInTheDocument();
    expect(setupChecks()).toBeVisible();
    expect(screen.queryByText("Last check details")).not.toBeInTheDocument();
    expect(verificationButton("Verify setup")).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Finish setup and open a new session" }),
    ).not.toBeInTheDocument();
    const steps = openStepList();
    const linearStep = steps.getByRole("button", { name: /Linear.*optional.*Skipped/ });
    expect(linearStep).not.toHaveTextContent("Completed");
    expect(steps.getByRole("button", { name: "Verify", current: "step" })).not.toHaveTextContent(
      "Completed",
    );
  });

  it.each(["in_progress", "completed"] as const)(
    "keeps progress history distinct from the selected step during %s setup",
    async (status) => {
      const data = verificationData();
      data.onboarding.status = status;
      if (status === "in_progress") {
        fetchMock.mockResolvedValueOnce(
          Response.json({
            kind: "onboarding-mutation",
            onboarding: { ...data.onboarding, currentStep: "github" },
          }),
        );
      }
      render(<OnboardingPageClient initialData={data} />);
      const name = /GitHub\s*Completed/;
      await act(async () => fireEvent.click(openStepList().getByRole("button", { name })));

      expect(stepListToggle()).toHaveAttribute("aria-expanded", "false");
      const selectedStep = openStepList().getByRole("button", { name, current: "step" });
      expect(selectedStep).toHaveClass("settings-anchor-active");
      // B6: the selected step keeps one status signal (a check glyph plus a
      // screen-reader word) and never reads "Current step" beside "Completed".
      expect(within(selectedStep).getByText("Completed")).toHaveClass("sr-only");
      expect(selectedStep).not.toHaveTextContent("Current step");
      expect(screen.getByText("Step 1 of 7")).toBeVisible();
    },
  );

  it("keeps an explicit skip when selecting an optional step from the map", async () => {
    const data = verificationData();
    data.onboarding.status = "completed";
    render(<OnboardingPageClient initialData={data} />);

    expect(stepListToggle()).toHaveAttribute("aria-expanded", "false");
    await act(async () => {
      fireEvent.click(openStepList().getByRole("button", { name: /Linear.*optional.*Skipped/ }));
    });
    expect(stepListToggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("heading", { name: "Connect Linear (optional)" })).toHaveFocus();
    const selectedStep = openStepList().getByRole("button", {
      name: /Linear.*optional.*Skipped/,
      current: "step",
    });
    expect(selectedStep).toHaveClass("settings-anchor-active");
    expect(selectedStep).not.toHaveTextContent("Completed");
  });

  it("does not infer optional outcomes or mark a stale check complete after finishing", () => {
    const data = verificationData();
    data.onboarding.status = "completed";
    data.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
    data.onboarding.completedSteps = [...WORKSPACE_ONBOARDING_STEPS];
    data.onboarding.skippedSteps = [];
    data.setupHealth.latestSandboxCapabilityCheck = {
      ...verificationCheck(),
      agentModel: "old-model",
    };
    render(<OnboardingPageClient initialData={data} />);

    const steps = openStepList();
    expect(steps.getByRole("button", { name: /Linear.*Not recorded/ })).not.toHaveTextContent(
      /Completed|Skipped/,
    );
    expect(steps.getByRole("button", { name: /Agent.*Not recorded/ })).not.toHaveTextContent(
      /Completed|Skipped/,
    );
    expect(
      steps.getByRole("button", { name: "Verify Needs check", current: "step" }),
    ).not.toHaveTextContent("Completed");
    expect(steps.getByText("Needs check")).not.toHaveClass("sr-only");
    expect(verifyPanel().queryByRole("region", { name: "Current setup" })).not.toBeInTheDocument();
    expect(checkRow("Repository profile")).toHaveTextContent("acme/repo-a");
    expect(checkRow("Sandbox")).toHaveTextContent("Vercel Sandbox");
    expect(checkRow("Agent settings")).toHaveTextContent("Codex · gpt-5.6-sol");
    expect(setupChecks()).not.toHaveTextContent("old-model");
    expect(checkRow("Sandbox check")).toHaveAttribute("data-status", "needs-action");
    expect(lastCheckDetails()).not.toHaveAttribute("open");
    expect(lastCheckDetails()).toHaveTextContent("old-model");
    expect(verifyPanel().queryByText(/^Checked /u)).not.toBeInTheDocument();
    expect(verificationButton("Verify again")).toBeEnabled();
  });

  it("submits verification once, polls, and completes into the task composer on first setup", async () => {
    vi.useFakeTimers();
    const data = verificationData();
    let startCheck!: (response: Response) => void;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            startCheck = resolve;
          }),
      )
      .mockResolvedValueOnce(Response.json({ check: verificationCheck() }))
      .mockResolvedValueOnce(
        Response.json({
          kind: "onboarding-mutation",
          onboarding: { ...data.onboarding, status: "completed" },
        }),
      );
    render(<OnboardingPageClient initialData={data} />);

    fireEvent.click(verificationButton("Verify setup"));
    expect(verificationButton("Starting…")).toBeDisabled();
    fireEvent.submit(document.getElementById("onboarding-verification")!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/workspace-1/sandbox-capability-check",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ repositoryId: "repo-a" }) }),
    );
    await act(async () => startCheck(Response.json({ check: verificationCheck("running") })));
    expect(verificationButton("Checking…")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Checking your setup…");
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText("Setup is ready")).toBeVisible();
    expect(verificationButton("Finish setup and open a new session")).toBeEnabled();

    await act(async () =>
      fireEvent.click(verificationButton("Finish setup and open a new session")),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/workspaces/workspace-1/onboarding/complete",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedUpdatedAt: data.onboarding.updatedAt }),
      }),
    );
    expect(router.replace).toHaveBeenCalledWith("/w/northwind?create=1");
  });

  it("keeps the retry action available after verification cannot start", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "Unable to connect to sandbox." }, { status: 500 }),
    );
    render(<OnboardingPageClient initialData={verificationData()} />);
    await act(async () => fireEvent.click(verificationButton("Verify setup")));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t start verification. Try again.");
    expect(verificationButton("Verify setup")).toBeEnabled();
  });

  it("keeps a check running across an unavailable status response and recovers on the next poll", async () => {
    vi.useFakeTimers();
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: "Provider diagnostics" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ check: verificationCheck() }));
    render(<OnboardingPageClient initialData={data} />);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(verifyPanel().getByRole("alert")).toHaveTextContent(
      "Couldn’t refresh verification status. Wallie will check again.",
    );
    expect(verificationButton("Checking…")).toBeDisabled();
    expect(verifyPanel().queryByText("Verification failed")).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(verifyPanel().queryByRole("alert")).not.toBeInTheDocument();
    expect(verificationButton("Finish setup and open a new session")).toBeEnabled();
  });

  it("bounds a stalled response body and polls the same running check again", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const timeout = new AbortController();
      setTimeout(() => timeout.abort(), ms);
      return timeout.signal;
    });
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
    const next = Promise.withResolvers<Response>();
    fetchMock
      .mockImplementationOnce(async (_url, init) => {
        const signal = init?.signal;
        if (!signal) throw new Error("The poll must carry an abort signal");
        const response = new Response();
        response.json = () =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        return response;
      })
      .mockReturnValueOnce(next.promise);
    render(<OnboardingPageClient initialData={data} />);
    await act(async () => vi.advanceTimersByTimeAsync(11_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(verifyPanel().getByRole("alert")).toHaveTextContent("Wallie will check again.");
    expect(verificationButton("Checking…")).toBeDisabled();
    await act(async () => next.resolve(Response.json({ check: verificationCheck() })));
    expect(verificationButton("Finish setup and open a new session")).toBeEnabled();
  });

  it.each([
    [
      "codex",
      "gpt-5.6-sol",
      "The saved Codex credential has expired. Update the Codex credential in Settings.",
    ],
    ["cursor", "auto", "The Cursor connection expired. Reconnect Cursor in Settings."],
  ] as const)(
    "lets %s retry after the viewer saves a newer credential",
    async (provider, model, errorText) => {
      const data = verificationData();
      data.agentConfig = { agent_provider: provider, agent_model: model };
      data.setupHealth.agentConfig.values = data.agentConfig;
      const check = {
        ...verificationCheck("error"),
        agentProvider: provider,
        agentModel: model,
        errorText,
      };
      data.setupHealth.latestSandboxCapabilityCheck = check;
      const connection = { ...data.setupHealth.codexConnection, updatedAt: check.checkedAt };
      const credentialKey = provider === "codex" ? "codexConnection" : "cursorConnection";
      const first = render(
        <OnboardingPageClient
          initialData={{
            ...data,
            setupHealth: { ...data.setupHealth, [credentialKey]: connection },
          }}
        />,
      );
      expect(verificationButton("Review agent access")).toBeEnabled();
      first.unmount();

      fetchMock.mockResolvedValueOnce(Response.json({ check: { ...check, status: "running" } }));
      render(
        <OnboardingPageClient
          initialData={{
            ...data,
            setupHealth: {
              ...data.setupHealth,
              [credentialKey]: { ...connection, updatedAt: "2026-09-07T19:00:00.000Z" },
            },
          }}
        />,
      );
      expect(checkRow("Sandbox check")).toHaveTextContent("Run verification again.");
      await act(async () => fireEvent.click(verificationButton("Retry verification")));
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/workspaces/workspace-1/sandbox-capability-check",
        expect.objectContaining({ method: "POST" }),
      );
      expect(verificationButton("Checking…")).toBeDisabled();
    },
  );

  it("shows a failed check and retries it without losing the saved configuration", async () => {
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    fetchMock.mockResolvedValueOnce(Response.json({ check: verificationCheck("running") }));
    render(<OnboardingPageClient initialData={data} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Agent CLI didn’t pass. Open Last check details for the result.",
    );
    expect(checkRow("Sandbox check")).toHaveAttribute("data-status", "failed");
    expect(
      within(lastCheckDetails()).getByRole("list", { name: "Capability results" }),
    ).toHaveTextContent(/Agent CLI.*didn’t pass/u);
    await act(async () => fireEvent.click(verificationButton("Retry verification")));
    expect(verificationButton("Checking…")).toBeDisabled();
    expect(checkRow("Sandbox check")).toHaveAttribute("data-status", "checking");
    expect(lastCheckDetails()).not.toHaveAttribute("open");
  });

  it.each(["agent", "repository", "sandbox"] as const)(
    "does not reuse a successful check from a different %s",
    (scope) => {
      const data = verificationData();
      data.setupHealth.latestSandboxCapabilityCheck = {
        ...verificationCheck(),
        ...(scope === "agent"
          ? { agentModel: "old-model" }
          : scope === "repository"
            ? { githubRepositoryId: "old-repo" }
            : { sandboxConnectionRevision: "old-revision" }),
      };
      render(<OnboardingPageClient initialData={data} />);
      expect(screen.getByText("Setup has changed")).toBeVisible();
      expect(lastCheckDetails()).not.toHaveAttribute("open");
      expect(lastCheckDetails()).toHaveTextContent("It doesn’t verify the current setup.");
      expect(screen.queryByText("Setup is ready")).not.toBeInTheDocument();
      expect(verificationButton("Verify again")).toBeEnabled();
    },
  );

  it("links missing access to its setup step and prevents verification", async () => {
    const data = verificationData();
    data.setupHealth.codexConnection.connected = false;
    fetchMock.mockResolvedValueOnce(
      Response.json({
        kind: "onboarding-mutation",
        onboarding: { ...data.onboarding, currentStep: "runtime" },
      }),
    );
    render(<OnboardingPageClient initialData={data} />);
    expect(screen.queryByRole("button", { name: "Verify setup" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Connect Codex for your account.");
    await act(async () => fireEvent.click(verificationButton("Review agent access")));
    expect(screen.getByText("Editing runtime")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/workspace-1/onboarding",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it.each([
    {
      archived: true,
      blocker: "No active repositories are available.",
      action: "Go to GitHub setup",
      step: "github",
    },
    {
      archived: false,
      blocker: "Select a repository before saving a repository profile.",
      action: "Open repository setup",
      step: "repository",
    },
  ])(
    "opens $step when an installed GitHub App has archived-only access: $archived",
    ({ archived, blocker, action, step }) => {
      const data = verificationData();
      data.onboarding.status = "completed";
      data.onboarding.selectedGithubRepositoryId = null;
      data.github.installation = {
        appId: 123,
        id: "installation-1",
        installationId: 123,
        installationUrl: "https://github.com/settings/installations/123",
        permissions: {},
        suspended: false,
        targetName: "wallie",
        targetType: "Organization",
        updatedAt: "2026-09-06T19:00:00.000Z",
      };
      data.github.repositories[0]!.isArchived = archived;
      data.github.primaryProfile = null;
      Object.assign(data.setupHealth, buildRepositorySetupHealth(data.github));
      render(<OnboardingPageClient initialData={data} />);

      expect(verifyPanel().getByRole("status")).toHaveTextContent(blocker);
      expect(verificationButton(action)).not.toHaveAttribute("form");
      expect(screen.queryByRole("button", { name: "Verify setup" })).not.toBeInTheDocument();
      fireEvent.click(verificationButton(action));
      expect(screen.getByText(`Editing ${step}`)).toBeVisible();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(["missing", "empty"] as const)(
    "keeps prior completion distinct when the current default pipeline is %s",
    (kind) => {
      const data = verificationData();
      data.onboarding.status = "completed";
      data.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
      data.pipeline = kind === "missing" ? null : { ...data.pipeline!, stages: [] };
      data.setupHealth.defaultPipeline = {
        configured: false,
        pipelineId: data.pipeline?.id ?? null,
        stageCount: 0,
        status: "missing",
      };
      render(<OnboardingPageClient initialData={data} />);

      expect(verifyPanel().getByRole("status")).toHaveTextContent(
        kind === "missing"
          ? "This workspace has no default pipeline."
          : "The current default pipeline has no stages.",
      );
      expect(screen.getByText(/^Last setup completion:/)).toBeVisible();
      expect(screen.queryByText("Setup is ready")).not.toBeInTheDocument();
      expect(checkRow("Pipeline")).toHaveAttribute("data-status", "needs-action");
      expect(checkRow("Pipeline")).toHaveTextContent(
        kind === "missing"
          ? "This workspace has no default pipeline."
          : "The current default pipeline has no stages.",
      );
      expect(verificationButton("Open pipeline step")).not.toHaveAttribute("form");
      fireEvent.submit(document.getElementById("onboarding-verification")!);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("does not let a read-only member verify or complete setup", () => {
    const data = verificationData();
    data.canManage = false;
    render(<OnboardingPageClient initialData={data} />);
    expect(screen.queryByRole("button", { name: "Verify setup" })).not.toBeInTheDocument();
    fireEvent.submit(document.getElementById("onboarding-verification")!);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      screen.getByText("Ask a workspace owner or admin to verify the current setup."),
    ).toBeVisible();
  });

  it.each(["owner", "admin", "member"] as const)(
    "offers a returning %s Sessions rather than opening the task composer",
    (role) => {
      const data = verificationData();
      data.currentMember.role = role;
      data.canManage = role !== "member";
      data.onboarding.status = "completed";
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
      render(<OnboardingPageClient initialData={data} />);
      expect(stepFooter().getByRole("link", { name: "Back to sessions" })).toHaveAttribute(
        "href",
        "/w/northwind/sessions",
      );
      expect(
        screen.queryByRole("button", { name: "Finish setup and open a new session" }),
      ).not.toBeInTheDocument();
      expect(screen.getByText("Setup is ready")).toBeVisible();
      expect(screen.queryByText(/^Last setup completion:/)).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("refreshes stale results from the footer before finishing", async () => {
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    let refreshed!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(
        Response.json(
          { error: "Couldn’t confirm.", kind: "onboarding-mutation-error" },
          { status: 500 },
        ),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            refreshed = resolve;
          }),
      );
    render(<OnboardingPageClient initialData={data} />);

    await act(async () =>
      fireEvent.click(verificationButton("Finish setup and open a new session")),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("refresh checks to try again");
    await act(async () => fireEvent.click(verificationButton("Refresh checks")));
    expect(verificationButton("Refreshing…")).toBeDisabled();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/workspaces/workspace-1/onboarding",
      expect.objectContaining({ method: "GET" }),
    );

    await act(async () => refreshed(Response.json(data)));
    expect(verificationButton("Finish setup and open a new session")).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns to Sessions after a previously completed workspace finishes setup again", async () => {
    const data = verificationData();
    data.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    fetchMock.mockResolvedValueOnce(
      Response.json({
        kind: "onboarding-mutation",
        onboarding: { ...data.onboarding, status: "completed" },
      }),
    );
    render(<OnboardingPageClient initialData={data} />);
    await act(async () => fireEvent.click(verificationButton("Finish setup")));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith("/w/northwind/sessions");
  });

  it("does not let a member complete setup after verification passes", () => {
    const data = verificationData();
    data.currentMember.role = "member";
    data.canManage = false;
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    render(<OnboardingPageClient initialData={data} />);
    expect(
      screen.queryByRole("button", { name: "Finish setup and open a new session" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Ask a workspace owner or admin to finish setup.")).toBeVisible();
    fireEvent.submit(document.getElementById("onboarding-verification")!);
    expect(router.replace).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps reverification restricted when a member revisits completed setup with stale results", () => {
    const data = verificationData();
    data.currentMember.role = "member";
    data.canManage = false;
    data.onboarding.status = "completed";
    data.setupHealth.latestSandboxCapabilityCheck = {
      ...verificationCheck(),
      agentModel: "old-model",
    };
    render(<OnboardingPageClient initialData={data} />);
    expect(screen.queryByRole("button", { name: "Verify again" })).not.toBeInTheDocument();
    fireEvent.submit(document.getElementById("onboarding-verification")!);
    expect(router.replace).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      screen.getByText("Ask a workspace owner or admin to verify the current setup."),
    ).toBeVisible();
  });

  describe.each(["owner", "member"] as const)("completed setup for a %s", (role) => {
    it.each(["stale", "error", "missing", "running", "blocked"] as const)(
      "cannot bypass %s verification by selecting another step",
      async (state) => {
        const data = verificationData();
        data.currentMember.role = role;
        data.canManage = role === "owner";
        data.onboarding.status = "completed";
        data.setupHealth.latestSandboxCapabilityCheck =
          state === "missing"
            ? null
            : verificationCheck(state === "error" || state === "running" ? state : "success");
        if (state === "stale")
          data.setupHealth.latestSandboxCapabilityCheck!.agentModel = "old-model";
        if (state === "blocked") data.setupHealth.codexConnection.connected = false;
        render(<OnboardingPageClient initialData={data} />);

        await act(async () =>
          fireEvent.click(openStepList().getByRole("button", { name: /Agent Not recorded/ })),
        );
        expect(screen.getByText("Editing runtime")).toBeVisible();
        expect(
          screen.queryByRole("button", { name: "Finish setup and open a new session" }),
        ).not.toBeInTheDocument();
        const review = screen.getByRole("button", { name: "Review verification" });
        expect(review).toBeEnabled();
        expect(review).not.toHaveAttribute("form");
        await act(async () => fireEvent.click(review));

        expect(screen.getByRole("heading", { name: "Verify setup" })).toBeVisible();
        const label =
          state === "running"
            ? "Checking…"
            : state === "error"
              ? "Retry verification"
              : state === "stale"
                ? "Verify again"
                : state === "blocked"
                  ? "Review agent access"
                  : "Verify setup";
        if (role === "member") {
          expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument();
        } else if (state === "running") {
          expect(verificationButton(label)).toBeDisabled();
        } else if (state === "blocked") {
          // Opening the Agent step is an action, not a form submit.
          expect(verificationButton(label)).toHaveAttribute("type", "button");
          expect(verificationButton(label)).not.toHaveAttribute("form");
        } else {
          expect(verificationButton(label)).toBeEnabled();
          expect(verificationButton(label)).toHaveAttribute("form", "onboarding-verification");
        }
        expect(screen.queryByText("Setup is ready")).not.toBeInTheDocument();
        expect(router.replace).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("can return to Sessions from another step when the current setup is verified", async () => {
      const data = verificationData();
      data.currentMember.role = role;
      data.canManage = role === "owner";
      data.onboarding.status = "completed";
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
      render(<OnboardingPageClient initialData={data} />);

      await act(async () =>
        fireEvent.click(openStepList().getByRole("button", { name: /Agent Not recorded/ })),
      );
      expect(screen.getByRole("link", { name: "Back to sessions" })).toHaveAttribute(
        "href",
        "/w/northwind/sessions",
      );
      expect(
        screen.queryByRole("button", { name: "Finish setup and open a new session" }),
      ).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

describe("setup check rows on the Verify step", () => {
  function rowAction(label: string, name: string) {
    return within(checkRow(label)).getByRole("button", { name });
  }

  it("starts the capability check from the Sandbox check row through the step's form", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ check: verificationCheck("running") }));
    render(<OnboardingPageClient initialData={verificationData()} />);

    expect(rowAction("Sandbox check", "Verify setup")).toHaveAttribute(
      "form",
      "onboarding-verification",
    );
    await act(async () => fireEvent.click(rowAction("Sandbox check", "Verify setup")));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/workspace-1/sandbox-capability-check",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ repositoryId: "repo-a" }) }),
    );
    expect(checkRow("Sandbox check")).toHaveAttribute("data-status", "checking");
    expect(within(checkRow("Sandbox check")).queryByRole("button")).not.toBeInTheDocument();
    expect(verificationButton("Checking…")).toBeDisabled();
  });

  it("opens the step that fixes a row, and shows what the others wait on", async () => {
    const data = verificationData();
    data.setupHealth.codexConnection.connected = false;
    fetchMock.mockResolvedValueOnce(
      Response.json({
        kind: "onboarding-mutation",
        onboarding: { ...data.onboarding, currentStep: "runtime" },
      }),
    );
    render(<OnboardingPageClient initialData={data} />);

    expect(checkRow("Sandbox check")).toHaveTextContent("Waiting on Agent access");
    expect(within(checkRow("Sandbox check")).queryByRole("button")).not.toBeInTheDocument();
    await act(async () => fireEvent.click(rowAction("Agent access", "Review agent access")));
    expect(screen.getByText("Editing runtime")).toBeVisible();
  });

  it("hides row actions from members but keeps statuses and waiting text", () => {
    const data = verificationData();
    data.canManage = false;
    data.setupHealth.codexConnection.connected = false;
    render(<OnboardingPageClient initialData={data} />);

    expect(within(setupChecks()).queryByRole("button")).not.toBeInTheDocument();
    expect(checkRow("Agent access")).toHaveAttribute("data-status", "needs-action");
    expect(checkRow("Sandbox check")).toHaveTextContent("Waiting on Agent access");
  });

  it("offers Refresh checks on the Sandbox check row while results need refreshing", async () => {
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    fetchMock
      .mockResolvedValueOnce(
        Response.json(
          {
            blockers: [{ id: "sandbox" }],
            error: "Setup isn’t ready.",
            kind: "onboarding-mutation-error",
          },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json(data));
    render(<OnboardingPageClient initialData={data} />);

    await act(async () =>
      fireEvent.click(verificationButton("Finish setup and open a new session")),
    );
    expect(verificationButton("Refresh checks")).toBeEnabled();
    expect(checkRow("Sandbox check")).toHaveAttribute("data-status", "needs-action");
    const refresh = rowAction("Sandbox check", "Refresh checks");
    expect(refresh).toHaveAttribute("type", "button");
    expect(refresh).not.toHaveAttribute("form");

    await act(async () => fireEvent.click(refresh));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/workspaces/workspace-1/onboarding",
      expect.objectContaining({ method: "GET" }),
    );
    expect(checkRow("Sandbox check")).toHaveAttribute("data-status", "done");
    expect(verificationButton("Finish setup and open a new session")).toBeEnabled();
  });
});

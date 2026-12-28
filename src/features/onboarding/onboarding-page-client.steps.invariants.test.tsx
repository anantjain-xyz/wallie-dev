// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { createElement, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import {
  configuredPipeline,
  onboardingData,
  profile,
  repository,
  sandboxStepData,
  verificationCheck,
  verificationData,
  workspaceSecret,
} from "@/features/onboarding/fixtures";
import { applyGitHubSetupHealth } from "@/features/onboarding/repository-health";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import {
  WORKSPACE_ONBOARDING_STEPS,
  type WorkspaceOnboardingStep,
} from "@/lib/onboarding/contracts";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
/** The shipped steps, without the code splitting that would show a loading state first. */
vi.mock("@/features/onboarding/steps/active-step", async () => {
  const { onboardingStepLoaders } = await import("@/features/onboarding/steps/step-loaders");
  const steps = new Map<string, ComponentType<OnboardingStepProps>>();
  for (const [step, load] of Object.entries(onboardingStepLoaders)) {
    steps.set(step, (await load()).default);
  }
  return {
    ActiveOnboardingStep: ({ step, ...props }: OnboardingStepProps & { step: string }) =>
      createElement(steps.get(step)!, { key: step, ...props }),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const fetchMock = vi.fn<typeof fetch>(() => new Promise(() => undefined));

async function renderSetup(data: WorkspaceOnboardingData) {
  cleanup();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("scrollTo", vi.fn());
  await act(async () => {
    render(
      <OverlayProvider>
        <OnboardingPageClient initialData={data} />
      </OverlayProvider>,
    );
  });
}

/** What a control says; buttons also carry their hidden pending label. */
function label(element: Element | null | undefined) {
  const copy = element?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll("[aria-hidden=true]") ?? []) hidden.remove();
  return copy?.textContent.trim() || "nothing";
}
const press = (name: string) =>
  act(async () => {
    const buttons = [...document.querySelectorAll("button")];
    fireEvent.click(buttons.find((button) => label(button) === name)!);
  });

/** Repositories, installation, credentials and progress in any mix, with matching health. */
const setupData = fc
  .record({
    agent: fc.boolean(),
    check: fc.constantFrom(null, "success" as const, "error" as const),
    installation: fc.constantFrom("none", "none", "active", "suspended"),
    linearKey: fc.boolean(),
    pipeline: fc.constantFrom(null, configuredPipeline, { ...configuredPipeline, stages: [] }),
    repositories: fc.array(
      fc.record({
        isArchived: fc.boolean(),
        profiled: fc.boolean(),
        status: fc.constantFrom("not_set_up", "pr_open", "ready", "conflict", "error"),
      }),
      { maxLength: 2 },
    ),
    resolved: fc.subarray([...WORKSPACE_ONBOARDING_STEPS], { maxLength: 3 }),
    sandbox: fc.constantFrom("none", "connected", "not the default"),
    selected: fc.option(fc.nat({ max: 1 })),
    skip: fc.boolean(),
  })
  .map((input) => {
    const base =
      input.sandbox === "connected"
        ? verificationData()
        : sandboxStepData(input.sandbox === "none" ? null : "e2b");
    const repositories = input.repositories.map(({ isArchived, profiled, status }, index) => {
      const id = `repo-${index}`;
      const repo = repository(id, { isArchived, profile: profiled ? profile(id) : null });
      return { ...repo, onboarding: { ...repo.onboarding, status } };
    });
    const github = {
      ...base.github,
      installation:
        input.installation === "none"
          ? null
          : {
              id: "installation-row",
              installationId: 42,
              installationUrl: "https://github.com/settings/installations/42",
              suspended: input.installation === "suspended",
              targetName: "acme",
              targetType: "Organization",
              updatedAt: "2026-09-06T19:15:00.000Z",
            },
      primaryProfile: repositories.find((repo) => repo.profile)?.profile ?? null,
      repositories,
    } satisfies WorkspaceOnboardingData["github"];
    const selectedId = input.selected === null ? null : (repositories[input.selected]?.id ?? null);
    const data: WorkspaceOnboardingData = {
      ...base,
      github,
      linearSecret: input.linearKey ? workspaceSecret("LINEAR_API_KEY") : null,
      onboarding: {
        ...base.onboarding,
        completedSteps: input.skip ? [] : input.resolved,
        selectedGithubRepositoryId: selectedId,
        skippedSteps: input.skip ? input.resolved : [],
      },
      pipeline: input.pipeline,
      setupHealth: applyGitHubSetupHealth(base.setupHealth, github, selectedId),
    };
    data.setupHealth.latestSandboxCapabilityCheck = input.check && verificationCheck(input.check);
    data.setupHealth.codexConnection = {
      ...data.setupHealth.codexConnection,
      connected: input.agent,
      status: input.agent ? "connected" : "missing",
    };
    return data;
  });

describe("OnboardingPageClient with the shipped steps", () => {
  it("stays on the Linear step and reports a refused key after setup was completed", async () => {
    const base = onboardingData();
    const completed = {
      ...base,
      onboarding: {
        ...base.onboarding,
        completedSteps: [...WORKSPACE_ONBOARDING_STEPS],
        currentStep: "verify" as const,
        status: "completed" as const,
      },
    };
    await renderSetup({
      ...completed,
      onboarding: { ...completed.onboarding, currentStep: "linear" },
    });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input) === "/api/secrets")
        return Response.json({ secret: workspaceSecret("LINEAR_API_KEY") });
      return String(input).startsWith("/api/linear/")
        ? Response.json({ error: "Linear API key invalid." }, { status: 400 })
        : Response.json(completed);
    });
    fireEvent.change(document.querySelector("#linear-api-key")!, { target: { value: "bad" } });
    await press("Save and test key");
    expect(document.querySelector("section")?.textContent).toContain("Key saved, but Wallie");
  });

  // Fix: d997fb8d (#1261)
  it.each([...WORKSPACE_ONBOARDING_STEPS])(
    "with no save or check in flight, the %s step of an unfinished setup always shows its primary footer button, and a disabled one names the reason it is linked to",
    async (step: WorkspaceOnboardingStep) => {
      await fc.assert(
        fc.asyncProperty(setupData, async (data) => {
          await renderSetup({ ...data, onboarding: { ...data.onboarding, currentStep: step } });
          const footer = document.querySelector("[data-onboarding-step-footer]");
          const primary = footer?.querySelector<HTMLButtonElement>("button.ui-button-primary");
          expect(label(primary), "the primary button says").not.toBe("nothing");
          const reason = document.getElementById(primary!.getAttribute("aria-describedby") ?? "");
          if (primary!.disabled) expect(label(reason), "the reason says").not.toBe("nothing");
          else expect(reason).toBeNull();
        }),
        { numRuns: 15 },
      );
    },
  );

  // Fix: 273be85c (#838)
  for (const { editor, step } of [
    { editor: "pipeline editor", step: "pipeline" },
    { editor: "Linear key", step: "linear" },
    { editor: "E2B or Daytona connection", step: "sandbox" },
    { editor: "agent limits", step: "runtime" },
  ] as const) {
    it(`text typed on the ${step} step into any field of the ${editor} is kept until the person confirms leaving, and undoing it frees the step`, async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.nat({ max: 20 }),
          fc.integer({ max: 49, min: 20 }),
          fc.constantFrom("e2b", "daytona"),
          fc.constantFrom("Exit setup", "Back"),
          async (at, value, sandboxProvider, exit) => {
            const base = step === "sandbox" ? sandboxStepData() : onboardingData();
            await renderSetup({ ...base, onboarding: { ...base.onboarding, currentStep: step } });
            if (step === "sandbox") {
              await act(async () => {
                fireEvent.click(document.querySelector(`input[value=${sandboxProvider}]`)!);
              });
            }
            const fields = [
              ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
                "section :is(input:not([type=radio], [type=checkbox]), textarea)",
              ),
            ];
            const field = fields[at % fields.length]!;
            const saved = field.value;
            const type = (text: string) =>
              act(async () => void fireEvent.change(field, { target: { value: text } }));
            const saves = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
            const asked = () => document.querySelector("[role=alertdialog]") !== null;

            await type(String(value));
            await press(exit);
            expect({ asked: asked(), saves: saves().length }).toEqual({ asked: true, saves: 0 });
            await press("Keep editing");
            expect(field.value).toBe(String(value));

            await type(saved);
            await press(exit);
            expect({ asked: asked(), saves: saves().length }).toEqual({ asked: false, saves: 1 });
          },
        ),
        { numRuns: 10 },
      );
    });
  }
});

// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { useEffect, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BrowserHistory } from "@/components/app-shell/browser-history.fixtures";
import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  onboardingData,
  verificationCheck,
  verificationData,
  workspaceSecret,
} from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import {
  WORKSPACE_ONBOARDING_STEPS,
  type WorkspaceOnboardingStep,
} from "@/lib/onboarding/contracts";

type StepProps = OnboardingStepProps & { step: WorkspaceOnboardingStep };

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
const linkNavigation = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  default: ({
    href,
    onNavigate,
    ...props
  }: ComponentProps<"a"> & { onNavigate?: (event: { preventDefault: () => void }) => void }) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        event.preventDefault();
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) linkNavigation(href);
      }}
    />
  ),
}));

/** Stands in for the active step: records each step shown and hands its callbacks to the test. */
const shown = vi.hoisted(() => ({ props: null as unknown, steps: [] as string[] }));
vi.mock("@/features/onboarding/steps/active-step", () => ({
  ActiveOnboardingStep: (props: StepProps) => <StandInStep key={props.step} {...props} />,
}));
function StandInStep(props: StepProps) {
  shown.props = props;
  useEffect(() => void shown.steps.push(props.step), [props.step]);
  useReportStepActionState(props.onStepActionStateChange, { continueBlockedReason: null });
  return null;
}
const step = () => shown.props as StepProps;

const fetchMock = vi.fn<typeof fetch>();
const scrollTo = vi.fn<(options: ScrollToOptions) => void>();
const [previousPage, setupPage] = ["/w/northwind", "/w/northwind/onboarding"].map((path) => ({
  key: path,
  url: `https://wallie.test${path}`,
}));
let browserHistory: BrowserHistory;

beforeEach(reset);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reset() {
  cleanup();
  vi.clearAllMocks();
  shown.steps = [];
  scrollTo.mockReset();
  browserHistory = new BrowserHistory([previousPage!, setupPage!], setupPage!);
  vi.stubGlobal("navigation", browserHistory);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("scrollTo", scrollTo);
}

/** Renders setup against a server that stores each change, or answers it with a conflict. */
function renderSetup(data: ReturnType<typeof onboardingData>) {
  let onboarding = data.onboarding;
  let conflictStep: WorkspaceOnboardingStep | null = null;
  fetchMock.mockImplementation(async (_url, init) => {
    const { changes, ...request } = JSON.parse(String(init?.body)) as Record<string, object>;
    onboarding = { ...onboarding, ...changes, updatedAt: `${onboarding.updatedAt}+` };
    if (conflictStep) onboarding = { ...onboarding, currentStep: conflictStep };
    const state = { onboarding, setupHealth: {}, updatedAt: onboarding.updatedAt };
    const body = conflictStep
      ? { ...request, authoritative: state, kind: "onboarding-conflict" }
      : { ...request, ...state, kind: "onboarding-mutation" };
    return { json: async () => body, ok: !conflictStep, status: 200 } as Response;
  });
  render(
    <PortalRootProvider>
      <OnboardingPageClient initialData={data} />
    </PortalRootProvider>,
  );
  return {
    conflictWith: (next: WorkspaceOnboardingStep | null) => {
      conflictStep = next;
    },
  };
}

/** A button or link by its visible label; a button also carries its hidden pending label. */
const control = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find((element) => {
    const label = element.cloneNode(true) as HTMLElement;
    for (const hidden of label.querySelectorAll("[aria-hidden=true]")) hidden.remove();
    return label.textContent.trim() === name;
  });
const press = (name: string) =>
  act(async () => {
    const element = control(name);
    if (element) fireEvent.click(element);
  });
const pressRail = (index: number) =>
  act(async () => {
    fireEvent.click(document.querySelectorAll("#onboarding-step-list button")[index]!);
  });

const anyStep = fc.constantFrom(...WORKSPACE_ONBOARDING_STEPS);
const linearStep = (overrides: Parameters<typeof onboardingData>[0] = {}) =>
  onboardingData({
    ...overrides,
    onboarding: {
      completedSteps: ["github", "repository", "pipeline"],
      currentStep: "linear",
      skippedSteps: ["linear"],
      ...overrides.onboarding,
    },
  });

describe("OnboardingPageClient", () => {
  // Fix: 7a88ac54 (#149)
  it("each change of the setup step scrolls the page to the top once, and an action that keeps the step leaves the scroll position alone", async () => {
    await fc.assert(
      fc.asyncProperty(
        anyStep,
        fc.array(
          fc.record({
            action: fc.oneof(fc.constantFrom("Back", "Continue", "Skip"), fc.nat({ max: 6 })),
            conflictStep: fc.option(anyStep, { freq: 2 }),
          }),
          { maxLength: 6, minLength: 2 },
        ),
        async (currentStep, moves) => {
          reset();
          const server = renderSetup(onboardingData({ onboarding: { currentStep } }));
          let top = 0;
          scrollTo.mockImplementation((options) => void (top = options.top ?? top));
          for (const { action, conflictStep } of moves) {
            top = 600;
            scrollTo.mockClear();
            const before = shown.steps.length;
            server.conflictWith(conflictStep);
            await (typeof action === "number" ? pressRail(action) : press(action));
            const changes = shown.steps.length - before;
            expect({ scrolls: scrollTo.mock.calls.length, top }).toEqual({
              scrolls: changes,
              top: changes > 0 ? 0 : 600,
            });
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  // Fix: 273be85c (#838)
  it("every way out of a setup step asks before discarding unsaved edits, waits for a save in progress and otherwise leaves at once", async () => {
    const shared = {
      "a link inside the step": () => act(async () => step().onSelectStep("github")),
      "browser Back": () =>
        act(async () => {
          browserHistory.traverse(previousPage!);
        }),
      "the step list": () => pressRail(0),
    };
    const unfinished = ["Back", "Skip", "Continue", "Exit setup", "Integrations → Linear"];
    const finished = ["Review verification", "Back to sessions"];
    const cases = (["in_progress", "completed"] as const).flatMap((status) =>
      [
        ...Object.entries(shared),
        ...(status === "completed" ? finished : unfinished).map(
          (name) => [name, () => press(name)] as const,
        ),
      ].map(([name, leave]) => ({ leave, name, status })),
    );
    const left = () =>
      [fetchMock, router.push, router.replace, linkNavigation].some(
        (mock) => mock.mock.calls.length,
      ) ||
      shown.steps.length > 1 ||
      browserHistory.currentEntry !== setupPage;
    const dialog = () => document.querySelector("[role=alertdialog]") !== null;

    for (const { leave, name, status } of cases) {
      for (const [dirty, pending] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ] as const) {
        const at = `${name} (${status}, ${dirty ? "edited" : "unedited"}${pending ? ", saving" : ""})`;
        reset();
        renderSetup(linearStep({ onboarding: { status } }));
        await act(async () => step().onDraftStateChange?.({ dirty, pending }));

        const unload = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(unload);
        expect(unload.defaultPrevented, `closing the tab: ${at}`).toBe(dirty || pending);

        await leave();
        const asks = dirty && !pending;
        expect({ asked: dialog(), left: left() }, at).toEqual({
          asked: asks,
          left: !dirty && !pending,
        });
        if (!asks) continue;
        await press("Keep editing");
        expect({ asked: dialog(), left: left() }, `kept: ${at}`).toEqual({
          asked: false,
          left: false,
        });
        await leave();
        await press("Discard changes");
        expect({ asked: dialog(), left: left() }, `discarded: ${at}`).toEqual({
          asked: false,
          left: true,
        });
      }
    }
  });

  // Fix: 273be85c (#838)
  it("finishing setup, for the first time or again, replaces the wizard in the browser history", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z]{1,8}(-[a-z0-9]{1,4})?$/),
        fc.option(fc.constant("2026-05-20T00:00:00.000Z"), { freq: 2 }),
        async (slug, completedAt) => {
          reset();
          const history = ["/before", "/wizard"];
          router.push.mockImplementation((url: string) => void history.push(url));
          router.replace.mockImplementation((url: string) => void history.splice(-1, 1, url));
          const data = verificationData();
          data.workspace.slug = slug;
          data.onboarding.completedAt = completedAt;
          data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("success");
          renderSetup(data);

          await act(async () => step().onFinishSetup?.());

          expect(history).toEqual(["/before", expect.stringMatching(`^/w/${slug}(/|\\?|$)`)]);
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: ca3ef936 (#1252)
  it("the Linear step links to Integrations at Linear exactly when Linear was skipped and no key is saved, and no other step does", () => {
    for (const currentStep of WORKSPACE_ONBOARDING_STEPS) {
      for (const skipped of [true, false]) {
        for (const keyReported of [true, false]) {
          for (const keyVisible of [true, false]) {
            reset();
            const data = linearStep({
              linearSecret: keyVisible ? workspaceSecret("LINEAR_API_KEY") : null,
              onboarding: { currentStep, skippedSteps: skipped ? ["linear"] : [] },
            });
            if (keyReported) {
              data.setupHealth.linearKey = { configured: true, status: "present", updatedAt: null };
            }
            renderSetup(data);
            const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
            const expected =
              currentStep === "linear" && skipped && !keyReported && !keyVisible
                ? ["/w/northwind/workspace/integrations#linear"]
                : [];
            expect(
              links,
              JSON.stringify({ currentStep, keyReported, keyVisible, skipped }),
            ).toEqual(expected);
          }
        }
      }
    }
  });

  it("stays on the Repository step when another repository is chosen after setup has finished", async () => {
    renderSetup(
      onboardingData({
        onboarding: {
          completedSteps: [...WORKSPACE_ONBOARDING_STEPS],
          currentStep: "verify",
          selectedGithubRepositoryId: "repo-old",
          status: "completed",
        },
      }),
    );
    // Navigation is local once setup has finished, so the server still holds "verify".
    await pressRail(WORKSPACE_ONBOARDING_STEPS.indexOf("repository"));
    expect(fetchMock).not.toHaveBeenCalled();

    const repository = { id: "repo-new" } as Parameters<StepProps["onSelectGithubRepository"]>[0];
    await act(async () => void (await step().onSelectGithubRepository(repository)));

    expect(shown.steps).toEqual(["verify", "repository"]);
    expect(step().data.onboarding).toMatchObject({
      currentStep: "repository",
      selectedGithubRepositoryId: "repo-new",
      status: "in_progress",
    });
  });
});

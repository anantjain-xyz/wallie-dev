// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { onboardingData, workspaceSecret } from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
const linkNavigation = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({
    children,
    href,
    onNavigate,
    ...props
  }: {
    children: ReactNode;
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        event.preventDefault();
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) linkNavigation(href);
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/features/onboarding/steps/active-step", () => ({
  ActiveOnboardingStep: ({ onDraftStateChange }: OnboardingStepProps & { step: string }) => (
    <button onClick={() => onDraftStateChange?.({ dirty: true, pending: false })} type="button">
      Type a key
    </button>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// The root layout mounts the overlay portal in the app; dialogs render nowhere without it.
function renderSetup(skipped: boolean, keySaved = false) {
  return render(
    <PortalRootProvider>
      <OnboardingPageClient initialData={linearData(skipped, keySaved)} />
    </PortalRootProvider>,
  );
}

function linearData(skipped: boolean, keySaved: boolean) {
  return onboardingData({
    linearSecret: keySaved ? workspaceSecret("LINEAR_API_KEY") : null,
    onboarding: {
      completedSteps: ["github", "repository", "pipeline"],
      currentStep: "linear",
      skippedSteps: skipped ? ["linear"] : [],
    },
  });
}

describe("Linear skip pointer", () => {
  it("points to Integrations → Linear only after Linear was skipped", () => {
    const view = renderSetup(false);
    expect(screen.queryByRole("link", { name: "Integrations → Linear" })).toBeNull();
    view.unmount();

    renderSetup(true);
    expect(screen.getByRole("link", { name: "Integrations → Linear" })).toHaveAttribute(
      "href",
      "/w/northwind/workspace/integrations#linear",
    );
  });

  it("drops the pointer once a Linear key is saved", () => {
    renderSetup(true, true);
    expect(screen.queryByRole("link", { name: "Integrations → Linear" })).toBeNull();
  });

  it("asks before discarding unsaved edits when following the pointer", async () => {
    renderSetup(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Type a key" })));

    fireEvent.click(screen.getByRole("link", { name: "Integrations → Linear" }));

    expect(
      await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" }),
    ).toHaveTextContent("Unsaved changes on this step will be lost.");
    expect(linkNavigation).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(router.push).toHaveBeenCalledWith("/w/northwind/workspace/integrations#linear");
  });

  it("follows the pointer directly when nothing is unsaved", () => {
    renderSetup(true);
    fireEvent.click(screen.getByRole("link", { name: "Integrations → Linear" }));

    expect(linkNavigation).toHaveBeenCalledWith("/w/northwind/workspace/integrations#linear");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

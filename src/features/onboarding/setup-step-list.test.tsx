// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { getOnboardingStepRailItems } from "@/features/onboarding/flow";
import { SetupStepList } from "@/features/onboarding/setup-step-list";
import type { WorkspaceOnboardingState } from "@/lib/onboarding/contracts";

afterEach(cleanup);

function railItems(onboarding: Partial<WorkspaceOnboardingState>) {
  return getOnboardingStepRailItems({ ...onboardingData().onboarding, ...onboarding });
}

const midFlow = railItems({
  completedSteps: ["github", "repository", "pipeline"],
  currentStep: "sandbox",
  skippedSteps: ["linear"],
});

function renderList(items = midFlow, props: Partial<Parameters<typeof SetupStepList>[0]> = {}) {
  const onSelect = vi.fn();
  const view = render(
    <SetupStepList
      canSelect
      hasCompletedBefore={false}
      items={items}
      onSelect={onSelect}
      verificationNeedsAttention={false}
      {...props}
    />,
  );
  const nav = within(screen.getByRole("navigation", { name: "Setup steps" }));
  return { nav, onSelect, ...view };
}

describe("SetupStepList", () => {
  it("gives each step one status: a glyph and a word, shown only for Skipped", () => {
    const { nav } = renderList();

    for (const name of ["GitHub Completed", "Repository Completed", "Pipeline Completed"]) {
      const step = nav.getByRole("button", { name });
      expect(within(step).getByText("Completed")).toHaveClass("sr-only");
    }
    const linear = nav.getByRole("button", { name: "Linear (optional) Skipped" });
    expect(within(linear).getByText("Skipped")).not.toHaveClass("sr-only");
    const current = nav.getByRole("button", { name: "Sandbox", current: "step" });
    expect(current).not.toHaveTextContent(/Current step|Not finished|Completed/);
    expect(
      within(nav.getByRole("button", { name: "Agent Not finished" })).getByText("Not finished"),
    ).toHaveClass("sr-only");
  });

  it("never pairs the current step with a visible Completed (B6)", () => {
    const { nav } = renderList(
      railItems({ completedSteps: ["github", "repository", "pipeline"], currentStep: "pipeline" }),
    );
    const current = nav.getByRole("button", { name: "Pipeline Completed", current: "step" });
    expect(current).not.toHaveTextContent("Current step");
    expect(within(current).getByText("Completed")).toHaveClass("sr-only");
    expect(current.querySelector('[data-step-status="completed"]')).not.toBeNull();
  });

  it("marks a stale verification with a visible Needs check and nothing else", () => {
    const items = railItems({ currentStep: "verify", status: "completed" });
    const { nav } = renderList(items, {
      hasCompletedBefore: true,
      verificationNeedsAttention: true,
    });

    const verify = nav.getByRole("button", { name: "Verify Needs check", current: "step" });
    expect(within(verify).getByText("Needs check")).not.toHaveClass("sr-only");
    expect(verify).not.toHaveTextContent("Completed");
    // Finished setup records every step, so optional outcomes are unknown.
    expect(nav.getByRole("button", { name: "Linear (optional) Not recorded" })).toBeInTheDocument();
  });

  it("summarizes the position in one line and keeps a single position element", () => {
    const { container, nav } = renderList();
    const toggle = nav.getByRole("button", { name: /^Step 5 of 7/u });

    expect(toggle).toHaveTextContent("Step 5 of 7·Sandbox");
    expect(container.querySelectorAll("#onboarding-step-position")).toHaveLength(1);
    expect(
      [...container.querySelectorAll("[data-segment-status]")].map((segment) =>
        segment.getAttribute("data-segment-status"),
      ),
    ).toEqual([
      "completed",
      "completed",
      "completed",
      "skipped",
      "available",
      "available",
      "available",
    ]);
  });

  it("stays open while a step is chosen and collapses once the step changes", () => {
    const { nav, onSelect, rerender } = renderList();
    const toggle = nav.getByRole("button", { name: /^Step 5 of 7/u });
    const list = document.getElementById("onboarding-step-list")!;

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(list).toHaveClass("max-lg:hidden");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(list).not.toHaveClass("max-lg:hidden");

    // A discard prompt may return focus to this button, so choosing does not collapse.
    const agent = nav.getByRole("button", { name: "Agent Not finished" });
    fireEvent.click(agent);
    expect(onSelect).toHaveBeenCalledWith("runtime", agent);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    rerender(
      <SetupStepList
        canSelect
        hasCompletedBefore={false}
        items={railItems({
          completedSteps: ["github", "repository", "pipeline", "sandbox"],
          currentStep: "runtime",
          skippedSteps: ["linear"],
        })}
        onSelect={onSelect}
        verificationNeedsAttention={false}
      />,
    );
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("Step 6 of 7·Agent");
  });

  it("disables every step while setup is saving", () => {
    const { nav } = renderList(midFlow, { canSelect: false });
    for (const step of within(document.getElementById("onboarding-step-list")!).getAllByRole(
      "button",
    )) {
      expect(step).toBeDisabled();
    }
    expect(nav.getByRole("button", { name: /^Step 5 of 7/u })).toBeEnabled();
  });
});

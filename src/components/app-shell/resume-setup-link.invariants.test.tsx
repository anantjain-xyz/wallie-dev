// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ResumeSetupLink } from "@/components/app-shell/resume-setup-link";
import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";
import { onboardingSetupAction } from "@/features/onboarding/resume";
import {
  WORKSPACE_ONBOARDING_STATUSES,
  WORKSPACE_ONBOARDING_STEPS,
} from "@/lib/onboarding/contracts";

afterEach(cleanup);

describe("header setup link", () => {
  // Fix: b941da70 (#1267)
  it("shows text that its accessible name contains at every width from 320px, for every unfinished setup and role", async () => {
    const styleOf = await createClassStyler();
    const actions = WORKSPACE_ONBOARDING_STATUSES.flatMap((status) =>
      WORKSPACE_ONBOARDING_STEPS.flatMap((currentStep) =>
        [true, false].map((canManage) => onboardingSetupAction({ currentStep, status }, canManage)),
      ),
    ).filter((action) => action !== null);
    // One of each: the action depends only on whether setup is finished and on the role.
    const distinct = new Map(actions.map((action) => [action.label, action]));
    expect(distinct.size).toBe(2);

    for (const action of distinct.values()) {
      cleanup();
      render(<ResumeSetupLink action={action} href="/w/acme/onboarding" />);
      const link = screen.getByRole("link", { name: action.label });
      for (let widthRem = 20; widthRem <= 100; widthRem += 1) {
        const visible = [...link.querySelectorAll<HTMLElement>("span")]
          .filter((part) => !part.hidden)
          .filter(
            (part) =>
              styleOf(part.className, { coarsePointer: false, widthRem }).display !== "none",
          )
          .map((part) => part.textContent!.trim())
          .join(" ");
        expect(visible, `${action.label} at ${widthRem}rem`).not.toBe("");
        expect(action.label.toLowerCase()).toContain(visible.toLowerCase());
      }
    }
  });
});

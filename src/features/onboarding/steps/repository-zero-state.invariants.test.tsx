// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData, repository } from "@/features/onboarding/fixtures";
import RepositoryStep from "@/features/onboarding/steps/repository-step";
import { REPOSITORY_RETURN_REFRESH_DELAY_MS } from "@/features/onboarding/steps/repository-zero-state";

const fetchMock = vi.fn<typeof fetch>();
const onSelectStep = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Harness({ initialData }: { initialData: WorkspaceOnboardingData }) {
  const [data, setData] = useState(initialData);
  return (
    <RepositoryStep
      data={data}
      isSaving={false}
      onCompleteStep={vi.fn()}
      onDataChange={setData}
      onRefresh={vi.fn()}
      onRepositoryOnboardingChange={vi.fn()}
      onRepositorySetupMessage={vi.fn()}
      onSelectGithubRepository={vi.fn()}
      onSelectStep={onSelectStep}
    />
  );
}

const enabled = (selector: string, name: RegExp) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (element) => name.test(element.textContent) && !element.matches(":disabled"),
  );

describe("the Repository step", () => {
  // Fix: d045680f (#1255)
  it("whenever no unarchived repository is listed, a manager can go to the GitHub step, or open the installation and refresh the list by hand or by returning, until one appears", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("none", "active", "suspended"),
        fc.array(fc.boolean(), { maxLength: 3 }),
        fc.constantFrom("button", "return"),
        fc.nat({ max: 999 }),
        async (state, archived, refreshBy, installationId) => {
          cleanup();
          fetchMock.mockReset();
          onSelectStep.mockReset();
          const installationUrl = `https://github.com/settings/installations/${installationId}`;
          const installation = {
            id: "installation-row",
            installationId,
            installationUrl,
            suspended: state === "suspended",
            targetName: "acme",
            targetType: "Organization",
            updatedAt: "2026-09-06T19:15:00.000Z",
          };
          const data = onboardingData({ onboarding: { currentStep: "repository" } });
          data.github.installation = state === "none" ? null : installation;
          data.github.repositories = archived.map((isArchived, index) =>
            repository(`listed-${index}`, { isArchived }),
          );
          render(<Harness initialData={data} />);
          const listsRepositories = () => document.querySelector("ol[aria-label]") !== null;

          if (archived.includes(false)) {
            expect(listsRepositories()).toBe(true);
            return;
          }
          expect(listsRepositories(), "an empty list is not offered").toBe(false);
          if (state === "none") {
            fireEvent.click(enabled("button", /GitHub/) ?? document.body);
            expect(onSelectStep).toHaveBeenCalledWith("github");
            return;
          }
          const choose = enabled("a", /on GitHub/);
          expect(choose?.getAttribute("href")).toBe(installationUrl);
          // Setup stays open, so returning to this tab refreshes the list.
          expect(choose?.getAttribute("target")).toBe("_blank");
          fetchMock.mockResolvedValue({
            json: async () => ({
              installation: { ...installation, suspended: false },
              repositories: [repository("now-visible")],
            }),
            ok: true,
          } as Response);
          await act(async () => {
            if (refreshBy === "button") {
              fireEvent.click(enabled("button", /Refresh repositories/) ?? document.body);
            } else {
              window.dispatchEvent(new Event("focus"));
            }
            await vi.advanceTimersByTimeAsync(REPOSITORY_RETURN_REFRESH_DELAY_MS);
          });
          expect(document.body.textContent, `refreshed by ${refreshBy}`).toContain("now-visible");
        },
      ),
      { numRuns: 60 },
    );
  });
});

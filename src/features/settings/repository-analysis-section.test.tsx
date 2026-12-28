// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { profile, repository, verificationData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import { RepositoryAnalysisSection } from "@/features/settings/repository-analysis-section";

afterEach(() => vi.unstubAllGlobals());

it("keeps the original repository's draft accessible after a conflict and resumes it without discarding", async () => {
  const setup = verificationData();
  const nextRepository = repository("repo-b", { profile: profile("repo-b", { isPrimary: false }) });
  nextRepository.onboarding.status = "ready";
  const initialData: SettingsPageData = {
    ...setup,
    github: { ...setup.github, repositories: [...setup.github.repositories, nextRepository] },
    workspace: { ...setup.workspace, avatarUrl: null },
  };
  const optimistic = {
    action: "repository-selection",
    setupHealth: {},
    step: "repository",
    validationErrors: [],
  };
  const updatedAt = "2026-09-07T20:00:00.000Z";
  const saved = profile("repo-a", { buildCommand: "pnpm build:edited" });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        {
          ...optimistic,
          authoritative: {
            onboarding: { ...initialData.onboarding, selectedGithubRepositoryId: "repo-b" },
            setupHealth: {},
            updatedAt,
          },
          kind: "onboarding-conflict",
        },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        ...optimistic,
        onboarding: initialData.onboarding,
        updatedAt,
        kind: "onboarding-mutation",
      }),
    )
    .mockResolvedValueOnce(Response.json({ profile: saved, latestSandboxCapabilityCheck: null }));
  vi.stubGlobal("fetch", request);
  const message = vi.fn();
  function Example() {
    const [data, setData] = useState(initialData);
    return <RepositoryAnalysisSection data={data} setData={setData} setFlashMessage={message} />;
  }
  render(
    <OverlayProvider>
      <Example />
    </OverlayProvider>,
  );
  const row = (name: string) => within(screen.getByRole("link", { name }).closest("li")!);
  const draft = row("acme/repo-a").getByRole("textbox", { name: "Build command" });
  fireEvent.change(draft, { target: { value: saved.buildCommand } });

  const dialog = () =>
    within(screen.getByRole("alertdialog", { name: "Change the setup repository?" }));
  fireEvent.click(row("acme/repo-b").getByRole("button", { name: "Edit repository profile" }));
  expect(dialog().getByText(/unsaved repository edits will be lost/i)).toBeVisible();
  expect(dialog().getByRole("button", { name: "Change repository" })).toHaveClass(
    "ui-button-danger",
  );
  fireEvent.click(dialog().getByRole("button", { name: "Change repository" }));
  expect(await screen.findByText(/Setup changed elsewhere/)).toBeVisible();
  expect(draft).toHaveValue(saved.buildCommand);
  expect(draft).toBeDisabled();
  expect(row("acme/repo-b").queryByRole("textbox", { name: "Build command" })).toBeNull();

  fireEvent.click(row("acme/repo-a").getByRole("button", { name: "Resume profile editing" }));
  expect(dialog().queryByText(/unsaved repository edits will be lost/i)).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Change repository" }));
  const commit = row("acme/repo-a").getByRole("button", { name: "Save profile" });
  await waitFor(() => expect(commit).toBeEnabled());
  expect(draft).toHaveValue(saved.buildCommand);
  fireEvent.click(commit);
  await waitFor(() =>
    expect(message).toHaveBeenCalledWith({ kind: "success", text: "Repository profile saved." }),
  );
  const [url, init] = request.mock.lastCall ?? [];
  expect(url).toBe("/api/workspaces/workspace-1/repository-profile");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    githubRepositoryId: "repo-a",
    buildCommand: saved.buildCommand,
  });
});

it.each([
  ["completed", /Sessions can still start\./],
  ["in_progress", /clears progress for repository setup, agent settings, and verification/],
] as const)("says what changing the repository does when setup is %s", (status, consequence) => {
  const setup = verificationData();
  const nextRepository = repository("repo-b", { profile: profile("repo-b", { isPrimary: false }) });
  nextRepository.onboarding.status = "ready";
  const data: SettingsPageData = {
    ...setup,
    github: { ...setup.github, repositories: [...setup.github.repositories, nextRepository] },
    onboarding: { ...setup.onboarding, status },
    workspace: { ...setup.workspace, avatarUrl: null },
  };
  render(
    <OverlayProvider>
      <RepositoryAnalysisSection data={data} setData={vi.fn()} setFlashMessage={vi.fn()} />
    </OverlayProvider>,
  );

  const row = within(screen.getByRole("link", { name: "acme/repo-b" }).closest("li")!);
  fireEvent.click(row.getByRole("button", { name: "Edit repository profile" }));

  expect(
    within(screen.getByRole("alertdialog", { name: "Change the setup repository?" })).getByText(
      consequence,
    ),
  ).toBeVisible();
});

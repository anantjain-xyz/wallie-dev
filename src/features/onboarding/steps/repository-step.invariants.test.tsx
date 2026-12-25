// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData, profile, repository } from "@/features/onboarding/fixtures";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import RepositoryAnalysisStep from "@/features/onboarding/steps/repository-step";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import {
  CURRENT_WALLIE_SKILL_VERSION,
  type RepositoryOnboardingStatus,
} from "@/lib/repo-onboarding/contracts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Repo = {
  archived: boolean;
  commands: "none" | "other" | "primary";
  id: string;
  /** `outdated` is `ready` with an older version of the skills. */
  skills: RepositoryOnboardingStatus | "outdated";
};

function stepData(repos: Repo[], selectedId: string | null): WorkspaceOnboardingData {
  const data = onboardingData({
    onboarding: {
      completedSteps: ["github"],
      currentStep: "repository",
      selectedGithubRepositoryId: selectedId,
    },
  });
  data.github.installation = {
    appId: 1,
    id: "installation-1",
    installationId: 1,
    installationUrl: "https://github.com/settings/installations/1",
    permissions: {},
    suspended: false,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
  data.github.repositories = repos.map(({ archived, commands, id, skills }) => {
    const base = repository(id);
    const status = skills === "outdated" ? "ready" : skills;
    const version = CURRENT_WALLIE_SKILL_VERSION - (skills === "outdated" ? 1 : 0);
    return {
      ...base,
      isArchived: archived,
      onboarding: {
        ...base.onboarding,
        installedSkillVersion: status === "ready" ? version : null,
        setupPrNumber: status === "pr_open" ? 7 : null,
        setupPrUrl: status === "pr_open" ? `${base.htmlUrl}/pull/7` : null,
        status,
      },
      profile: commands === "none" ? null : profile(id, { isPrimary: commands === "primary" }),
    };
  });
  data.github.primaryProfile =
    data.github.repositories.find((repo) => repo.profile?.isPrimary)?.profile ?? null;
  return withHealth(data);
}

function withHealth(data: WorkspaceOnboardingData): WorkspaceOnboardingData {
  const health = buildRepositorySetupHealth(
    data.github,
    data.onboarding.selectedGithubRepositoryId,
  );
  return { ...data, setupHealth: { ...data.setupHealth, ...health } };
}

let footer: OnboardingStepActionState | null = null;

function Step({
  data,
  onSaved = () => undefined,
}: {
  data: WorkspaceOnboardingData;
  onSaved?: () => void;
}) {
  return (
    <OverlayProvider>
      <RepositoryAnalysisStep
        data={data}
        isSaving={false}
        onCompleteStep={async () => {
          onSaved();
          return true;
        }}
        onDataChange={onSaved}
        onRefresh={async () => true}
        onRepositoryOnboardingChange={() => undefined}
        onRepositorySetupMessage={() => undefined}
        onSelectGithubRepository={async () => true}
        onSelectStep={() => undefined}
        onStepActionStateChange={(state) => {
          footer = state;
        }}
      />
    </OverlayProvider>
  );
}

const SKILLS: Repo["skills"][] = [
  "not_set_up",
  "pr_open",
  "conflict",
  "error",
  "ready",
  "outdated",
];
const COMMANDS: Repo["commands"][] = ["none", "other", "primary"];
const NEIGHBOURS: Repo[][] = [
  [],
  [{ archived: true, commands: "none", id: "old", skills: "ready" }],
  [{ archived: false, commands: "other", id: "next", skills: "pr_open" }],
];

/** Every status of one active repository, beside each neighbourhood, selected or not. */
const CASES = SKILLS.flatMap((skills) =>
  COMMANDS.flatMap((commands) =>
    NEIGHBOURS.flatMap((neighbours) =>
      ["main", null, ...neighbours.filter(({ archived }) => archived).map(({ id }) => id)].map(
        (selectedId) => ({
          repos: [{ archived: false, commands, id: "main", skills }, ...neighbours],
          selectedId,
        }),
      ),
    ),
  ),
)
  // A primary profile counts as a selection until someone chooses, so nothing is unselected.
  .filter(({ repos, selectedId }) => selectedId !== null || repos[0]!.commands !== "primary");

/** Which checklist item the footer's reason to wait is about. */
function unfinishedItem() {
  const reason = footer?.continueBlockedReason ?? null;
  if (reason === null) return null;
  if (/repository/u.test(reason)) return "Repository";
  if (/skill/iu.test(reason)) return "Wallie skills";
  if (/commands/u.test(reason)) return "Setup commands";
  throw new Error(`Unknown reason to wait: ${reason}`);
}

function item(title: string) {
  return document.querySelector<HTMLElement>(`[data-checklist-item="${title}"]`)!;
}

describe("the Repository step's checklist as it opens, for an owner or admin", () => {
  // Fix: 1b0c35c7 (#1281)
  it("lets every active repository be chosen while none is, and always enables an action on the item Continue waits for", () => {
    const stuck: unknown[] = [];
    for (const { repos, selectedId } of CASES) {
      render(<Step data={stepData(repos, selectedId)} />);
      const waitingFor = unfinishedItem();
      if (waitingFor === "Repository") {
        for (const { id } of repos.filter(({ archived }) => !archived)) {
          const choose = screen.queryByRole("button", { name: `Use acme/${id}` });
          if (!choose || choose.matches(":disabled")) stuck.push({ choose: id, repos });
        }
      } else if (waitingFor) {
        const enabled = within(item(waitingFor))
          .queryAllByRole("button")
          .filter((button) => !button.matches(":disabled"));
        if (!enabled.length) stuck.push({ repos, selectedId, waitingFor });
      }
      cleanup();
    }
    expect(stuck).toEqual([]);
  });

  // Fix: 1b0c35c7 (#1281)
  it("shows at most one primary button, always on the item Continue waits for", () => {
    const wrong: unknown[] = [];
    for (const { repos, selectedId } of CASES) {
      render(<Step data={stepData(repos, selectedId)} />);
      const waitingFor = unfinishedItem();
      const primary = [...document.querySelectorAll(".ui-button-primary")];
      const elsewhere = primary.filter(
        (button) => waitingFor === null || !item(waitingFor).contains(button),
      );
      if (primary.length > 1 || elsewhere.length) {
        const labels = primary.map((button) => button.textContent);
        wrong.push({ labels, repos, selectedId, waitingFor });
      }
      cleanup();
    }
    expect(wrong).toEqual([]);
  });
});

const REPO_IDS = ["repo-a", "repo-b", "repo-c"] as const;

function analysisOf(id: string): RepositoryProfileState {
  return profile(id, {
    buildCommand: `build ${id}`,
    installCommand: `install ${id}`,
    isPrimary: false,
    testCommand: `test ${id}`,
  });
}

/** The repositories whose commands the "Setup commands" item shows, in fields or as text. */
function shownCommandOwners() {
  const commands = item("Setup commands");
  const fields = [...commands.querySelectorAll("input")].map(({ value }) => value);
  const text = `${commands.textContent} ${fields.join(" ")}`;
  return REPO_IDS.filter((id) => text.includes(`install ${id}`));
}

describe("the Repository step while analyses and selections interleave", () => {
  // Fix: 50b65470 (#929)
  it("shows setup commands only under the repository they came from, and a failed analysis or an answer for another repository only under the one that was asked for", async () => {
    const move = fc.oneof(
      { arbitrary: fc.constant({ kind: "analyze" as const }), weight: 3 },
      {
        arbitrary: fc.record({
          answersFor: fc.constantFrom("asked", "other", "refused"),
          kind: fc.constant("respond" as const),
        }),
        weight: 3,
      },
      // The selection changes outside the step: another tab, or a refresh of the page data.
      {
        arbitrary: fc.record({
          id: fc.constantFrom(...REPO_IDS),
          kind: fc.constant("select" as const),
        }),
        weight: 2,
      },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("asked", "other", "refused"),
        fc.constantFrom("repo-b", "repo-c"),
        fc.array(move, { maxLength: 8 }),
        async (firstAnswer, secondId, rest) => {
          let asked: { id: string; respond: (response: Response) => void } | null = null;
          vi.stubGlobal("fetch", (url: string) => {
            const id = /repositories\/([^/]+)\/inference$/u.exec(url)?.[1];
            if (!id) throw new Error(`Unexpected request to ${url}`);
            return new Promise<Response>((respond) => {
              asked = { id, respond };
            });
          });
          const repos = REPO_IDS.map((id): Repo => {
            return { archived: false, commands: "none", id, skills: "ready" };
          });
          let selected = "repo-a";
          const failed = new Set<string>();
          const view = render(<Step data={stepData(repos, selected)} />);
          try {
            const moves = [
              { kind: "analyze" as const },
              { answersFor: firstAnswer, kind: "respond" as const },
              { id: secondId, kind: "select" as const },
              ...rest,
            ];
            for (const next of moves) {
              if (next.kind === "analyze") {
                const button = screen.queryByRole("button", { name: /^Analyze/u });
                if (button && !button.matches(":disabled")) fireEvent.click(button);
              } else if (next.kind === "select") {
                selected = next.id;
                view.rerender(<Step data={stepData(repos, selected)} />);
              } else if (asked) {
                const { id, respond } = asked as { id: string; respond: (value: Response) => void };
                asked = null;
                const from =
                  next.answersFor === "asked" ? id : REPO_IDS.find((other) => other !== id)!;
                await act(async () =>
                  respond(
                    next.answersFor === "refused"
                      ? Response.json({}, { status: 500 })
                      : Response.json({ profile: analysisOf(from) }),
                  ),
                );
                if (next.answersFor !== "asked") failed.add(id);
                if (selected === id) {
                  const alerts = within(item("Setup commands")).queryAllByRole("alert");
                  expect(alerts).toHaveLength(next.answersFor === "asked" ? 0 : 1);
                }
              }
              // A repository whose analysis never failed shows no failure of another one.
              if (!failed.has(selected))
                expect(within(item("Setup commands")).queryAllByRole("alert")).toEqual([]);
              for (const owner of shownCommandOwners()) expect(owner).toBe(selected);
            }
          } finally {
            cleanup();
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 50b65470 (#929)
  it("accepts a save of the setup commands only when the answer is for the repository that was saved", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...REPO_IDS),
        fc.constantFrom<"another" | "same">("another", "another", "same"),
        fc.constantFrom(...SKILLS),
        async (saved, answersFor, skills) => {
          const other = REPO_IDS.find((id) => id !== saved)!;
          const answered = answersFor === "same" ? saved : other;
          vi.stubGlobal("fetch", async () =>
            Response.json({ latestSandboxCapabilityCheck: null, profile: analysisOf(answered) }),
          );
          const repos = REPO_IDS.map((id): Repo => {
            return { archived: false, commands: "other", id, skills };
          });
          const onSaved = vi.fn();
          render(<Step data={stepData(repos, saved)} onSaved={onSaved} />);
          try {
            await act(async () =>
              fireEvent.click(screen.getByRole("button", { name: "Save commands" })),
            );
            const alerts = within(item("Setup commands")).queryAllByRole("alert");
            expect(alerts).toHaveLength(answered === saved ? 0 : 1);
            expect(onSaved.mock.calls.length > 0).toBe(answered === saved);
          } finally {
            cleanup();
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});

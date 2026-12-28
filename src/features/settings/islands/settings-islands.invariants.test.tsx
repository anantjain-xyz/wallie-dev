// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useEffect, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import {
  GithubIntegrationIsland,
  LinearIntegrationIsland,
  RepositoryIntegrationIsland,
  RuntimeIntegrationIsland,
  VercelIntegrationIsland,
  WorkspaceSecretsIntegrationIsland,
} from "@/features/settings/islands/integration-islands";
import { VerifySetupIsland } from "@/features/settings/islands/setup-usage-islands";
import { updateGithubInSettingsData } from "@/features/settings/settings-data-updates";
import { dispatchSettingsDataChanged } from "@/features/settings/settings-island-events";

type Data = SettingsPageData;
/** What each section calls when its reader saves something, captured from the mocks below. */
type Saves = {
  agentConfig: (entries: { key: string; value: number }[]) => void;
  github: (value: Data["github"]) => void;
  linearRouting: (value: Data["linearRouting"]) => void;
  linearSecrets: (value: Data["workspaceSecrets"]) => void;
  repository: (update: (current: Data) => Data) => void;
  sandbox: (value: Data["sandboxSettings"]) => void;
  workspaceSecrets: (value: Data["workspaceSecrets"]) => void;
};
const save = vi.hoisted(() => ({}) as Saves);
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// The sections below the islands only show or save what the island hands them.
vi.mock("@/features/settings/verify-setup-section", () => ({
  VerifySetupSection: ({ data }: { data: Data }) => (
    <>
      <output data-testid="verify-setup">{trace(data)}</output>
      <output data-testid="verify-saved">{JSON.stringify(savedIn(data))}</output>
    </>
  ),
}));
vi.mock("@/features/settings/repository-analysis-section", () => ({
  RepositoryAnalysisSection: (props: { data: Data; setData: Saves["repository"] }) => {
    save.repository = props.setData;
    return <output data-testid="repository">{installationOf(props.data)}</output>;
  },
}));
vi.mock("@/features/settings/github-install-section", () => ({
  GitHubInstallSection: (props: { onGithubChange: Saves["github"] }) => {
    save.github = props.onGithubChange;
    return null;
  },
}));
vi.mock("@/features/settings/sandbox-provider-section", () => ({
  SandboxProviderSection: (props: { onSettingsChange: Saves["sandbox"] }) => {
    save.sandbox = props.onSettingsChange;
    return null;
  },
}));
vi.mock("@/features/settings/linear-configuration-section", () => ({
  LinearConfigurationSection: (props: {
    onRoutingSaved: Saves["linearRouting"];
    setSecrets: Saves["linearSecrets"];
  }) => {
    save.linearRouting = props.onRoutingSaved;
    save.linearSecrets = props.setSecrets;
    return null;
  },
}));
vi.mock("@/features/settings/secrets-section", () => ({
  WorkspaceSecretsPanel: (props: { setSecrets: Saves["workspaceSecrets"] }) => {
    save.workspaceSecrets = props.setSecrets;
    return null;
  },
}));
vi.mock("@/features/settings/agent-config-section", () => ({
  AgentConfigSection: (props: { onAgentConfigSaved: Saves["agentConfig"] }) => {
    save.agentConfig = props.onAgentConfigSaved;
    return null;
  },
}));

const installationOf = (data: SettingsPageData) =>
  data.setupHealth.githubInstallation.targetName ?? "none";
const savedIn = (data: Data) => ({
  agentConfig: data.agentConfig.max_retries ?? null,
  github: installationOf(data),
  repository: data.workspace.name,
  sandbox: data.sandboxSettings.revision,
  secrets: data.workspaceSecrets.map(({ key }) => key),
});
const trace = (data: SettingsPageData) => `${data.workspace.name} github=${installationOf(data)}`;

beforeEach(() => void router.refresh.mockClear());
afterEach(cleanup);

let workspaces = 0;
function freshData(): SettingsPageData {
  const id = `workspace-${(workspaces += 1)}`;
  const data = onboardingData({ workspace: { id } });
  data.setupHealth.githubInstallation.targetName = null;
  return {
    ...data,
    workspace: { ...data.workspace, avatarUrl: null, name: "saved:" },
  } as SettingsPageData;
}

function installation(targetName: string): SettingsPageData["github"] {
  return {
    installation: { targetName },
    repositories: [],
  } as unknown as SettingsPageData["github"];
}

const change = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("other" as const) }), weight: 2 },
  {
    arbitrary: fc.record({ kind: fc.constant("github" as const), name: fc.constantFrom("a", "b") }),
    weight: 2,
  },
);

/** Another part of the page that saves while the islands beside it are mounting. */
function SavesWhileMounting({ save, when }: { save: () => void; when: "effect" | "layout" }) {
  useLayoutEffect(() => {
    if (when === "layout") save();
  }, [save, when]);
  useEffect(() => {
    if (when === "effect") save();
  }, [save, when]);
  return null;
}

describe("Settings islands", () => {
  it("show a change saved at any moment of their own mount, once and in order", async () => {
    const moment = fc.constantFrom(
      ...(["before", "layout first", "effect first"] as const),
      ...(["layout last", "effect last", "after"] as const),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(moment, { maxLength: 6, minLength: 1 }), async (moments) => {
        const initialData = freshData();
        const { id } = initialData.workspace;
        const made: string[] = [];
        const change = () => {
          const mark = `saved-${made.length}`;
          made.push(mark);
          dispatchSettingsDataChanged(id, (current) => ({
            ...updateGithubInSettingsData(
              current,
              installation(`${installationOf(current)} ${mark}`),
            ),
            workspace: { ...current.workspace, name: `${current.workspace.name} ${mark}` },
          }));
        };
        const siblings = (place: "first" | "last") =>
          moments.flatMap((name, index) =>
            name.endsWith(place)
              ? [
                  <SavesWhileMounting
                    key={index}
                    save={change}
                    when={name.startsWith("layout") ? "layout" : "effect"}
                  />,
                ]
              : [],
          );
        cleanup();
        for (const name of moments) if (name === "before") change();
        await act(
          async () =>
            void render(
              <>
                {siblings("first")}
                <VerifySetupIsland initialData={initialData} />
                <RepositoryIntegrationIsland initialData={initialData} />
                {siblings("last")}
              </>,
            ),
        );
        const shown = () => screen.getByTestId("repository").textContent!.split(" ").slice(1);
        // Repository hears of a later change only through the GitHub event.
        expect(shown()).toEqual(
          made.slice(0, made.length - moments.filter((name) => name === "effect last").length),
        );
        for (const name of moments) if (name === "after") act(change);
        const github = made.map((mark) => ` ${mark}`).join("");
        expect(screen.getByTestId("verify-setup").textContent).toBe(
          `saved:${github} github=none${github}`,
        );
      }),
      { examples: [[["layout first"]], [["layout last"]], [["effect first"]]], numRuns: 60 },
    );
  });

  // Back shows the page the browser kept, as it was before the save, unless the route is refreshed.
  it("refresh the route after every saved change, also one answered after the reader left", async () => {
    const initialData = freshData();
    const secrets = [{ key: "SECRET" }] as Data["workspaceSecrets"];
    const saves: Record<keyof Saves, () => void> = {
      agentConfig: () => save.agentConfig([{ key: "max_retries", value: 1 }]),
      github: () => save.github(installation("org")),
      linearRouting: () => save.linearRouting(initialData.linearRouting),
      linearSecrets: () => save.linearSecrets(secrets),
      repository: () => save.repository((current) => ({ ...current })),
      sandbox: () => save.sandbox({ ...initialData.sandboxSettings, revision: 1 }),
      workspaceSecrets: () => save.workspaceSecrets([...secrets]),
    };
    const { unmount } = render(
      <>
        <GithubIntegrationIsland
          canManage
          github={initialData.github}
          initialFeedback={null}
          workspaceId={initialData.workspace.id}
        />
        <LinearIntegrationIsland initialData={initialData} />
        <RepositoryIntegrationIsland initialData={initialData} />
        <RuntimeIntegrationIsland initialData={initialData} />
        <VercelIntegrationIsland initialData={initialData} />
        <WorkspaceSecretsIntegrationIsland initialData={initialData} />
      </>,
    );
    expect(router.refresh).not.toHaveBeenCalled();
    const refreshes = (name: keyof Saves) => {
      router.refresh.mockClear();
      act(saves[name]);
      return [name, router.refresh.mock.calls.length];
    };
    const names = Object.keys(saves) as (keyof Saves)[];
    expect(names.map(refreshes)).toEqual(names.map((name) => [name, 1]));
    unmount();
    expect(names.map(refreshes)).toEqual(names.map((name) => [name, 1]));
  });

  it("does not replay an answer that arrived after leaving over the next visit's data", () => {
    const initialData = freshData();
    const { unmount } = render(<VercelIntegrationIsland initialData={initialData} />);
    unmount();
    act(() => save.sandbox({ ...initialData.sandboxSettings, revision: 1 }));
    const newer = { ...initialData.sandboxSettings, revision: 2 };
    render(<VerifySetupIsland initialData={{ ...initialData, sandboxSettings: newer }} />);
    expect(JSON.parse(screen.getByTestId("verify-saved").textContent!).sandbox).toBe(2);
  });

  it("ignores repositories refreshed for a workspace the reader has left", async () => {
    const [left, opened] = [freshData(), freshData()];
    const view = render(
      <GithubIntegrationIsland
        canManage
        github={left.github}
        initialFeedback={null}
        workspaceId={left.workspace.id}
      />,
    );
    // The answer to this workspace's request arrives after the next page is shown.
    const answer = save.github;
    view.unmount();
    render(<RepositoryIntegrationIsland initialData={opened} />);
    act(() => answer(installation("left-org")));
    expect(screen.getByTestId("repository").textContent).toBe("none");
  });

  // Fix: f6c14ea8 (#344)
  it("Verify setup shows every settings change and Repository every GitHub change, once and in order, whether made before or after the island mounts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(change, { maxLength: 8, minLength: 1 }),
        fc.nat({ max: 8 }),
        fc.nat({ max: 8 }),
        async (changes, verifyAt, repositoryAt) => {
          const initialData = freshData();
          const { id } = initialData.workspace;
          const page = (count: number) => (
            <>
              <GithubIntegrationIsland
                canManage
                github={initialData.github}
                initialFeedback={null}
                workspaceId={id}
              />
              {count >= verifyAt ? <VerifySetupIsland initialData={initialData} /> : null}
              {count >= repositoryAt ? (
                <RepositoryIntegrationIsland initialData={initialData} />
              ) : null}
            </>
          );
          cleanup();
          const { rerender } = render(page(0));
          // Another workspace's change, which no island here may pick up.
          dispatchSettingsDataChanged("elsewhere", (current) => ({
            ...current,
            workspace: { ...current.workspace, name: "wrong workspace" },
          }));

          let saved = "saved:";
          let target = "none";
          for (const [index, item] of changes.entries()) {
            await act(async () => {
              if (item.kind === "github") {
                target = `${item.name}${index}`;
                save.github(installation(target));
              } else {
                saved += ` ${index}`;
                dispatchSettingsDataChanged(id, (current) => ({
                  ...current,
                  workspace: { ...current.workspace, name: `${current.workspace.name} ${index}` },
                }));
              }
            });
            await act(async () => rerender(page(index + 1)));
            if (index + 1 >= verifyAt)
              expect(screen.getByTestId("verify-setup").textContent).toBe(
                `${saved} github=${target}`,
              );
            if (index + 1 >= repositoryAt)
              expect(screen.getByTestId("repository").textContent).toBe(target);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: f6c14ea8 (#344)
  it("Verify setup shows what every section that affects it last saved, whether that was before or after the island mounts", async () => {
    const sender = fc.constantFrom(
      ...(["agentConfig", "github", "linearSecrets"] as const),
      ...(["repository", "sandbox", "workspaceSecrets"] as const),
    );
    await fc.assert(
      fc.asyncProperty(
        // Every section saves at least once, in any order.
        fc
          .tuple(
            fc.shuffledSubarray(["agentConfig", "github", "repository", "sandbox"] as const, {
              minLength: 4,
            }),
            fc.array(sender, { maxLength: 5 }),
            fc.shuffledSubarray(["linearSecrets", "workspaceSecrets"] as const, { minLength: 1 }),
          )
          .map(([first, more, last]) => [...first, ...more, ...last]),
        fc.nat({ max: 6 }),
        async (senders, verifyAt) => {
          const initialData = freshData();
          const { id } = initialData.workspace;
          const page = (count: number) => (
            <>
              <GithubIntegrationIsland
                canManage
                github={initialData.github}
                initialFeedback={null}
                workspaceId={id}
              />
              <LinearIntegrationIsland initialData={initialData} />
              <RepositoryIntegrationIsland initialData={initialData} />
              <RuntimeIntegrationIsland initialData={initialData} />
              <VercelIntegrationIsland initialData={initialData} />
              <WorkspaceSecretsIntegrationIsland initialData={initialData} />
              {count >= verifyAt ? <VerifySetupIsland initialData={initialData} /> : null}
            </>
          );
          cleanup();
          const { rerender } = render(page(0));
          const expected = savedIn(initialData);
          for (const [index, name] of senders.entries()) {
            const value = 100 + index;
            const secrets = [{ key: `SECRET_${value}` }] as Data["workspaceSecrets"];
            await act(async () => {
              if (name === "agentConfig") {
                save.agentConfig([{ key: "max_retries", value }]);
                expected.agentConfig = value;
              } else if (name === "github") {
                save.github(installation(`org-${value}`));
                expected.github = `org-${value}`;
              } else if (name === "repository") {
                save.repository((current) => ({
                  ...current,
                  workspace: { ...current.workspace, name: `analysed ${value}` },
                }));
                expected.repository = `analysed ${value}`;
              } else if (name === "sandbox") {
                save.sandbox({ ...initialData.sandboxSettings, revision: value });
                expected.sandbox = value;
              } else {
                save[name](secrets);
                expected.secrets = [`SECRET_${value}`];
              }
            });
            await act(async () => rerender(page(index + 1)));
            if (index + 1 >= verifyAt)
              expect(JSON.parse(screen.getByTestId("verify-saved").textContent!)).toEqual(expected);
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});

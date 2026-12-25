// @vitest-environment jsdom

import { cleanup, render as renderDom, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type {
  FactoryOverviewData,
  FactoryOverviewPublishedRelease,
} from "@/features/factories/factory-overview-data";
import { FactoryOverviewView } from "@/features/factories/factory-overview-view";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const activeFactory: FactorySelectionOption = {
  id: "029d7bb8-d497-4ad1-b085-d3264e568faf",
  name: "Core App",
  isDefault: true,
  status: "active",
  canManage: true,
};

const unpublishedData: FactoryOverviewData = {
  release: { kind: "unpublished" },
  hasDraft: false,
  defaultStageNames: ["Plan", "Build"],
  agentsCount: 1,
  scorersCount: 0,
  workflows: {
    total: 1,
    publishedCount: 0,
    hasMore: false,
    blocked: [],
  },
  automations: { total: 0, publishedCount: 0, hasMore: false },
  contextCount: 0,
  memory: { approvedCount: 0, pendingReviewCount: 0 },
  activeGrantsCount: 0,
};

const publishedRelease: FactoryOverviewPublishedRelease = {
  activationNumber: 4,
  digest: "a".repeat(64),
  repositoryName: "acme/core-app",
  sandboxProvider: "e2b",
  agentProvider: "claude-code",
  agentModel: "claude-sonnet-4-5",
  stageNames: ["Plan", "Build", "Verify"],
  pinnedImplementationAgent: true,
  pinnedContextCount: 2,
  pinnedScorersCount: 1,
  pinnedSkillsCount: 1,
  pinnedMcpCount: 1,
  hasExecutionGrant: true,
};

const publishedData: FactoryOverviewData = {
  release: { kind: "published", release: publishedRelease },
  hasDraft: false,
  defaultStageNames: ["Plan", "Build", "Verify"],
  agentsCount: 2,
  scorersCount: 2,
  workflows: {
    total: 3,
    publishedCount: 2,
    hasMore: false,
    blocked: [
      {
        workflowId: "22222222-2222-4222-8222-222222222222",
        displayName: "Dependency upgrades",
        reason: "definition_changed",
      },
    ],
  },
  automations: { total: 2, publishedCount: 1, hasMore: false },
  contextCount: 3,
  memory: { approvedCount: 2, pendingReviewCount: 1 },
  activeGrantsCount: 1,
};

function render(
  data: FactoryOverviewData,
  {
    canManageDefinition = true,
    factory = activeFactory,
  }: { canManageDefinition?: boolean; factory?: FactorySelectionOption } = {},
) {
  return renderToStaticMarkup(
    <FactoryOverviewView
      canManageDefinition={canManageDefinition}
      data={data}
      factory={factory}
      workspaceId="0b1d6c0e-7a52-4c55-9d7e-0f8f3f6b9c01"
      workspaceSlug="tandem"
    />,
  );
}

const runtimePath = `/w/tandem/definition?factory=${activeFactory.id}`;

function primaryButtons(markup: string) {
  return [...markup.matchAll(/class="ui-button-primary[^"]*"[^>]*>([^<]+)</gu)].map(
    ([, label]) => label,
  );
}

function headings(markup: string, level: number) {
  return [...markup.matchAll(new RegExp(`<h${level}[^>]*>(.*?)</h${level}>`, "gu"))].map(
    ([, inner]) => (inner ?? "").replace(/<[^>]+>/gu, ""),
  );
}

afterEach(() => cleanup());

describe("FactoryOverviewView", () => {
  it("titles the page Overview and names the factory in the description", () => {
    const markup = render(publishedData);

    expect(headings(markup, 1)).toEqual(["Overview"]);
    expect(markup).toContain("What is live in Core App, what is set up, and what to do next.");
    expect(markup).not.toContain("Factory overview");
  });

  it("guides operators through the three setup steps when no runtime release is published", () => {
    const markup = render(unpublishedData);

    expect(headings(markup, 2)).toEqual([
      "Set up this factory",
      "Execution",
      "Building blocks",
      "Environment",
    ]);
    expect(headings(markup, 3)).toEqual([
      "Step 1: Configure the runtime",
      "Step 2: Test and publish",
      "Step 3: Start a session",
    ]);
    expect(markup).toContain("Not published");
    expect(markup).toContain("Stages start as Plan → Build.");
    expect(markup).toContain("Needs a saved draft.");
    expect(markup).toContain("Needs a published release.");
    expect(primaryButtons(markup)).toEqual(["Configure runtime"]);
    expect(markup).toContain(`href="${runtimePath}"`);
    expect(markup).not.toContain("Live release");
    expect(markup).not.toContain("New session</a>");
    expect(markup).toContain(
      "1 custom workflow, not published yet. Until the first release, sessions run the default stages, Plan → Build.",
    );
    expect(markup).toContain("None yet, so sessions start manually.");
  });

  it("says when the default stages could not be loaded before the first release", () => {
    const failed = { ...unpublishedData, defaultStageNames: null };
    expect(render(failed)).toContain(
      "Until the first release, sessions run the default stages, which couldn’t be loaded.",
    );
    expect(
      render({
        ...failed,
        workflows: { blocked: [], hasMore: false, publishedCount: 0, total: 0 },
      }),
    ).toContain("Sessions will run the default stages, which couldn’t be loaded.");
    expect(render({ ...unpublishedData, defaultStageNames: [] })).not.toContain(
      "couldn’t be loaded",
    );
  });

  it("moves the one primary button to Test and publish once a draft is saved", () => {
    const markup = render({ ...unpublishedData, hasDraft: true });

    expect(markup).toContain("Draft saved");
    expect(markup).not.toContain("Needs a saved draft.");
    expect(primaryButtons(markup)).toEqual(["Test and publish"]);
    expect(markup).toContain(`href="${runtimePath}#candidate-tests"`);
    expect(markup).toContain("A draft is saved; nothing is published yet.");
  });

  it("offers a neutral link when it could not check for a saved draft", () => {
    const markup = render({ ...unpublishedData, hasDraft: null });

    expect(primaryButtons(markup)).toEqual([]);
    expect(markup).toContain("Couldn’t check for a saved draft.");
    expect(markup).toContain(`class="ui-button shrink-0" href="${runtimePath}"`);
    expect(markup).toContain("Open Runtime &amp; Releases");
    expect(markup).not.toContain("Configure runtime</a>");
    expect(markup).not.toContain("Draft saved");
    expect(markup).not.toContain("No draft saved");

    const live = render({ ...publishedData, hasDraft: null });
    expect(live).toContain("Release #4 is live. Couldn’t check for a saved draft.");
    expect(live).not.toContain("A saved draft is waiting.");
  });

  it("summarizes the live release with New session as the one primary action", () => {
    const markup = render(publishedData);

    expect(markup).not.toContain("Set up this factory");
    expect(headings(markup, 2)).toEqual([
      "Live release",
      "Execution",
      "Building blocks",
      "Environment",
    ]);
    expect(markup).toContain("Release #4");
    expect(markup).toContain(">Live<");
    expect(primaryButtons(markup)).toEqual(["New session"]);
    expect(markup).toContain(`href="/w/tandem/sessions?factory=${activeFactory.id}&amp;create=1"`);
    expect(markup).toContain(`href="${runtimePath}#definition-field-stages"`);
    expect(markup).toContain("Edit stages");
    expect(markup).toContain("acme/core-app");
    expect(markup).toContain("E2B");
    expect(markup).toContain("Claude Code · claude-sonnet-4-5");
    expect(markup).toContain("Plan → Build → Verify");
    expect(markup).toContain("Service credential");
    expect(markup).toContain("1 skill · 1 MCP tool");
    expect(markup).toContain("The default stages plus 3 custom workflows: 2 published, 1 draft.");
    expect(markup).toContain("1 published automation and 1 draft.");
    expect(markup).not.toContain("1 active rule");
    expect(markup).toContain("2 agents. The live release pins a custom agent.");
    expect(markup).toContain("3 sources. The live release pins 2.");
    expect(markup).toContain("2 approved notes.");
    expect(markup).toContain("1 awaiting review");
    expect(markup).toContain("2 scorers. The live release pins 1.");
    expect(markup).toContain("Release #4 is live.");
    expect(markup).toContain("1 active execution grant.");
    expect(markup).not.toContain("A saved draft is waiting.");
  });

  it("only says what sessions run when the release state supports it", () => {
    const empty = { total: 0, publishedCount: 0, hasMore: false, blocked: [] };
    const unavailable = render({
      ...publishedData,
      release: { kind: "unavailable" },
      defaultStageNames: [],
      workflows: empty,
      activeGrantsCount: 0,
    });
    expect(unavailable).toContain("No custom workflows yet.");
    expect(unavailable).not.toContain("Sessions run the default stages");
    expect(unavailable).toContain("Who sessions run as. No active execution grants.");
    expect(unavailable).not.toContain("the person who starts them");

    const live = render({ ...publishedData, workflows: empty });
    expect(live).toContain(
      "Sessions run the default stages, Plan → Build → Verify. No custom workflows yet.",
    );
  });

  it("takes who sessions run as from the live release, not the active grant count", () => {
    const pinned = render({ ...publishedData, activeGrantsCount: 0 });
    expect(pinned).toContain("No active execution grants. The live release pins a grant.");
    expect(pinned).not.toContain("the person who starts them");

    const unpinned = render({
      ...publishedData,
      release: {
        kind: "published",
        release: { ...publishedRelease, hasExecutionGrant: false },
      },
      activeGrantsCount: 0,
    });
    expect(unpinned).toContain(
      "No execution grants yet, so sessions run as the person who starts them.",
    );
  });

  it("does not say no automation is published when only the first page was read", () => {
    const markup = render({
      ...publishedData,
      automations: { total: 50, publishedCount: 0, hasMore: true },
    });

    expect(markup).toContain(
      "At least 50 draft automations. Open Automations to see which are published.",
    );
    expect(markup).not.toContain("None published");
  });

  it("shows context documents the live release still pins after their sources are removed", () => {
    const markup = render({ ...publishedData, contextCount: 0 });

    expect(markup).toContain("No active sources. The live release still pins 2.");
    expect(markup).not.toContain("No sources yet.");
  });

  it("explains which published workflow can no longer start sessions and links to it", () => {
    const markup = render(publishedData);

    expect(markup).toContain(
      `href="/w/tandem/workflows/22222222-2222-4222-8222-222222222222?factory=${activeFactory.id}"`,
    );
    expect(markup).toContain(
      "can’t start sessions because the factory definition changed. Publish it again.",
    );
    expect(markup).toContain("1 can’t start sessions");
  });

  it("says when a saved draft is waiting on top of the live release", () => {
    const markup = render({ ...publishedData, hasDraft: true });

    expect(markup).toContain("A saved draft is waiting.");
    expect(markup).toContain("Review it in Runtime &amp; Releases");
    expect(markup).toContain("Release #4 is live. A saved draft is waiting.");
    expect(primaryButtons(markup)).toEqual(["New session"]);
  });

  it("lists the rows in sub-navigation order, each linking to its tab for this factory", () => {
    renderDom(
      <FactoryOverviewView
        canManageDefinition={true}
        data={publishedData}
        factory={activeFactory}
        workspaceId="0b1d6c0e-7a52-4c55-9d7e-0f8f3f6b9c01"
        workspaceSlug="tandem"
      />,
    );
    const rowLinks = (section: string, names: string[]) =>
      names.map((name) => {
        const link = within(screen.getByRole("region", { name: section })).getByRole("link", {
          name,
        });
        return [name, link.getAttribute("href")];
      });

    expect([
      ...rowLinks("Execution", ["Workflows", "Automations", "Connectors"]),
      ...rowLinks("Building blocks", ["Agents", "Context", "Memory", "Scorers"]),
      ...rowLinks("Environment", ["Runtime & Releases", "Policies", "Access"]),
    ]).toEqual([
      ["Workflows", `/w/tandem/workflows?factory=${activeFactory.id}`],
      ["Automations", `/w/tandem/automations?factory=${activeFactory.id}`],
      ["Connectors", `/w/tandem/connectors?factory=${activeFactory.id}`],
      ["Agents", `/w/tandem/agents?factory=${activeFactory.id}`],
      ["Context", `/w/tandem/context?factory=${activeFactory.id}`],
      ["Memory", `/w/tandem/memory?factory=${activeFactory.id}`],
      ["Scorers", `/w/tandem/scorers?factory=${activeFactory.id}`],
      ["Runtime & Releases", runtimePath],
      ["Policies", `/w/tandem/policies?factory=${activeFactory.id}`],
      ["Access", `/w/tandem/governance?factory=${activeFactory.id}`],
    ]);
    // Every link in the three sections is a row link, in that order, except the
    // workflow named on the Workflows row.
    const sectionLinks = ["Execution", "Building blocks", "Environment"].flatMap((section) =>
      within(screen.getByRole("region", { name: section }))
        .getAllByRole("link")
        .map((link) => link.textContent),
    );
    expect(sectionLinks).toEqual([
      "Workflows",
      "Dependency upgrades",
      "Automations",
      "Connectors",
      "Agents",
      "Context",
      "Memory",
      "Scorers",
      "Runtime & Releases",
      "Policies",
      "Access",
    ]);

    const workflowLink = within(screen.getByRole("region", { name: "Execution" })).getByRole(
      "link",
      { name: "Workflows" },
    );
    expect(workflowLink.className).not.toMatch(/\bunderline\b/);
    expect(workflowLink).toHaveClass("hover:text-accent");
  });

  it("keeps a row's plain text under its link and lifts only links inside the text", () => {
    renderDom(
      <FactoryOverviewView
        canManageDefinition={true}
        data={publishedData}
        factory={activeFactory}
        workspaceId="0b1d6c0e-7a52-4c55-9d7e-0f8f3f6b9c01"
        workspaceSlug="tandem"
      />,
    );
    const execution = within(screen.getByRole("region", { name: "Execution" }));

    expect(execution.getByRole("link", { name: "Dependency upgrades" })).toHaveClass("relative");
    expect(
      execution.getByText("The default stages plus 3 custom workflows: 2 published, 1 draft."),
    ).not.toHaveClass("relative");
  });

  it("renders unavailable release, workflow, and automation states instead of empty or setup states", () => {
    const markup = render({
      ...unpublishedData,
      release: { kind: "unavailable" },
      defaultStageNames: [],
      workflows: null,
      automations: null,
    });

    expect(markup).not.toContain("Set up this factory");
    expect(markup).not.toContain("Not published");
    expect(markup).not.toContain("No custom workflows yet.");
    expect(markup).not.toContain("sessions start manually");
    expect(markup).toContain("Live release");
    expect(markup).toContain("Status unavailable");
    expect(markup).toContain("Couldn’t load or verify the live release for this factory.");
    expect(markup).toContain("Open Runtime &amp; Releases");
    expect(primaryButtons(markup)).toEqual([]);
    expect(markup).toContain("Couldn’t load custom workflows. Open Workflows to try again.");
    expect(markup).toContain("Couldn’t load automations. Open Automations to try again.");
    expect(markup).toContain("Couldn’t load the live release.");
  });

  it("respects read-only membership without exposing manager-only links", () => {
    const readerFactory: FactorySelectionOption = { ...activeFactory, canManage: false };
    const markup = render(
      {
        ...unpublishedData,
        workflows: null,
        automations: null,
        contextCount: null,
        memory: null,
        activeGrantsCount: null,
      },
      { canManageDefinition: false, factory: readerFactory },
    );

    expect(markup).toContain("Waiting on a workspace owner or admin.");
    expect(primaryButtons(markup)).toEqual([]);
    expect(headings(markup, 2)).toEqual(["Set up this factory", "Building blocks"]);
    expect(markup).toContain(
      "Workflows, automations, connectors, context, memory and access are managed by factory managers.",
    );
    expect(markup).toContain(`/w/tandem/agents?factory=${activeFactory.id}`);
    expect(markup).toContain(`/w/tandem/scorers?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/workflows?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/context?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/memory?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/governance?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/connectors?factory=${activeFactory.id}`);
    expect(markup).not.toContain("/w/tandem/definition");
    expect(markup).not.toContain("Edit stages");
  });

  it("shows the same rows as the sub-navigation for someone who manages another factory", () => {
    const readerFactory: FactorySelectionOption = { ...activeFactory, canManage: false };
    const managedFactory: FactorySelectionOption = {
      ...activeFactory,
      id: "11111111-2222-4333-8444-555555555555",
      name: "Docs",
      isDefault: false,
      canManage: true,
    };
    const markup = renderToStaticMarkup(
      <FactoryOverviewView
        canManageDefinition={false}
        data={{
          ...publishedData,
          workflows: null,
          automations: null,
          contextCount: null,
          memory: null,
          activeGrantsCount: null,
        }}
        factories={[readerFactory, managedFactory]}
        factory={readerFactory}
        workspaceId="0b1d6c0e-7a52-4c55-9d7e-0f8f3f6b9c01"
        workspaceSlug="tandem"
      />,
    );

    expect(headings(markup, 2)).toEqual([
      "Live release",
      "Execution",
      "Building blocks",
      "Environment",
    ]);
    expect(markup).toContain(`/w/tandem/workflows?factory=${activeFactory.id}`);
    expect(markup).not.toContain(managedFactory.id);
    expect(markup.match(/Needs factory manager access to this factory\./gu)).toHaveLength(6);
    expect(markup).not.toContain("Couldn’t load");
    expect(markup).not.toContain("are managed by factory managers");
  });

  it("gives members New session but no Edit stages link once a release is live", () => {
    const readerFactory: FactorySelectionOption = { ...activeFactory, canManage: false };
    const markup = render(
      {
        ...publishedData,
        workflows: null,
        automations: null,
        contextCount: null,
        memory: null,
        activeGrantsCount: null,
      },
      { canManageDefinition: false, factory: readerFactory },
    );

    expect(primaryButtons(markup)).toEqual(["New session"]);
    expect(markup).not.toContain("Edit stages");
    expect(markup).not.toContain("/w/tandem/definition");
    expect(headings(markup, 2)).toEqual(["Live release", "Building blocks"]);
  });

  it("collapses each group to one summary line on phones and leads with what needs attention", () => {
    const markup = render(publishedData);
    const summaries = [...markup.matchAll(/<summary[^>]*>(.*?)<\/summary>/gu)].map(([, inner]) =>
      (inner ?? "").replace(/<[^>]+>/gu, "|").replace(/\|+/gu, "|"),
    );

    expect(summaries).toEqual([
      "|Release details|Plan → Build → Verify · acme/core-app|",
      "|Execution|1 workflow can’t start sessions · 3 custom workflows · 1 published automation|",
      "|Building blocks|1 memory note awaiting review · 2 agents · 3 context sources · 2 approved notes · 2 scorers|",
      "|Environment|Release #4 live · 1 execution grant|",
    ]);
    // Desktop hides the summaries and writes every group out.
    expect(markup).toContain("supports-[selector(::details-content)]:sm:hidden");
    expect(markup).toContain("sm:details-content:[content-visibility:visible]");
    expect(markup).not.toMatch(/<details[^>]* open/u);
  });

  it("puts the factory status and the current step first on phones while unpublished", () => {
    const markup = render(unpublishedData);

    expect(markup).toContain(
      "Sessions can’t start until this factory publishes its first runtime release.",
    );
    expect(markup).toMatch(/>Core App<\/p>/u);
    expect(markup).toContain("Step 1 of 3");
    expect(markup).toContain("Everything further down is optional and can wait.");
    expect(markup.match(/aria-current="step"/gu)).toHaveLength(1);
    // Later steps are one line on phones, with why they cannot start yet.
    expect(markup).toContain(">Needs a saved draft</p>");
    expect(markup).toContain(">Needs a published release</p>");
    expect(markup).toContain("1 custom workflow · sessions start manually");
    expect(markup).toContain("No draft saved · no execution grants");

    const drafted = render({ ...unpublishedData, hasDraft: true });
    expect(drafted).toContain("Step 2 of 3");
    expect(drafted).not.toContain(">Needs a saved draft</p>");
    expect(drafted).toContain("Draft saved, not published");
  });

  it("summarizes groups without access in its own words, not the row copy", () => {
    const readerFactory: FactorySelectionOption = { ...activeFactory, canManage: false };
    const managedFactory: FactorySelectionOption = {
      ...activeFactory,
      id: "11111111-2222-4333-8444-555555555555",
      canManage: true,
    };
    const markup = renderToStaticMarkup(
      <FactoryOverviewView
        canManageDefinition={false}
        data={publishedData}
        factories={[readerFactory, managedFactory]}
        factory={readerFactory}
        workspaceId="0b1d6c0e-7a52-4c55-9d7e-0f8f3f6b9c01"
        workspaceSlug="tandem"
      />,
    );

    // Execution: every row needs manager access, so the summary says it once.
    expect(markup).toContain(">Needs manager access</span>");
  });
});

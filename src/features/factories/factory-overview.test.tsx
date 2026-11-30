import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { FactoryOverviewData } from "@/features/factories/factory-overview-data";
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
    items: [
      {
        workflowId: "11111111-1111-4111-8111-111111111111",
        displayName: "Product delivery workflow",
        publishedNumber: null,
        intake: null,
      },
    ],
  },
  automations: { total: 0, publishedCount: 0, hasMore: false },
  contextCount: 0,
  memory: { approvedCount: 0, pendingReviewCount: 0 },
  activeGrantsCount: 0,
};

const publishedData: FactoryOverviewData = {
  release: {
    kind: "published",
    release: {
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
    },
  },
  hasDraft: false,
  defaultStageNames: ["Plan", "Build", "Verify"],
  agentsCount: 2,
  scorersCount: 2,
  workflows: {
    total: 1,
    publishedCount: 1,
    hasMore: false,
    items: [
      {
        workflowId: "11111111-1111-4111-8111-111111111111",
        displayName: "Product delivery workflow",
        publishedNumber: 1,
        intake: "eligible",
      },
    ],
  },
  automations: { total: 2, publishedCount: 1, hasMore: false },
  contextCount: 3,
  memory: { approvedCount: 2, pendingReviewCount: 1 },
  activeGrantsCount: 1,
};

describe("FactoryOverviewView", () => {
  it("guides operators through Day-1 setup when no runtime release is published", () => {
    const markup = renderToStaticMarkup(
      <FactoryOverviewView
        canManageDefinition={true}
        data={unpublishedData}
        factory={activeFactory}
        workspaceSlug="tandem"
      />,
    );

    expect(markup).toContain("Getting started");
    expect(markup).toContain("Configure &amp; publish runtime");
    expect(markup).toContain(`/w/tandem/settings/factory-definition?factory=${activeFactory.id}`);
    expect(markup).toContain("Plan → Build");
    expect(markup).toContain("Product delivery workflow");
    expect(markup).toContain("How a session runs here");
    expect(markup).toContain("1. Trigger");
    expect(markup).toContain("2. Execution flow");
    expect(markup).toContain("3. Building blocks");
    expect(markup).toContain("4. Foundation");
  });

  it("summarizes the published release, workflows, and building blocks without setup alert", () => {
    const markup = renderToStaticMarkup(
      <FactoryOverviewView
        canManageDefinition={true}
        data={publishedData}
        factory={activeFactory}
        workspaceSlug="tandem"
      />,
    );

    expect(markup).not.toContain("Getting started");
    expect(markup).toContain("Release #4");
    expect(markup).toContain("acme/core-app");
    expect(markup).toContain("E2B");
    expect(markup).toContain("Claude Code · claude-sonnet-4-5");
    expect(markup).toContain("Plan → Build → Verify");
    expect(markup).toContain("Published v1");
    expect(markup).toContain("2 approved · 1 awaiting review");
    expect(markup).toContain("1 published rule");
    expect(markup).not.toContain("1 active rule");
    expect(markup).toContain("1 active grant");
  });

  it("renders unavailable release, workflow, and automation states instead of empty or setup states", () => {
    const markup = renderToStaticMarkup(
      <FactoryOverviewView
        canManageDefinition={true}
        data={{
          ...unpublishedData,
          release: { kind: "unavailable" },
          defaultStageNames: [],
          workflows: null,
          automations: null,
        }}
        factory={activeFactory}
        workspaceSlug="tandem"
      />,
    );

    expect(markup).not.toContain("Getting started");
    expect(markup).not.toContain("Not published");
    expect(markup).not.toContain("No custom workflows yet.");
    expect(markup).not.toContain("Manual launch");
    expect(markup).toContain("Release status unavailable");
    expect(markup).toContain("Inspect Runtime &amp; Releases");
    expect(markup).toContain("Status unavailable");
    expect(markup).toContain("Workflow status unavailable");
    expect(markup).toContain("Automations unavailable");
    expect(markup).toContain(
      "Couldn’t load custom workflows. Open Workflows or refresh this page to try again.",
    );
  });

  it("respects read-only membership without exposing manager-only links", () => {
    const readerFactory: FactorySelectionOption = { ...activeFactory, canManage: false };
    const markup = renderToStaticMarkup(
      <FactoryOverviewView
        canManageDefinition={false}
        data={{
          ...unpublishedData,
          workflows: null,
          automations: null,
          contextCount: null,
          memory: null,
          activeGrantsCount: null,
        }}
        factory={readerFactory}
        workspaceSlug="tandem"
      />,
    );

    expect(markup).toContain(
      "Ask a workspace owner or admin to publish one in Runtime &amp; Releases.",
    );
    expect(markup).toContain("Custom workflows require factory manager access.");
    expect(markup).toContain(`/w/tandem/agents?factory=${activeFactory.id}`);
    expect(markup).toContain(`/w/tandem/scorers?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/workflows?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/context?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/memory?factory=${activeFactory.id}`);
    expect(markup).not.toContain(`/w/tandem/governance?factory=${activeFactory.id}`);
    expect(markup).not.toContain(
      `/w/tandem/settings/factory-definition?factory=${activeFactory.id}`,
    );
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FactoryLinearStageRoutingControls } from "@/features/settings/factory-linear-stage-routing";
import {
  LinearRoutingControls,
  LinearStatusMappingsEditor,
  splitStatuses,
  validateLinearRoutingDraftStages,
} from "@/features/settings/linear-routing-editor";
import { DEFAULT_LINEAR_ROUTING_CONFIG } from "@/lib/linear-routing/contracts";

const stages = [
  {
    anyoneCanApprove: false,
    approverMemberIds: [],
    description: "Build",
    id: "stage-build",
    name: "Build",
    pipelineId: "pipeline-1",
    position: 1,
    promptTemplateMd: "",
    slug: "build",
  },
  {
    anyoneCanApprove: false,
    approverMemberIds: [],
    description: "Land",
    id: "stage-land",
    name: "Land",
    pipelineId: "pipeline-1",
    position: 2,
    promptTemplateMd: "",
    slug: "land",
  },
];

describe("Linear routing editor", () => {
  it("splits status mappings from comma and newline separated input", () => {
    expect(splitStatuses("Todo, In Progress\nIn Review")).toEqual([
      "Todo",
      "In Progress",
      "In Review",
    ]);
  });

  it("requires routing stage slugs to exist in the current default pipeline", () => {
    expect(
      validateLinearRoutingDraftStages(
        {
          landStageSlug: "ship",
          reworkStageSlug: "build",
        },
        stages.map((stage) => stage.slug),
      ),
    ).toBe("Stage for automated landing must match a current default pipeline stage.");
    expect(
      validateLinearRoutingDraftStages(
        {
          landStageSlug: "land",
          reworkStageSlug: "build",
        },
        stages.map((stage) => stage.slug),
      ),
    ).toBeNull();
    expect(
      validateLinearRoutingDraftStages(
        {
          landStageSlug: "",
          reworkStageSlug: "build",
        },
        stages.map((stage) => stage.slug),
      ),
    ).toBeNull();
  });

  it("smoke-renders the Settings routing editor after extraction", () => {
    const html = renderToStaticMarkup(
      createElement(LinearRoutingControls, {
        canManage: true,
        routing: DEFAULT_LINEAR_ROUTING_CONFIG,
        stages,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Rework stage");
    expect(html).toContain("Stage for automated landing");
    expect(html).toContain("Status mappings");
    expect(html).toContain("Stage routing");
    expect(html).toContain("Linear status names");
    expect(html).toContain("Wallie action");
    expect(html).toContain("→");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain("Restart at Build");
    expect(html).toContain("Pause for manual merge");
    expect(html).toContain("Archive session");
    expect(html).toContain("Manual merge (no agent stage)");
    expect(html).toContain("Save routing");
    expect(html).toContain("build");
  });

  it("preserves unmatched saved stage slugs in the selector display", () => {
    const html = renderToStaticMarkup(
      createElement(LinearRoutingControls, {
        canManage: true,
        routing: {
          ...DEFAULT_LINEAR_ROUTING_CONFIG,
          reworkStageSlug: "renamed-stage",
        },
        stages,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain('data-value="renamed-stage"');
    expect(html).not.toContain(">renamed-stage</span>");
    expect(html).toContain("Saved stage unavailable");
    expect(html).toContain("Choose a stage from the current pipeline before saving.");
  });

  it("shows configured automated landing behavior", () => {
    const html = renderToStaticMarkup(
      createElement(LinearRoutingControls, {
        canManage: true,
        routing: { ...DEFAULT_LINEAR_ROUTING_CONFIG, landStageSlug: "land" },
        stages,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Route to Land");
  });

  it("keeps workspace status mappings free of factory stage choices in Settings", () => {
    const html = renderToStaticMarkup(
      createElement(LinearStatusMappingsEditor, {
        canManage: true,
        routing: { ...DEFAULT_LINEAR_ROUTING_CONFIG, landStageSlug: "land" },
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Status mappings");
    expect(html).toContain("Restart at the factory&#x27;s rework stage");
    expect(html).toContain("Factory landing stage, or pause for manual merge");
    expect(html).toContain("Save status mappings");
    expect(html).not.toContain("Rework stage");
    expect(html).not.toContain("Stage for automated landing");
  });
});

describe("Factory Linear stage routing", () => {
  const view = {
    canManage: true,
    revisionId: null,
    routing: {
      landStageId: null,
      landStageSlug: null,
      reworkStageId: "stage-fix",
      reworkStageSlug: "old-fix-label",
    },
    stages: [
      { id: "stage-triage", name: "Triage", slug: "triage" },
      { id: "stage-fix", name: "Fix", slug: "fix" },
    ],
  };

  it("names the selected factory and resolves saved targets by stable stage id", () => {
    const html = renderToStaticMarkup(
      createElement(FactoryLinearStageRoutingControls, {
        factoryId: "factory-b",
        factoryName: "Routing B",
        view,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Applies to sessions in");
    expect(html).toContain("Routing B");
    expect(html).toContain("Rework stage");
    expect(html).toContain("Stage for automated landing");
    expect(html).toContain("Manual merge (no agent stage)");
    expect(html).toContain('data-value="fix"');
    expect(html).not.toContain("Saved stage unavailable");
    expect(html).toContain("Save stage routing");
  });

  it("is read-only for people who cannot manage the factory", () => {
    const html = renderToStaticMarkup(
      createElement(FactoryLinearStageRoutingControls, {
        factoryId: "factory-b",
        factoryName: "Routing B",
        view: { ...view, canManage: false },
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).not.toContain("Save stage routing");
    expect(html).toContain("A factory manager can change this factory’s stage routing.");
  });
});

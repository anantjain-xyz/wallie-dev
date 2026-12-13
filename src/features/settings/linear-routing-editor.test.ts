import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FactoryLinearStageRoutingControls } from "@/features/settings/factory-linear-stage-routing";
import {
  LinearStatusMappingsEditor,
  splitStatuses,
} from "@/features/settings/linear-routing-editor";
import { DEFAULT_LINEAR_ROUTING_CONFIG } from "@/lib/linear-routing/contracts";

describe("Linear status mappings editor", () => {
  it("splits status mappings from comma and newline separated input", () => {
    expect(splitStatuses("Todo, In Progress\nIn Review")).toEqual([
      "Todo",
      "In Progress",
      "In Review",
    ]);
  });

  it("keeps workspace status mappings free of factory stage choices", () => {
    const html = renderToStaticMarkup(
      createElement(LinearStatusMappingsEditor, {
        canManage: true,
        routing: { ...DEFAULT_LINEAR_ROUTING_CONFIG, landStageSlug: "land" },
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Status mappings");
    expect(html).toContain("Linear status names");
    expect(html).toContain("Wallie action");
    expect(html).toContain("Ignore");
    expect(html).toContain("Start current stage");
    expect(html).toContain("Restart at the factory&#x27;s rework stage");
    expect(html).toContain("Factory landing stage, or pause for manual merge");
    expect(html).toContain("Factory landing stage, or archive session");
    expect(html).toContain("Save status mappings");
    expect(html).not.toContain("Stage routing");
    expect(html).not.toContain("Rework stage");
    expect(html).not.toContain("Stage for automated landing");
    expect(html).not.toContain('role="combobox"');
  });

  it("is read-only without a save action for people who cannot manage the workspace", () => {
    const html = renderToStaticMarkup(
      createElement(LinearStatusMappingsEditor, {
        canManage: false,
        routing: DEFAULT_LINEAR_ROUTING_CONFIG,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("disabled");
    expect(html).not.toContain("Save status mappings");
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

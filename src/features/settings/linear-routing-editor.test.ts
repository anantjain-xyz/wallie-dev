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
    expect(html).toContain("Start current stage");
    expect(html).toContain("Restart at the factory&#x27;s rework stage");
    expect(html).toContain("Factory landing stage, or pause for manual merge");
    expect(html).toContain("Factory landing stage, or archive session");
    expect(html).toContain("Save status mappings");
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

describe("Linear statuses without a mapped name", () => {
  const render = (
    observedStatuses: Array<{ mappedNames: string[]; name: string | null }>,
    canManage = true,
  ) =>
    renderToStaticMarkup(
      createElement(LinearStatusMappingsEditor, {
        canManage,
        observedStatuses,
        routing: DEFAULT_LINEAR_ROUTING_CONFIG,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

  it("names the statuses that do nothing and the ones that follow an earlier name", () => {
    const html = render([
      { mappedNames: ["Done"], name: "Shipped" },
      { mappedNames: [], name: "Triage" },
      { mappedNames: [], name: "Triage" },
      { mappedNames: ["Todo"], name: "Todo" },
    ]);
    expect(html).toContain("Linear statuses with no action here: “Triage”. Wallie");
    expect(html).toContain("Renamed in Linear: “Shipped” still counts as Done.");
    expect(html).not.toContain("“Todo”");
  });

  it("says nothing when every seen status has an action", () => {
    const html = render([
      { mappedNames: ["Todo"], name: "Todo" },
      { mappedNames: ["Canceled"], name: null },
    ]);
    expect(html).not.toContain("no action here");
    expect(html).not.toContain("Renamed in Linear");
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

  it("names the factory and is read-only for people who cannot manage it", () => {
    const html = renderToStaticMarkup(
      createElement(FactoryLinearStageRoutingControls, {
        factoryId: "factory-b",
        factoryName: "Routing B",
        view: { ...view, canManage: false },
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Applies to sessions in");
    expect(html).toContain("Routing B");
    expect(html).not.toContain("Save stage routing");
    expect(html).toContain("A factory manager can change this factory’s stage routing.");
  });

  it("says that Rework does nothing while its saved stage is not in the pipeline", () => {
    const render = (reworkStageSlug: string) =>
      renderToStaticMarkup(
        createElement(FactoryLinearStageRoutingControls, {
          factoryId: "factory-b",
          factoryName: "Routing B",
          view: { ...view, routing: { ...view.routing, reworkStageId: null, reworkStageSlug } },
          workspaceId: "00000000-0000-4000-8000-000000000001",
        }),
      );
    expect(render("build")).toContain("so Linear Rework does nothing.");
    expect(render("fix")).not.toContain("does nothing");
  });
});

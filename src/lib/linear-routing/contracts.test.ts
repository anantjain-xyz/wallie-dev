import { describe, expect, it } from "vitest";

import {
  DEFAULT_LINEAR_ROUTING_CONFIG,
  classifyLinearStatus,
  linearStatusRoutingName,
} from "@/lib/linear-routing/contracts";

describe("linear routing contracts", () => {
  it("classifies the default Symphony-style statuses", () => {
    expect(classifyLinearStatus("Backlog").action).toBe("ignore");
    expect(classifyLinearStatus("Todo").action).toBe("start_or_continue");
    expect(classifyLinearStatus("In Progress").action).toBe("start_or_continue");
    expect(classifyLinearStatus("In Review").action).toBe("pause");
    expect(classifyLinearStatus("Rework")).toMatchObject({
      action: "rework",
      stageSlug: "build",
    });
    expect(classifyLinearStatus("Canceled").action).toBe("archive");
    expect(classifyLinearStatus("Cancelled").action).toBe("archive");
    expect(classifyLinearStatus("Duplicate").action).toBe("archive");
  });

  it("supports custom status names and stage targets", () => {
    const config = {
      ...DEFAULT_LINEAR_ROUTING_CONFIG,
      landStageSlug: "ship",
      reworkStageSlug: "build",
      statusMappings: {
        ...DEFAULT_LINEAR_ROUTING_CONFIG.statusMappings,
        done: ["Ready to Close"],
        merging: ["Ready to Ship"],
        rework: ["Needs Work"],
      },
    };

    expect(classifyLinearStatus("ready to ship", config)).toMatchObject({
      action: "land",
      stageSlug: "ship",
    });
    expect(classifyLinearStatus("Needs   Work", config)).toMatchObject({
      action: "rework",
      stageSlug: "build",
    });
    expect(classifyLinearStatus("Ready to Close", config)).toMatchObject({
      action: "land",
      route: "done",
      stageSlug: "ship",
    });
  });

  it("uses manual merge semantics when no land stage is configured", () => {
    expect(classifyLinearStatus("Merging")).toEqual({
      action: "pause",
      route: "merging",
      statusName: "Merging",
    });
    expect(classifyLinearStatus("Done")).toEqual({
      action: "archive",
      route: "done",
      statusName: "Done",
    });
  });

  it("returns unmapped for unknown statuses", () => {
    expect(classifyLinearStatus("Triage")).toEqual({
      action: "unmapped",
      route: null,
      statusName: "Triage",
    });
  });
});

describe("linearStatusRoutingName", () => {
  const { statusMappings } = DEFAULT_LINEAR_ROUTING_CONFIG;
  const withMappings = (change: Partial<typeof statusMappings>) => ({
    ...DEFAULT_LINEAR_ROUTING_CONFIG,
    statusMappings: { ...statusMappings, ...change },
  });

  it.each([
    ["follows the earlier name of a renamed status", "Shipped", ["Done"], {}, "Done"],
    ["prefers a current name that is mapped", "Todo", ["Done"], {}, "Todo"],
    ["stops when someone unmaps the earlier name", "Shipped", ["Done"], { done: ["Live"] }, null],
    [
      "follows the earlier name to its new action",
      "Shipped",
      ["Done"],
      {
        done: ["Live"],
        backlog: ["Done"],
      },
      "Done",
    ],
    ["accepts several names with one action", "Dropped", ["Canceled", "Duplicate"], {}, "Canceled"],
    [
      "stops when several names no longer agree",
      "Dropped",
      ["Canceled", "Duplicate"],
      {
        canceled: ["Canceled"],
      },
      null,
    ],
    ["leaves a status that never matched alone", "Triage", [], {}, null],
  ] as const)("%s", (_case, name, mappedNames, change, expected) => {
    const config = withMappings(change as Partial<typeof statusMappings>);
    expect(linearStatusRoutingName(name, [...mappedNames], config)).toBe(expected ?? name);
  });
});

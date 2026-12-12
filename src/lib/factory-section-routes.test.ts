import { describe, expect, it } from "vitest";

import {
  factoryDeliveryPolicyPath,
  factoryLinearStageRoutingPath,
  factoryPoliciesSectionPath,
  factoryRunRetentionPath,
} from "@/lib/factory-section-routes";

describe("per-factory section links", () => {
  it("links to one factory's Linear stage routing on its Connectors page", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    expect(factoryLinearStageRoutingPath("northwind-labs", factory)).toBe(
      `/w/northwind-labs/connectors?factory=${factory}#linear-stage-routing`,
    );
  });

  it("links to each section of one factory's Policies page", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    const policies = `/w/northwind-labs/policies?factory=${factory}`;
    expect(factoryRunRetentionPath("northwind-labs", factory)).toBe(`${policies}#run-retention`);
    expect(factoryDeliveryPolicyPath("northwind-labs", factory)).toBe(
      `${policies}#delivery-policy`,
    );
    expect(factoryPoliciesSectionPath("northwind-labs", factory, "execution-policy")).toBe(
      `${policies}#execution-policy`,
    );
    expect(factoryPoliciesSectionPath("northwind-labs", factory, "review-ready-hold")).toBe(
      `${policies}#review-ready-hold`,
    );
  });
});

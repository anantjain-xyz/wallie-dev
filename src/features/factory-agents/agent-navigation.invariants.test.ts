import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

import { resolveAgentFactory } from "./agent-navigation";

const factoryLists = fc
  .uniqueArray(fc.uuid(), { minLength: 0, maxLength: 4 })
  .chain((ids) =>
    fc.record({
      ids: fc.constant(ids),
      // In every second list the default factory is one the viewer cannot see.
      defaultIndex: fc.oneof(fc.constant(-1), fc.nat({ max: Math.max(0, ids.length - 1) })),
      statuses: fc.array(fc.constantFrom("active" as const, "archived" as const), {
        minLength: ids.length,
        maxLength: ids.length,
      }),
    }),
  )
  .map(({ ids, defaultIndex, statuses }) =>
    ids.map(
      (id, index): FactorySelectionOption => ({
        id,
        name: `Factory ${index}`,
        isDefault: index === defaultIndex,
        status: statuses[index],
      }),
    ),
  );

describe("the factory an Agents page opens", () => {
  // Fix: b314dfbd (#820)
  it("without a factory in the URL is the visible default, else the only visible one, else a choice", () => {
    fc.assert(
      fc.property(factoryLists, fc.constantFrom(undefined, "all"), (factories, requested) => {
        const usable = factories.find(({ isDefault }) => isDefault) ?? factories[0];
        const opens = factories.some(({ isDefault }) => isDefault) || factories.length === 1;
        expect(resolveAgentFactory(factories, requested)).toEqual(
          opens
            ? { kind: "factory", factory: usable }
            : { kind: factories.length ? "choose" : "unavailable" },
        );
      }),
    );
  });
});

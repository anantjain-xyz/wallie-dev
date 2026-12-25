import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  resolveWorkspaceScope,
  workspaceLocationForRoute,
} from "@/components/app-shell/workspace-location";
import {
  resolveFactorySelection,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";

/** Factories a member can see; at most one is the default, and it may be archived or hidden. */
const visibleFactories = fc
  .record({
    defaultIndex: fc.option(fc.nat(6)),
    factories: fc.uniqueArray(
      fc.record({
        canManage: fc.boolean(),
        id: fc.uuid(),
        name: fc.string(),
        status: fc.constantFrom("active" as const, "archived" as const),
      }),
      { maxLength: 6, selector: ({ id }) => id },
    ),
  })
  .map(({ defaultIndex, factories }) =>
    factories.map(
      (factory, index): FactorySelectionOption => ({
        ...factory,
        isDefault: index === defaultIndex,
      }),
    ),
  );

/** A visible factory and the way a link might spell its id. */
const request = fc
  .record({
    factories: visibleFactories.filter((factories) => factories.length > 0),
    pick: fc.nat(),
    upper: fc.oneof(
      fc.constantFrom([true], [false]),
      fc.array(fc.boolean(), { minLength: 36, maxLength: 36 }),
    ),
  })
  .map(({ factories, pick, upper }) => {
    const factory = factories[pick % factories.length]!;
    const spelled = [...factory.id]
      .map((character, index) =>
        upper[index % upper.length] ? character.toUpperCase() : character,
      )
      .join("");
    return { factories, factory, spelled };
  });

describe("factory selection invariants", () => {
  // Fix: cea35730 (#671)
  it("resolves a visible factory from every letter casing of its UUID", () => {
    fc.assert(
      fc.property(request, ({ factories, factory, spelled }) => {
        expect(resolveFactorySelection(factories, spelled)).toEqual({ kind: "factory", factory });
      }),
    );
  });

  // Fix: cea35730 (#671)
  it("opens the Sessions list on an active factory from every letter casing of its UUID", () => {
    const sessions = workspaceLocationForRoute("sessions", "paper");
    fc.assert(
      fc.property(request, ({ factories, factory, spelled }) => {
        fc.pre(factory.status === "active");
        expect(resolveWorkspaceScope(sessions, factories, spelled)).toEqual({
          kind: "factory",
          factory,
        });
      }),
    );
  });

  // Fix: 5b549d13 (#834)
  it("opens an unscoped Sessions list on an active visible factory, or on all factories when none is active", () => {
    const sessions = workspaceLocationForRoute("sessions", "paper");
    fc.assert(
      fc.property(visibleFactories, (factories) => {
        const scope = resolveWorkspaceScope(sessions, factories, undefined);
        const active = factories.filter(({ status }) => status === "active");
        if (!active.length) expect(scope).toEqual({ kind: "all" });
        else {
          const chosen = scope.kind === "factory" ? scope.factory : scope.kind;
          expect(active).toContainEqual(chosen);
        }
      }),
    );
  });
});

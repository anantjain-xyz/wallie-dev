import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { classifyLinearStatus, LINEAR_ROUTE_KEYS, type LinearRoutingConfig } from "./contracts";

const slug = fc.stringMatching(/^[a-z][a-z0-9]{0,8}(?:-[a-z0-9]{1,8})?$/);
/** Every status name maps to one route. */
const config = fc
  .record({
    land: fc.option(slug, { nil: null }),
    names: fc.uniqueArray(fc.stringMatching(/^[A-Z][a-z]{2,10}(?: [A-Z][a-z]{2,8})?$/), {
      minLength: LINEAR_ROUTE_KEYS.length,
      maxLength: LINEAR_ROUTE_KEYS.length * 2,
      selector: (name) => name.toLowerCase(),
    }),
    rework: slug,
  })
  .map(({ land, names, rework }): LinearRoutingConfig => {
    const mapped = LINEAR_ROUTE_KEYS.map((key, index) => [
      key,
      names.filter((_, position) => position % LINEAR_ROUTE_KEYS.length === index),
    ]);
    return {
      landStageSlug: land,
      reworkStageSlug: rework,
      statusMappings: Object.fromEntries(mapped) as LinearRoutingConfig["statusMappings"],
    };
  });

describe("Linear statuses that have a stage", () => {
  // Fix: e2cec773 (#101)
  it("go to it: Done and Merging to the landing stage and Rework to the rework stage, and without a landing stage Done archives and Merging waits", () => {
    fc.assert(
      fc.property(config, (routing) => {
        const { landStageSlug: land, reworkStageSlug, statusMappings } = routing;
        const outcomes = (route: "done" | "merging" | "rework") =>
          statusMappings[route].map((name) => {
            const result = classifyLinearStatus(name, routing);
            return "stageSlug" in result ? `${result.action} ${result.stageSlug}` : result.action;
          });
        const each = (route: "done" | "merging" | "rework", expected: string) =>
          expect([route, ...new Set(outcomes(route))]).toEqual([route, expected]);
        each("done", land ? `land ${land}` : "archive");
        each("merging", land ? `land ${land}` : "pause");
        each("rework", `rework ${reworkStageSlug}`);
      }),
      { numRuns: 200 },
    );
  });
});

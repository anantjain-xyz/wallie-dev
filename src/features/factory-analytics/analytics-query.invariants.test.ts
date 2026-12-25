import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { recoverAnalyticsFilters } from "./analytics-query";

const uuid = (tail: number) => `58200000-0000-4000-8000-${String(tail).padStart(12, "0")}`;
const valid = <T>(value: T) => ({ value, ok: true as const });
const invalid = <T>(value: T) => ({ value, ok: false as const });

/** A parameter as the URL holds it, labelled by construction as valid or not. */
const absent = fc.constant(valid(undefined));
const factory = fc.oneof(
  absent,
  fc.nat(99).map((n) => valid(uuid(n))),
  fc.constantFrom("not-an-id", "").map(invalid),
);
const day = (offset: number) =>
  new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
const dates = fc.oneof(
  fc.constant(valid({ from: undefined, to: undefined })),
  fc
    .tuple(fc.nat(300), fc.integer({ min: 1, max: 366 }))
    .map(([start, days]) => valid({ from: day(start), to: day(start + days) })),
  fc
    .tuple(
      fc.nat(300),
      fc.oneof(fc.integer({ min: -40, max: 0 }), fc.integer({ min: 367, max: 900 })),
    )
    .map(([start, days]) => invalid({ from: day(start), to: day(start + days) })),
  fc.constantFrom(
    invalid({ from: "2026-02-30", to: "2026-03-05" }),
    invalid({ from: "2026-02-01", to: undefined }),
  ),
);
const compare = fc.oneof(
  absent,
  fc.constantFrom("previous", "off").map(valid),
  fc.constant(invalid("sometimes")),
);
const dimension = fc.oneof(
  absent,
  fc.constantFrom("model", "harness", "agent", "person", "definition", "source").map(valid),
  fc.constantFrom("team", "").map(invalid),
);
const environment = fc.oneof(
  absent,
  fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,12}$/).map(valid),
  fc.constantFrom("Production!", "-x").map(invalid),
);
const canary = fc.oneof(
  absent,
  fc.nat(99).map((n) => valid(uuid(n))),
  fc.constant(invalid("canary")),
);
// Valid only beside a valid canary; without one it is an invalid parameter.
const alert = fc.oneof(
  absent,
  fc.nat(99).map((n) => valid(uuid(100 + n))),
  fc.constant(invalid("alert")),
);
const evidence = fc.oneof(
  { weight: 3, arbitrary: fc.constant(valid({})) },
  { weight: 2, arbitrary: fc.constant(invalid({ metric: "nothing" })) },
);

describe("Analytics filters read from a URL", () => {
  // Fix: f1088417 (#840)
  it("keep every valid factory, range, comparison, breakdown, environment, canary and its alert when another parameter is invalid, and blame only invalid ones", () => {
    fc.assert(
      fc.property(
        fc.record({ factory, dates, compare, dimension, environment, canary, alert, evidence }),
        (input) => {
          const canaryKept = input.canary.ok && input.canary.value !== undefined;
          const alertOk = input.alert.ok && (canaryKept || input.alert.value === undefined);
          const {
            query,
            errors,
            dates: typed,
          } = recoverAnalyticsFilters({
            factory: input.factory.value,
            ...input.dates.value,
            compare: input.compare.value,
            dimension: input.dimension.value,
            environment: input.environment.value,
            routingCanary: input.canary.value,
            routingAlert: input.alert.value,
            ...input.evidence.value,
          });
          if (input.factory.ok) expect(query.factoryId).toBe(input.factory.value ?? null);
          if (input.dates.ok && input.dates.value.from)
            expect([query.from.slice(0, 10), query.to.slice(0, 10)]).toEqual([
              input.dates.value.from,
              input.dates.value.to,
            ]);
          if (input.compare.ok) expect(query.compare).toBe(input.compare.value);
          if (input.dimension.ok) expect(query.dimension).toBe(input.dimension.value ?? "model");
          if (input.environment.ok) expect(query.environment).toBe(input.environment.value ?? null);
          if (input.canary.ok) expect(query.routingCanaryId).toBe(input.canary.value);
          if (alertOk) expect(query.routingAlertId).toBe(input.alert.value);

          const blamed = Object.entries(errors).flatMap(([key, text]) => (text ? [key] : []));
          const fields = [
            ...(input.dates.ok ? [] : ["range"]),
            ...(input.compare.ok ? [] : ["compare"]),
            ...(input.dimension.ok ? [] : ["dimension"]),
            ...(input.environment.ok ? [] : ["environment"]),
          ];
          const hidden = !input.factory.ok || !input.canary.ok || !alertOk || !input.evidence.ok;
          expect(blamed).toEqual(fields.length ? fields : hidden ? ["other"] : []);
          if (!input.dates.ok && input.dates.value.to === undefined)
            expect(typed).toEqual({ from: input.dates.value.from, to: "" });
        },
      ),
      { numRuns: 300 },
    );
  });
});

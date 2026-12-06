import { describe, expect, it } from "vitest";

import {
  axisFraction,
  MAX_CATEGORICAL_SERIES,
  narrowLabelClasses,
  niceCeil,
  pct,
  seriesColor,
  thinLabels,
  tickLabels,
  valueAxis,
} from "./scale";

describe("niceCeil", () => {
  it("rounds up to 1, 2, 2.5 or 5 times a power of ten", () => {
    expect(niceCeil(0)).toBe(1);
    expect(niceCeil(7)).toBe(10);
    expect(niceCeil(13)).toBe(20);
    expect(niceCeil(22)).toBe(25);
    expect(niceCeil(41)).toBe(50);
    expect(niceCeil(0.87)).toBe(1);
    expect(niceCeil(100)).toBe(100);
  });
});

describe("valueAxis", () => {
  it("starts at zero and ends at a round number at or above every value", () => {
    const axis = valueAxis([3, 17, null, 12], { format: "int" });
    expect(axis.min).toBe(0);
    expect(axis.max).toBe(20);
    expect(axis.ticks).toEqual([0, 5, 10, 15, 20]);
  });

  it("uses whole steps for small counts", () => {
    expect(valueAxis([1, 3], { format: "int" }).ticks).toEqual([0, 1, 2, 3, 4, 5]);
    expect(valueAxis([2], { format: "int" }).ticks).toEqual([0, 1, 2]);
  });

  it("caps ratios at 100%", () => {
    const axis = valueAxis([0.62, 0.71], { format: "pct" });
    expect(axis.max).toBe(1);
    expect(tickLabels(axis, "pct")).toEqual(["0%", "20%", "40%", "60%", "80%", "100%"]);
  });

  it("honours a raised floor", () => {
    const axis = valueAxis([0.64, 0.89], { format: "pct", min: 0.5 });
    expect(axis.min).toBe(0.5);
    expect(axis.max).toBe(1);
    expect(tickLabels(axis, "pct")).toEqual(["50%", "60%", "70%", "80%", "90%", "100%"]);
  });

  it("puts durations on whole units", () => {
    const axis = valueAxis([540, 820], { format: "dur" });
    expect(axis.max).toBe(900);
    expect(tickLabels(axis, "dur")).toEqual(["0s", "5m", "10m", "15m"]);
    expect(tickLabels(valueAxis([5_000], { format: "dur" }), "dur")).toEqual([
      "0s",
      "30m",
      "1h",
      "1h 30m",
      "2h",
    ]);
  });

  it("accepts a fixed maximum and tick count", () => {
    expect(valueAxis([2], { max: 6, ticks: 3 }).ticks).toEqual([0, 2, 4, 6]);
  });

  it("returns a usable axis with no data", () => {
    const axis = valueAxis([null, undefined]);
    expect(axis.max).toBeGreaterThan(axis.min);
  });

  it("maps values to fractions", () => {
    expect(axisFraction({ max: 20, min: 0 }, 5)).toBe(0.25);
    expect(pct(0.123456)).toBe("12.35%");
  });
});

describe("thinLabels", () => {
  it("shows every label when they fit", () => {
    expect(thinLabels(5)).toEqual([0, 1, 2, 3, 4]);
  });

  it("thins long runs and adds the last label only when it cannot crowd", () => {
    expect(thinLabels(30)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(thinLabels(27)).toEqual([0, 4, 8, 12, 16, 20, 24]);
    expect(thinLabels(20)).toEqual([0, 3, 6, 9, 12, 15, 18]);
    expect(thinLabels(23)).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
    expect(thinLabels(24)).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
    expect(thinLabels(26)).toEqual([0, 4, 8, 12, 16, 20, 24]);
    expect(thinLabels(22)).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
    expect(thinLabels(14)).toEqual([0, 2, 4, 6, 8, 10, 12]);
    expect(thinLabels(0)).toEqual([]);
  });
});

describe("seriesColor", () => {
  it("assigns slots in fixed order and never cycles past six", () => {
    expect(seriesColor(undefined, 0)).toBe("var(--viz-1)");
    expect(seriesColor(undefined, 5)).toBe("var(--viz-6)");
    expect(seriesColor(undefined, MAX_CATEGORICAL_SERIES)).toBe("var(--viz-muted)");
    expect(seriesColor(3, 0)).toBe("var(--viz-3)");
  });

  it("maps role colours to tokens", () => {
    expect(seriesColor("muted", 0)).toBe("var(--viz-muted)");
    expect(seriesColor("good", 0)).toBe("var(--viz-good)");
    expect(seriesColor("warn", 0)).toBe("var(--viz-warn)");
    expect(seriesColor("bad", 0)).toBe("var(--viz-bad)");
  });
});

describe("tickLabels precision", () => {
  it("keeps adjacent labels distinct on a small percentage axis", () => {
    const labels = tickLabels(valueAxis([0.001, 0.002], { format: "pct" }), "pct");
    expect(labels).toEqual(["0%", "0.05%", "0.1%", "0.15%", "0.2%"]);
  });

  it("keeps labels distinct on an axis 0.0002% wide", () => {
    const labels = tickLabels(valueAxis([0.000001, 0.000002], { format: "pct" }), "pct");
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("gives a small money axis enough decimals to state each tick exactly", () => {
    const axis = { max: 0.02, min: 0.01, ticks: [0.01, 0.0125, 0.015, 0.0175, 0.02] };
    expect(tickLabels(axis, "usd")).toEqual([
      "$0.0100",
      "$0.0125",
      "$0.0150",
      "$0.0175",
      "$0.0200",
    ]);
  });

  it("keeps money labels distinct when the ticks have no exact decimal", () => {
    const labels = tickLabels(valueAxis([0.01], { format: "usd", max: 0.01, ticks: 3 }), "usd");
    expect(labels).toEqual(["$0.000", "$0.003", "$0.007", "$0.010"]);
  });

  it("keeps two-decimal money labels when they already differ", () => {
    const axis = { max: 2, min: 0, ticks: [0, 0.5, 1, 1.5, 2] };
    expect(tickLabels(axis, "usd")).toEqual(["$0.00", "$0.50", "$1.00", "$1.50", "$2.00"]);
  });

  it("keeps the short labels when they already differ", () => {
    expect(tickLabels(valueAxis([0.4, 0.95], { format: "pct" }), "pct")).toEqual([
      "0%",
      "20%",
      "40%",
      "60%",
      "80%",
      "100%",
    ]);
  });
});

describe("narrowLabelClasses", () => {
  const weeks = ["5 Oct", "12 Oct", "19 Oct", "26 Oct (3 days)"];

  it("leaves labels that fit any phone plot alone", () => {
    expect(
      narrowLabelClasses(
        ["a", "b", "c"].map((text, index) => ({
          anchor: "middle" as const,
          position: (index + 0.5) / 3,
          text,
        })),
      ),
    ).toEqual([undefined, undefined, undefined]);
  });

  it("drops the middle labels below the width at which a long last label crowds them", () => {
    const classes = narrowLabelClasses(
      weeks.map((text, index) => ({
        anchor: index === weeks.length - 1 ? ("end" as const) : ("middle" as const),
        position: (index + 0.5) / weeks.length,
        text,
      })),
    );
    // The first and last labels always show; the rest hide only on narrow phone plots.
    expect(classes).toEqual([
      undefined,
      "max-sm:@max-[480px]:hidden",
      "max-sm:@max-[480px]:hidden",
      undefined,
    ]);
  });

  it("drops labels in rounds, earlier rounds at least as early as later ones", () => {
    const days = Array.from({ length: 9 }, (_, index) => ({
      anchor: "middle" as const,
      position: (index + 0.5) / 9,
      text: `${index + 10} Oct`,
    }));
    const classes = narrowLabelClasses(days);
    expect(classes[0]).toBeUndefined();
    expect(classes[8]).toBeUndefined();
    // Odd labels go first (round one), then every other remaining one.
    const width = (value: string | undefined) => Number(/\[(\d+)px\]/.exec(value ?? "")?.[1] ?? 0);
    expect(width(classes[1])).toBeGreaterThanOrEqual(width(classes[2]));
    expect(classes[1]).toBe(classes[3]);
    expect(classes[2]).toBe(classes[6]);
    expect(classes[4]).toBeUndefined();
  });
});

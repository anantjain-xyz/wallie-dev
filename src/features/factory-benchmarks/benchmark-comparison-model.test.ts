import { describe, expect, it } from "vitest";

import { buildFrontier, finishedSpecs, fixtureKey } from "./benchmark-comparison.fixtures";
import {
  configurationNames,
  exclusionLabel,
  modelIdentityNote,
  qualityDifference,
  qualityRangeText,
  relativeCost,
  standing,
} from "./benchmark-comparison-model";

const identity = (position: number, model: string, plannedHarness = "codex") => ({
  candidateKey: fixtureKey(position),
  position,
  plannedHarness,
  plannedModel: model,
});

describe("configurationNames", () => {
  it("leads with the model and adds the harness, then the role, only when needed", () => {
    const names = configurationNames([
      identity(1, "alpha"),
      identity(2, "beta", "codex"),
      identity(3, "beta", "claude-code"),
      identity(4, "gamma"),
      identity(5, "gamma"),
    ]);
    expect(names.get(identity(1, "alpha"))).toEqual({ name: "alpha", detail: "Baseline · Codex" });
    expect(names.get(identity(2, "beta")).name).toBe("beta · Codex");
    expect(names.get(identity(3, "beta", "claude-code")).name).toBe("beta · Claude Code");
    expect(names.get(identity(4, "gamma")).name).toBe("gamma · Codex · Candidate 3");
    expect(names.get(identity(5, "gamma")).detail).toBe("Candidate 4 · Codex");
  });
});

describe("qualityDifference", () => {
  const frontier = buildFrontier();
  const names = configurationNames(frontier.items);
  const [baseline, recommended, outperformed, belowFloor] = frontier.items;

  it("says no difference is shown when the repeat ranges overlap", () => {
    const result = qualityDifference(recommended, baseline, names);
    expect(result.established).toBe(false);
    expect(result.text).toBe(
      "model-small ranged 75%–92% and model-large ranged 83%–100% across repeats. The ranges overlap, so this run does not show a quality difference either way.",
    );
  });

  it("states the gap only when no repeat overlaps", () => {
    const result = qualityDifference(belowFloor, baseline, names);
    expect(result).toEqual({
      established: true,
      text: "Every repeat of model-large (83%–100%) passed more than every repeat of model-tiny (42%–58%).",
    });
  });

  it("refuses to judge with fewer than two complete repeats", () => {
    const single = { ...outperformed, spread: { ...outperformed.spread, qualityRepetitions: 1 } };
    expect(qualityDifference(single, baseline, names).text).toMatch(/no spread to judge/);
    expect(qualityRangeText(single)).toBe("One complete repeat, no range");
  });
});

describe("standing", () => {
  const frontier = buildFrontier();
  const names = configurationNames(frontier.items);

  it("names each configuration's standing in plain words", () => {
    expect(frontier.items.map((item) => standing(item, frontier, names))).toEqual([
      { kind: "alternative", label: "Alternative", detail: "Passes more, costs 3×" },
      { kind: "recommended", label: "Recommended", detail: "Cheapest above the floor" },
      { kind: "outperformed", label: "Outperformed", detail: "Beaten by model-small" },
      { kind: "not-ranked", label: "Not ranked", detail: "Below the 80% floor" },
    ]);
  });

  it("formats an equal range as one value", () => {
    expect(qualityRangeText(frontier.items[2])).toBe("75% in all 3 repeats");
    expect(qualityRangeText(frontier.items[0])).toBe("83%–100% across 3 repeats");
  });
});

it("compares cost relative to the reference and never against zero", () => {
  expect(relativeCost(finishedSpecs[1].cost, finishedSpecs[0].cost)).toBe("costs 67% less");
  expect(relativeCost("1.2", "1")).toBe("costs 20% more");
  expect(relativeCost("1", "0")).toBeNull();
  expect(relativeCost(null, "1")).toBeNull();
});

describe("model identity labels", () => {
  const [item] = buildFrontier().items;
  const unpinned = (constant: boolean | null, identityCount: number) => ({
    ...item,
    modelIdentity: { pinning: "provider-unpinned" as const, identityCount, constant },
  });

  it("adds no note for a pinned model", () => {
    expect(modelIdentityNote(item)).toBeNull();
  });

  it("labels a provider-unpinned model in plain words", () => {
    expect(modelIdentityNote(unpinned(null, 0))).toBe(
      "Provider-unpinned model. The provider can change what this name runs.",
    );
    expect(modelIdentityNote(unpinned(true, 1))).toBe(
      "Provider-unpinned model. Every finished trial reported the same model.",
    );
    expect(modelIdentityNote(unpinned(false, 2))).toBe(
      "Provider-unpinned model. The reported model changed, so these trials can’t be compared.",
    );
  });

  it("explains the identity exclusion", () => {
    expect(exclusionLabel("model_identity_changed", 8000)).toBe(
      "The provider reported a different model across trials",
    );
  });
});

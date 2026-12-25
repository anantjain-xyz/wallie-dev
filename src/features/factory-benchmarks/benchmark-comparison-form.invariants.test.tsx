// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BenchmarkAxisCatalog } from "@/lib/factory-benchmarks/experiment-axes-contracts";

import { fixtureId as id } from "./benchmark-comparison.fixtures";
import { BenchmarkComparisonForm } from "./benchmark-comparison-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

type Profile = BenchmarkAxisCatalog["profiles"][number];
const [currentRevision, otherRevision] = [id(7), id(8)];
const definitions: BenchmarkAxisCatalog["definitions"] = [
  { id: currentRevision, digest: "b".repeat(64), label: "Plan → Review", isCurrent: true },
  { id: otherRevision, digest: "c".repeat(64), label: "Plan → Validate", isCurrent: false },
];
const profile = (index: number, over: Partial<Profile> = {}): Profile => ({
  id: id(20 + index),
  modelKey: "openai/gpt-4.1-2025-04-14",
  harness: "codex",
  harnessModel: "gpt-4.1-2025-04-14",
  workerRuntime: "workerd",
  sandboxProvider: "vercel",
  sandboxConnectionRevision: id(11),
  toolchain: `Codex 0.${index}.0`,
  toolchainDigest: String(index).repeat(64),
  connectionName: "Benchmark project",
  checkedAt: "2026-11-24T08:00:00Z",
  definitionIds: [currentRevision, otherRevision],
  unavailableReason: null,
  ...over,
});
const catalog = (over: Partial<BenchmarkAxisCatalog> = {}): BenchmarkAxisCatalog => ({
  definitions,
  policies: [{ id: id(9), profile: "blocked", revisionNumber: 1 }],
  profiles: [profile(1)],
  scorerRevisions: [],
  ...over,
});
const form = (options: BenchmarkAxisCatalog, taskCount = 2) => (
  <BenchmarkComparisonForm
    workspaceId={id(1)}
    workspaceSlug="acme"
    factoryId={id(2)}
    suiteId={id(3)}
    suiteRevisionId={id(4)}
    suiteRevisionNumber={5}
    taskCount={taskCount}
    replayableTaskCount={taskCount}
    options={options}
  />
);

const group = (name: "Baseline" | "Candidate") => within(screen.getByRole("group", { name }));
function choose(picker: HTMLElement, label: RegExp) {
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("option", { name: label }));
}
/** Picks a toolchain where the form asks for one; a sole toolchain is picked with its axes. */
function chooseToolchain(name: "Baseline" | "Candidate", { toolchain }: Profile) {
  const picker = group(name).queryByRole("combobox", { name: "Toolchain" });
  if (picker) choose(picker, new RegExp(`^${toolchain} ·`));
}
const chooseOtherRevision = () =>
  choose(group("Candidate").getByRole("combobox", { name: "Factory revision" }), /Plan → Validate/);

const fetchPlan = vi.fn<typeof fetch>(() => new Promise(() => {}));
/** The save button's state; a disabled one must also refuse a submit from the keyboard. */
function canSave() {
  const enabled = !screen.getByRole<HTMLButtonElement>("button", { name: "Save plan" }).disabled;
  if (!enabled) fireEvent.submit(screen.getByRole("form", { name: "Benchmark comparison" }));
  expect(fetchPlan).not.toHaveBeenCalled();
  return enabled;
}

beforeEach(() => {
  fetchPlan.mockClear();
  vi.stubGlobal("fetch", fetchPlan);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("benchmark comparison form", () => {
  const fate = fc.constantFrom("kept", "removed", "checked again", "unavailable");
  const refresh = fc
    .array(fate, { minLength: 1, maxLength: 3 })
    .chain((fates) => fc.record({ fates: fc.constant(fates), chosen: fc.nat(fates.length - 1) }));

  // Fix: 8810ba7c (#832)
  it("never replaces a chosen toolchain when the catalog changes: unless that exact toolchain is still offered, saving stops until one is chosen again", () => {
    fc.assert(
      fc.property(refresh, ({ fates, chosen }) => {
        const before = fates.map((_, index) => profile(index + 1));
        const { rerender } = render(form(catalog({ profiles: before })));
        try {
          if (before.length > 1) {
            // Several toolchains share the only configuration, so none is picked for the admin.
            expect(canSave()).toBe(false);
          }
          chooseToolchain("Baseline", before[chosen]);
          chooseOtherRevision();
          expect(canSave()).toBe(true);

          const after = before.flatMap((old, index) => {
            if (fates[index] === "removed") return [];
            if (fates[index] === "checked again")
              return [{ ...old, toolchainDigest: String(index + 5).repeat(64) }];
            if (fates[index] === "unavailable")
              return [{ ...old, unavailableReason: "Its sandbox connection was removed." }];
            return [old];
          });
          rerender(form(catalog({ profiles: after })));
          const kept = fates[chosen] === "kept";
          expect(canSave()).toBe(kept);
          const passed = screen.queryAllByText(/^Capability check passed/);
          expect(passed).toHaveLength(kept ? 2 : 0);
          for (const { textContent } of passed)
            expect(textContent).toContain(before[chosen].toolchain);

          const replacement = after.find(({ unavailableReason }) => !unavailableReason);
          if (!kept && replacement) {
            chooseToolchain("Baseline", replacement);
            expect(canSave()).toBe(true);
          }
        } finally {
          cleanup();
        }
      }),
      {
        endOnFailure: true,
        examples: [
          [{ fates: ["checked again"], chosen: 0 }],
          [{ fates: ["removed", "kept"], chosen: 0 }],
          [{ fates: ["checked again", "kept", "kept"], chosen: 0 }],
        ],
        numRuns: 14,
      },
    );
  });

  const revisions = fc.array(fc.record({ chosen: fc.boolean(), kept: fc.boolean() }), {
    maxLength: 3,
  });

  // Fix: 8810ba7c (#832)
  it("can be saved exactly when the suite has a task and the chosen policy and every chosen scorer are still in the catalog", () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }),
        fc.nat({ max: 2 }),
        revisions,
        fc.oneof({ weight: 1, arbitrary: fc.constant(0) }, { weight: 5, arbitrary: fc.nat(3) }),
        (policyKept, pick, scorers, taskCount) => {
          const policy = pick % policyKept.length;
          const policies = policyKept.map((_, index) => ({
            id: id(40 + index),
            profile: "blocked" as const,
            revisionNumber: index + 1,
          }));
          const scorerRevisions = scorers.map((_, index) => ({
            id: id(50 + index),
            scorerName: `Scorer ${index}`,
            revisionNumber: 1,
          }));
          const { rerender } = render(form(catalog({ policies, scorerRevisions }), taskCount));
          try {
            chooseOtherRevision();
            if (policies.length > 1) {
              expect(canSave()).toBe(false);
              choose(
                screen.getByRole("combobox", { name: "Replay policy revision" }),
                new RegExp(`^Revision ${policy + 1} ·`),
              );
            }
            scorers.forEach(({ chosen }, index) => {
              if (chosen)
                fireEvent.click(
                  screen.getByRole("checkbox", { name: `Scorer ${index} · Revision 1` }),
                );
            });
            expect(canSave()).toBe(taskCount > 0);

            const after = catalog({
              policies: policies.filter((_, index) => policyKept[index]),
              scorerRevisions: scorerRevisions.filter((_, index) => scorers[index].kept),
            });
            rerender(form(after, taskCount));
            const offered =
              policyKept[policy] && scorers.every(({ chosen, kept }) => kept || !chosen);
            expect(canSave()).toBe(taskCount > 0 && offered);
          } finally {
            cleanup();
          }
        },
      ),
      {
        endOnFailure: true,
        examples: [
          [[false, true], 0, [], 1],
          [[true], 0, [{ chosen: true, kept: false }], 1],
        ],
        numRuns: 20,
      },
    );
  });

  // Each side's toolchains, by the sandbox connection they were checked on, and the chosen one.
  const side = fc
    .array(fc.constantFrom(11, 12, 13), { minLength: 1, maxLength: 3 })
    .chain((connections) => fc.tuple(fc.constant(connections), fc.nat(connections.length - 1)));

  // Fix: 4a043fd6 (#995)
  it("can save a baseline and candidate only when both toolchains were checked on the same sandbox connection", () => {
    fc.assert(
      fc.property(side, side, (baseline, candidate) => {
        const [baselines, candidates] = [baseline, candidate].map(([connections], sideIndex) =>
          connections.map((connection, index) =>
            profile(sideIndex * 4 + index + 1, {
              definitionIds: [definitions[sideIndex].id],
              sandboxConnectionRevision: id(connection),
            }),
          ),
        );
        render(form(catalog({ profiles: [...baselines, ...candidates] })));
        try {
          chooseToolchain("Baseline", baselines[baseline[1]]);
          fireEvent.click(group("Candidate").getByRole("button", { name: "Several" }));
          chooseOtherRevision();
          chooseToolchain("Candidate", candidates[candidate[1]]);
          expect(screen.getAllByText(/^Capability check passed/)).toHaveLength(2);
          expect(canSave()).toBe(baseline[0][baseline[1]] === candidate[0][candidate[1]]);
        } finally {
          cleanup();
        }
      }),
      { endOnFailure: true, numRuns: 20 },
    );
  });
});

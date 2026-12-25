import { createHash } from "node:crypto";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  buildRepositoryOnboardingPlan,
  type ExistingRepositoryFile,
} from "@/lib/repo-onboarding/planner";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_FILES,
  UPGRADABLE_WALLIE_LEGACY_FILES,
  WALLIE_AGENTS_INSTRUCTIONS,
  WALLIE_SKILL_VERSION,
} from "@/lib/repo-onboarding/skills";

// SHA-256 of every body Wallie ever wrote, taken from the Git history of skills.ts
// (skill versions 1 to 7). Append when a version ships; never remove an entry.
const shippedDigests: Record<string, readonly string[]> = {
  ".agents/skills/workpad/SKILL.md": [
    "556e24c920dc11be408ccc44507879f8094905a10a8a0c2d39025cc2743277d3",
  ],
  ".agents/skills/pull/SKILL.md": [
    "aafab8b7aa8942d82705a860299fb1d468c4a49ac9c847a0989fe628db1f5871",
    "f9df08ca7bdd85c2b7ad9a4f43859c510849b608062de1fe26e97adb7f0944e2",
  ],
  ".agents/skills/commit/SKILL.md": [
    "3e1aa5ded539701c5f9c7841291a850196e28ed25d88cabb1d519e6f10b7b87b",
    "71d4b998047ed3af3c2510a6e3c608d4d65424e095e751d1289c3eb1cbdaa80f",
    "7bb37b80bf9f7f7755239026137f5244215686eecb6aa57bc1023972e5b2ab75",
    "8c3bb8d1266963340071470408e1076e2db9a65f1ffbece11652f4010268dba0",
  ],
  ".agents/skills/screenshot/SKILL.md": [
    "19a3acdfb89d51d0d43cb6c3b8d0e3593854efad00f4008b7d67a9c7db765301",
    "19a4f89fde4af1aa1333ee264bda3fb290037f2af39eaffb6348dbef4a143313",
    "831c8732da7764d3385d3c20ad373d116b0ecc771e76d76480bf4ac0e370d7de",
    "fa7bc51ef215a86186a5dc60e0d2a0939fb61de005383c59e52eb713abc3a285",
  ],
  "AGENTS.md": [
    "cc226b7975454ee3bd42c07257caaa69964db77fe5cd64e81b4694628dd2f2cc",
    "e7de2e5e116981c17fbd3a250b4cf221988788be6639d5bb4c3971b15803f4a4",
    "f55b2a3112953c7c29e3d9cd5ff87bd2448b83bd2a8b57caaaaaaa142b5dde48",
    "fa1cecb6a6001a8a9559f103f68272b42d45ba25360d062f1c4e4b6c7be3d65f",
  ],
  ".agents/skills/push/SKILL.md": [
    "ddd5443d9ac0e0988c6b441bb664e98dc5a0a7292723c28a3bc16c500e7f48ca",
    "f8dbc035dc16b2d54b4b544adfa68a14ecf9994411aa26ea61ca5d12d416465a",
  ],
  ".agents/skills/pr-feedback/SKILL.md": [
    "41cf7af755966e47f1b98a1b3cd694808703af26747206164e3747534852c5f0",
    "d8d67f3d94ce92e395b8eec0f6ac4958c9177714ac1d402db03c79845a467e5f",
  ],
  ".agents/skills/land/SKILL.md": [
    "b87a89270f261a2480880175447fc0172c2d7fa44af0b2a95a01515e23d43151",
  ],
};
const retiredPaths = [
  ".agents/skills/push/SKILL.md",
  ".agents/skills/pr-feedback/SKILL.md",
  ".agents/skills/land/SKILL.md",
];
const installedPaths = Object.keys(shippedDigests).filter((path) => !retiredPaths.includes(path));

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const current = new Map([
  ...DEFAULT_WALLIE_SKILLS.map((file) => [file.path, file.content] as const),
  ["AGENTS.md", WALLIE_AGENTS_INSTRUCTIONS] as const,
]);
const knownBodies = new Map(
  [
    ...[...current].map(([path, content]) => ({ path, content })),
    ...UPGRADABLE_WALLIE_LEGACY_FILES,
    ...RETIRED_WALLIE_SKILL_FILES,
  ].map((file) => [`${file.path} ${sha256(file.content)}`, file.content]),
);
const shippedBodies = (path: string) =>
  shippedDigests[path]!.map((digest) => {
    const body = knownBodies.get(`${path} ${digest}`);
    if (body === undefined)
      throw new Error(`Wallie no longer recognizes its own ${path} ${digest}`);
    return body;
  });

type Found = { kind: "absent" } | { kind: "shipped" | "edited"; content: string };

/** What a repository can hold at one path: nothing, a body Wallie wrote, or that body edited. */
function foundAt(path: string): fc.Arbitrary<Found> {
  const body = fc.constantFrom(...shippedBodies(path));
  return fc.oneof(
    { weight: 1, arbitrary: fc.constant<Found>({ kind: "absent" }) },
    {
      weight: 4,
      arbitrary: fc.tuple(body, fc.boolean()).map(
        ([text, crlf]): Found => ({
          kind: "shipped",
          content: crlf ? text.replace(/\n/g, "\r\n") : text,
        }),
      ),
    },
    {
      weight: 3,
      arbitrary: fc
        .tuple(body, fc.nat(), fc.constantFrom("x", " ", "\n", ""))
        .map(([text, at, insert]): Found => {
          const index = at % text.length;
          const rest = text.slice(insert === "" ? index + 1 : index);
          return { kind: "edited", content: text.slice(0, index) + insert + rest };
        }),
    },
  );
}

const repositoryTree = (paths: readonly string[]) =>
  fc.record(Object.fromEntries(paths.map((path) => [path, foundAt(path)])));

function planFor(tree: Record<string, Found>) {
  return buildRepositoryOnboardingPlan({
    existingFiles: Object.entries(tree).map(
      ([path, found]): ExistingRepositoryFile => ({
        path,
        exists: found.kind !== "absent",
        content: found.kind === "absent" ? null : found.content,
      }),
    ),
    skillVersion: WALLIE_SKILL_VERSION,
  });
}

const normalized = (text: string) => text.replace(/\r\n/g, "\n");
const pathsWhere = (
  tree: Record<string, Found>,
  matches: (path: string, found: Found) => boolean,
) =>
  Object.entries(tree)
    .filter(([path, found]) => matches(path, found))
    .map(([path]) => path)
    .sort();

describe("repository onboarding planner invariants", () => {
  // Fix: 72c6039f (#175)
  it("updates every outdated body Wallie ever shipped, and reports a conflict only for an edited skill file", () => {
    fc.assert(
      fc.property(repositoryTree(installedPaths), (tree) => {
        const plan = planFor(tree);

        expect(plan.conflicts.map((conflict) => conflict.path).sort()).toEqual(
          pathsWhere(tree, (path, found) => found.kind === "edited" && path !== "AGENTS.md"),
        );
        expect(plan.filesToCreate.map((file) => file.path).sort()).toEqual(
          pathsWhere(
            tree,
            (path, found) =>
              found.kind === "absent" ||
              (found.kind === "shipped" && normalized(found.content) !== current.get(path)),
          ),
        );
        for (const file of plan.filesToCreate) expect(file.content).toBe(current.get(file.path));
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 104a374d (#1153)
  it("never installs a retired skill, and deletes a retired file exactly when Wallie wrote its bytes", () => {
    fc.assert(
      fc.property(repositoryTree([...installedPaths, ...retiredPaths]), (tree) => {
        const plan = planFor(tree);

        expect(
          plan.filesToCreate.map((file) => file.path).filter((path) => retiredPaths.includes(path)),
        ).toEqual([]);
        expect([...plan.filesToDelete].sort()).toEqual(
          pathsWhere(
            tree,
            (path, found) => retiredPaths.includes(path) && found.kind === "shipped",
          ),
        );
        expect(
          plan.conflicts.map((conflict) => conflict.path).filter((p) => retiredPaths.includes(p)),
        ).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });
});

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";

import { checkMigrations } from "../../../scripts/check-migrations";

import {
  checkMigrationNames,
  checkMigrationsAgainstBase,
  formatMigrationVersion,
  gitBlobId,
  type MigrationSquash,
  migrationsDirectory,
} from "./migration-hygiene";

const start = Date.UTC(2026, 4, 1);
/** Distinct, increasing migration versions, one second to a few days apart. */
const versions = (minLength: number, maxLength: number) =>
  fc
    .uniqueArray(fc.integer({ min: 0, max: 20_000_000 }), { minLength, maxLength })
    .map((offsets) =>
      offsets
        .sort((left, right) => left - right)
        .map((offset) => formatMigrationVersion(new Date(start + offset * 1000))),
    );
const flagged = (diagnostics: readonly { code: string; file: string }[]) =>
  diagnostics.map(({ code, file }) => `${code} ${file}`).sort();

describe("migration version uniqueness", () => {
  // Fix: b1977eaf (#70), 06e257ed (#184), c7810831 (#199), 9337075d (#253)
  it("reports every migration whose version another file shares, and no other, in any directory listing", () => {
    // How many files carry each version, shuffled into one listing.
    const listing = versions(1, 8).chain((unique) =>
      fc
        .array(fc.oneof(fc.constant(1), fc.integer({ min: 2, max: 3 })), {
          minLength: unique.length,
          maxLength: unique.length,
        })
        .chain((copies) => {
          const files = unique.flatMap((version, index) =>
            Array.from({ length: copies[index]! }, (_, copy) => ({
              name: `${version}_change_${copy}.sql`,
              shared: copies[index]! > 1,
            })),
          );
          return fc.shuffledSubarray(files, { minLength: files.length, maxLength: files.length });
        }),
    );
    const collision = (...names: string[]) => names.map((name) => ({ name, shared: true }));
    fc.assert(
      fc.property(listing, (files) => {
        expect(flagged(checkMigrationNames(files.map(({ name }) => name)))).toEqual(
          files
            .filter(({ shared }) => shared)
            .map(({ name }) => `duplicate-version ${name}`)
            .sort(),
        );
      }),
      {
        examples: [
          [
            collision(
              "20260606000001_add_vercel_sandbox_connections.sql",
              "20260606000001_no_screenshot_commits.sql",
            ),
          ],
          [
            collision(
              "20260607000002_guard_schedule_job_retry.sql",
              "20260607000002_screenshot_proof_commit_links.sql",
            ),
          ],
          [
            collision(
              "20260717000002_add_workspace_usage_aggregate.sql",
              "20260717000002_pipeline_dashboard_page.sql",
            ),
          ],
        ],
      },
    );
  });

  it("finds no shared version in the repository's own migrations", () => {
    const names = readdirSync(join(process.cwd(), migrationsDirectory));
    expect(new Set(names.map((name) => name.slice(0, 14))).size).toBe(names.length);
    expect(checkMigrationNames(names)).toEqual([]);
  });
});

type Change = "keep" | "edit" | "delete" | "rename";
const anyChange = fc.constantFrom<Change>("keep", "keep", "edit", "delete", "rename");
const blob = (text: string) => gitBlobId(Buffer.from(text));

/** A base branch, what a branch does to each file, and versions it adds before or after the latest. */
const branch = versions(4, 10).chain((all) =>
  fc
    .record({
      baseCount: fc.integer({ min: 1, max: all.length - 1 }),
      changes: fc.array(anyChange, { minLength: all.length, maxLength: all.length }),
      contents: fc.array(fc.string(), { minLength: all.length, maxLength: all.length }),
      edit: fc.constantFrom(" ", "\n", "-- typo", "drop table a;"),
      landedSquash: fc.boolean(),
      order: fc.shuffledSubarray(all, { minLength: all.length, maxLength: all.length }),
    })
    .map(({ baseCount, changes, contents, edit, landedSquash, order }) => {
      const baseVersions = order.slice(0, baseCount);
      const base = baseVersions.map((version, index) => ({
        change: changes[index]!,
        content: contents[index]!,
        name: `${version}_base.sql`,
      }));
      const added = order
        .slice(baseCount)
        .map((version) => ({ name: `${version}_added.sql`, version }));
      return { added, base, edit, landedSquash, latest: baseVersions.toSorted().at(-1)! };
    }),
);

function compare({
  added,
  base,
  edit,
  landedSquash,
  latest,
}: typeof branch extends fc.Arbitrary<infer T> ? T : never) {
  const baseline = base[0]!;
  // A squash that is already on the base branch no longer excuses anything.
  const squash: MigrationSquash | null = landedSquash
    ? {
        baseline: baseline.name,
        baselineBlobId: blob(baseline.content),
        sourceCommit: "0".repeat(40),
        squashedThrough: latest,
      }
    : null;
  const renamed = (name: string) => name.replace("_base", "_renamed");
  const current = [
    ...base
      .filter(({ change }) => change !== "delete")
      .map(({ change, content, name }) => ({
        blobId: blob(change === "edit" ? content + edit : content),
        name: change === "rename" ? renamed(name) : name,
      })),
    ...added.map(({ name }) => ({ blobId: blob("new"), name })),
  ];
  const diagnostics = flagged(
    checkMigrationsAgainstBase(
      base.map(({ content, name }) => ({ blobId: blob(content), name })),
      current,
      squash,
    ),
  );
  const only = (code: string) => diagnostics.filter((entry) => entry.startsWith(`${code} `));
  const named = (code: string, names: string[]) => names.map((name) => `${code} ${name}`).sort();
  return { added, base, latest, named, only, renamed };
}

describe("migrations that exist on the base branch", () => {
  // Fix: d06a04d2 (#167), ef0b496c (#1146)
  it("reports as modified every base migration whose bytes changed, and no other file", () => {
    fc.assert(
      fc.property(branch, (input) => {
        const { base, named, only } = compare(input);
        const edited = base.filter(({ change }) => change === "edit").map(({ name }) => name);
        expect(only("modified")).toEqual(named("modified", edited));
      }),
    );
  });

  // Fix: ef0b496c (#1146)
  it("reports as deleted every base migration that was deleted or renamed, and no other file", () => {
    fc.assert(
      fc.property(branch, (input) => {
        const { base, named, only } = compare(input);
        const gone = base
          .filter(({ change }) => change === "delete" || change === "rename")
          .map(({ name }) => name);
        expect(only("deleted")).toEqual(named("deleted", gone));
      }),
    );
  });

  // Fix: ef0b496c (#1146)
  it("reports as out of order every new file name whose version is not after the latest base version", () => {
    fc.assert(
      fc.property(branch, (input) => {
        const { added, base, latest, named, only, renamed } = compare(input);
        const early = [
          ...added.filter(({ version }) => version < latest).map(({ name }) => name),
          ...base.filter(({ change }) => change === "rename").map(({ name }) => renamed(name)),
        ];
        expect(only("out-of-order")).toEqual(named("out-of-order", early));
      }),
    );
  });
});

describe("pnpm check:migrations", () => {
  const root = mkdtempSync(join(tmpdir(), "wallie-migration-hygiene-"));
  afterAll(() => rmSync(root, { force: true, recursive: true }));

  // Fix: ef0b496c (#1146)
  it("fails in a real checkout for every edited, deleted or renamed base migration, and passes when all are untouched", () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    const directory = join(root, migrationsDirectory);
    const names = ["20260422000000_init.sql", "20260501000000_a.sql", "20260502000000_b.sql"];
    mkdirSync(directory, { recursive: true });
    for (const name of names) writeFileSync(join(directory, name), "select 1;\n");
    writeFileSync(join(root, ".gitignore"), "node_modules\n");
    writeFileSync(join(root, ".squawk.toml"), "");
    symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"));
    git("init", "--quiet", "--initial-branch=main");
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "base");

    fc.assert(
      fc.property(fc.tuple(anyChange, anyChange, anyChange), (changes) => {
        git("checkout", "--quiet", "--", ".");
        git("clean", "-fdq");
        names.forEach((name, index) => {
          const path = join(directory, name);
          if (changes[index] === "edit") writeFileSync(path, "select 2;\n");
          if (changes[index] === "delete") rmSync(path);
          if (changes[index] === "rename") renameSync(path, path.replace(".sql", "_new.sql"));
        });
        const { diagnostics, errors } = checkMigrations(root, {
          MIGRATIONS_BASE_REF: "main",
          NODE_ENV: "test",
        });
        expect(errors).toEqual([]);
        const reported = new Set(
          diagnostics
            .filter(({ code }) => code === "modified" || code === "deleted")
            .map(({ file }) => file),
        );
        expect([...reported].sort()).toEqual(names.filter((_, index) => changes[index] !== "keep"));
        if (changes.every((change) => change === "keep")) expect(diagnostics).toEqual([]);
      }),
      { examples: [[["keep", "keep", "keep"]], [["keep", "edit", "keep"]]], numRuns: 10 },
    );
  }, 60_000);
});

import { readdirSync } from "node:fs";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { checkMigrationNames } from "./migration-hygiene";

const migrations = readdirSync("supabase/migrations").sort();

describe("migration version prefixes", () => {
  // Fix: b1977eaf (#70)
  it("are reported as duplicated for exactly the files that share one, in any set of migration files", () => {
    const digits = (value: number) => String(value).padStart(2, "0");
    const newVersion = fc
      .tuple(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
      )
      .map((parts) => `2026${parts.map(digits).join("")}00`);
    const version = fc.oneof(
      newVersion,
      fc.constantFrom("20260502130000", "20260510000000"),
      fc.constantFrom(...migrations.map((name) => name.slice(0, 14))),
    );
    const file = fc
      .tuple(version, fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/))
      .map(([prefix, name]) => `${prefix}_${name}.sql`);
    // Any set, and the same set with a second file under one of its versions.
    const files = fc
      .tuple(fc.uniqueArray(file, { maxLength: 8, minLength: 1 }), fc.boolean())
      .map(([names, copy]) => [
        ...new Set([...names, ...(copy ? [`${names[0].slice(0, 14)}_second_file.sql`] : [])]),
      ]);

    fc.assert(
      fc.property(files, fc.boolean(), (added, withRepository) => {
        const names = [...new Set([...added, ...(withRepository ? migrations : [])])];
        const expected = names.filter((name) =>
          names.some((other) => other !== name && other.slice(0, 14) === name.slice(0, 14)),
        );
        const reported = checkMigrationNames(names);
        expect(reported.every(({ code }) => code === "duplicate-version")).toBe(true);
        expect(reported.map((diagnostic) => diagnostic.file).sort()).toEqual(expected.sort());
      }),
      { numRuns: 200 },
    );
    expect(checkMigrationNames(migrations)).toEqual([]);
  });
});

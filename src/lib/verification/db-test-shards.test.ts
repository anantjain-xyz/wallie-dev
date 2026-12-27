import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  measureDbTestDurations,
  parseDbTestShard,
  partitionDbTests,
  selectDbTestShard,
} from "./db-test-shards";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const suite = readdirSync(join(root, "supabase/tests")).filter((file) =>
  [".sql", ".pg"].includes(extname(file)),
);
const recorded = JSON.parse(
  readFileSync(join(root, "scripts/db-test-timings.json"), "utf8"),
) as Record<string, number>;

describe("parseDbTestShard", () => {
  it("accepts 1-based index/count", () => {
    expect(parseDbTestShard("1/1")).toEqual({ index: 1, count: 1 });
    expect(parseDbTestShard(" 3/5 ")).toEqual({ index: 3, count: 5 });
  });

  it.each(["0/4", "5/4", "1/0", "2", "a/b", "1/2/3", "-1/2", ""])("rejects %j", (spec) => {
    expect(() => parseDbTestShard(spec)).toThrow(/Invalid --shard/);
  });
});

describe("partitionDbTests", () => {
  it("puts every file in exactly one shard, in sorted order", () => {
    for (const count of [1, 2, 4, 5, 7]) {
      const groups = partitionDbTests(suite, recorded, count);
      expect(groups).toHaveLength(count);
      expect(groups.flat().sort()).toEqual([...suite].sort());
      for (const group of groups) expect(group).toEqual([...group].sort());
    }
  });

  it("is deterministic regardless of input order", () => {
    const reversed = [...suite].reverse();
    expect(partitionDbTests(reversed, recorded, 4)).toEqual(partitionDbTests(suite, recorded, 4));
  });

  it("balances by weight, heaviest files first", () => {
    const groups = partitionDbTests(["a", "b", "c", "d"], { a: 10, b: 6, c: 5, d: 1 }, 2);
    expect(groups).toEqual([
      ["a", "d"],
      ["b", "c"],
    ]);
  });

  it("weighs unrecorded or invalid entries as the median recorded weight", () => {
    const weights = { a: 1, b: 2, c: 9, bad: Number.NaN };
    // The median of 1, 2 and 9 is 2, so the loads are c = 9, b + new = 4 and a + bad = 3.
    expect(partitionDbTests(["a", "b", "c", "new", "bad"], weights, 3)).toEqual([
      ["c"],
      ["b", "new"],
      ["a", "bad"],
    ]);
  });

  it("leaves extra shards empty when there are fewer files than shards", () => {
    expect(partitionDbTests(["only.sql"], {}, 3)).toEqual([["only.sql"], [], []]);
  });

  it("keeps the recorded suite within 15% of an even split across CI shards", () => {
    const weightOf = (file: string) => recorded[file] ?? 1;
    const total = suite.reduce((sum, file) => sum + weightOf(file), 0);
    const groups = partitionDbTests(suite, recorded, 5);
    for (const group of groups) {
      const load = group.reduce((sum, file) => sum + weightOf(file), 0);
      expect(load).toBeLessThan((total / 5) * 1.15);
    }
  });
});

describe("selectDbTestShard", () => {
  it("returns the group at the 1-based index", () => {
    const groups = partitionDbTests(suite, recorded, 3);
    expect(selectDbTestShard(suite, recorded, { index: 2, count: 3 })).toEqual(groups[1]);
  });
});

describe("measureDbTestDurations", () => {
  it("times each result line from the previous one, relative to the suite root", () => {
    const lines = [
      { at: 1_000, text: "psql:/w/oracle/a.sql:3: NOTICE:  extension exists" },
      { at: 2_500, text: "/w/oracle/a.sql ............ ok" },
      // pg_prove flushes a file's name, diagnostics and verdict together.
      { at: 8_990, text: "/w/oracle/nested/b.sql ...... " },
      { at: 8_990, text: "# Commit" },
      { at: 8_990, text: "ok" },
      { at: 9_000, text: "/elsewhere/c.sql ...... ok" },
      { at: 9_030, text: "/w/oracle/d.pg ........ ok" },
    ];
    expect(measureDbTestDurations(lines, 0, "/w/oracle")).toEqual({
      "a.sql": 2.5,
      "nested/b.sql": 6.5,
      "d.pg": 0.1,
    });
  });
});

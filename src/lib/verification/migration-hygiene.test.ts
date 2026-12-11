import { describe, expect, it } from "vitest";

import {
  checkLintIgnoreReasons,
  checkMigrationNames,
  checkMigrationsAgainstBase,
  gitBlobId,
  type MigrationFile,
  migrationNamePattern,
  nextMigrationVersion,
  parseMigrationSquash,
  parseMigrationVersion,
  resolveMigrationsBaseRef,
  squawkDiagnostics,
} from "./migration-hygiene";

const codes = (diagnostics: readonly { code: string; file: string }[]) =>
  diagnostics.map(({ code, file }) => `${code}:${file}`);

describe("resolveMigrationsBaseRef", () => {
  it("prefers the explicit override, then the pull request base, then origin/main", () => {
    expect(
      resolveMigrationsBaseRef({ MIGRATIONS_BASE_REF: "upstream/next", GITHUB_BASE_REF: "main" }),
    ).toBe("upstream/next");
    expect(resolveMigrationsBaseRef({ GITHUB_BASE_REF: "release" })).toBe("origin/release");
    // Push events set GITHUB_BASE_REF to an empty string.
    expect(resolveMigrationsBaseRef({ GITHUB_BASE_REF: "" })).toBe("origin/main");
  });
});

describe("parseMigrationVersion", () => {
  it("parses a valid UTC date-time", () => {
    expect(parseMigrationVersion("20260422000000")?.toISOString()).toBe("2026-04-22T00:00:00.000Z");
    expect(parseMigrationVersion("20240229235959")?.toISOString()).toBe("2024-02-29T23:59:59.000Z");
  });

  it.each(["20261301000000", "20260230000000", "20260101240000", "20260101006000", "2026010100"])(
    "rejects %s",
    (version) => {
      expect(parseMigrationVersion(version)).toBeNull();
    },
  );
});

describe("nextMigrationVersion", () => {
  const now = new Date("2026-12-09T10:15:42.123Z");

  it("uses the current minute when it is after every existing version", () => {
    expect(nextMigrationVersion(now, ["20260422000000", "20261209101400"])).toBe("20261209101500");
  });

  it("uses one minute after the latest existing version when that is later", () => {
    expect(nextMigrationVersion(now, ["20260422000000", "20261220131700"])).toBe("20261220131800");
  });

  it("stays strictly after an existing version in the current minute", () => {
    expect(nextMigrationVersion(now, ["20261209101500"])).toBe("20261209101600");
    expect(nextMigrationVersion(now, ["20261209101530"])).toBe("20261209101600");
  });

  it("rolls over date boundaries and ignores invalid versions", () => {
    expect(nextMigrationVersion(now, ["20261231235900", "99999999999999"])).toBe("20270101000000");
    expect(nextMigrationVersion(now, [])).toBe("20261209101500");
  });
});

describe("migrationNamePattern", () => {
  it.each(["add_labels", "v2_index", "a"])("accepts %s", (name) => {
    expect(migrationNamePattern.test(name)).toBe(true);
  });

  it.each(["Add_labels", "add-labels", "_x", "x_", "a__b", "1_add", "add.sql", ""])(
    "rejects %s",
    (name) => {
      expect(migrationNamePattern.test(name)).toBe(false);
    },
  );
});

describe("gitBlobId", () => {
  it("matches git's object ids", () => {
    expect(gitBlobId(new Uint8Array())).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    expect(gitBlobId(new TextEncoder().encode("hello\n"))).toBe(
      "ce013625030ba8dba906f756967f9e9ca394464a",
    );
  });
});

describe("checkMigrationNames", () => {
  it("accepts well-formed unique migrations", () => {
    expect(checkMigrationNames(["20260422000000_init.sql", "20260423101500_add_x2.sql"])).toEqual(
      [],
    );
  });

  it("rejects malformed names, invalid dates, and stray entries", () => {
    expect(
      codes(
        checkMigrationNames([
          "20260422000000_Init.sql",
          "2026042200000_short.sql",
          "20260422000000-dash.sql",
          "20261332000000_bad_date.sql",
          "README.md",
          "nested/",
        ]),
      ),
    ).toEqual([
      "invalid-name:20260422000000-dash.sql",
      "invalid-name:20260422000000_Init.sql",
      "invalid-name:2026042200000_short.sql",
      "invalid-version:20261332000000_bad_date.sql",
      "unexpected-entry:README.md",
      "unexpected-entry:nested/",
    ]);
  });

  it("reports every file that shares a version", () => {
    expect(
      codes(
        checkMigrationNames([
          "20260422000000_init.sql",
          "20260501000000_a.sql",
          "20260501000000_b.sql",
        ]),
      ),
    ).toEqual(["duplicate-version:20260501000000_a.sql", "duplicate-version:20260501000000_b.sql"]);
  });
});

describe("checkMigrationsAgainstBase", () => {
  const base: MigrationFile[] = [
    { name: "20260422000000_init.sql", blobId: "a" },
    { name: "20261220131700_latest.sql", blobId: "b" },
  ];

  it("accepts an unchanged base plus later additions", () => {
    expect(
      checkMigrationsAgainstBase(base, [...base, { name: "20261220131800_next.sql", blobId: "c" }]),
    ).toEqual([]);
  });

  it("accepts HEAD at the base", () => {
    expect(checkMigrationsAgainstBase(base, base)).toEqual([]);
  });

  it("rejects edited, deleted, and renamed base migrations", () => {
    expect(
      codes(
        checkMigrationsAgainstBase(base, [
          { name: "20260422000000_init.sql", blobId: "edited" },
          { name: "20261220131700_renamed.sql", blobId: "b" },
        ]),
      ),
    ).toEqual([
      "modified:20260422000000_init.sql",
      "deleted:20261220131700_latest.sql",
      "out-of-order:20261220131700_renamed.sql",
    ]);
  });

  it("rejects additions at or before the latest base version", () => {
    expect(
      codes(
        checkMigrationsAgainstBase(base, [
          ...base,
          { name: "20261209000000_backdated.sql", blobId: "c" },
          { name: "20261220131700_same_version.sql", blobId: "d" },
        ]),
      ),
    ).toEqual([
      "out-of-order:20261209000000_backdated.sql",
      "out-of-order:20261220131700_same_version.sql",
    ]);
  });

  describe("with a squash manifest", () => {
    const squash = {
      baseline: "20260422000000_init.sql",
      baselineBlobId: "squashed",
      squashedThrough: "20261220131700",
      sourceCommit: "abc123",
    };

    it("accepts the squash: the pinned baseline and the squashed migrations deleted", () => {
      expect(
        checkMigrationsAgainstBase(
          base,
          [{ name: "20260422000000_init.sql", blobId: "squashed" }],
          squash,
        ),
      ).toEqual([]);
    });

    it("still rejects a baseline other than the pinned one", () => {
      expect(
        codes(
          checkMigrationsAgainstBase(
            base,
            [{ name: "20260422000000_init.sql", blobId: "something-else" }],
            squash,
          ),
        ),
      ).toEqual(["modified:20260422000000_init.sql"]);
    });

    it("still rejects deleting the baseline, editing a squashed migration, or deleting a later one", () => {
      const later = { name: "20261220131800_after_squash.sql", blobId: "c" };
      expect(
        codes(
          checkMigrationsAgainstBase(
            [...base, later],
            [{ name: "20261220131700_latest.sql", blobId: "edited" }],
            squash,
          ),
        ),
      ).toEqual([
        "deleted:20260422000000_init.sql",
        "modified:20261220131700_latest.sql",
        "deleted:20261220131800_after_squash.sql",
      ]);
    });

    it("has no effect once the squash is on the base branch", () => {
      const squashedBase = [{ name: "20260422000000_init.sql", blobId: "squashed" }];
      expect(
        codes(
          checkMigrationsAgainstBase(
            squashedBase,
            [{ name: "20260422000000_init.sql", blobId: "edited-later" }],
            squash,
          ),
        ),
      ).toEqual(["modified:20260422000000_init.sql"]);
      expect(
        checkMigrationsAgainstBase(
          squashedBase,
          [...squashedBase, { name: "20261210000000_next.sql", blobId: "d" }],
          squash,
        ),
      ).toEqual([]);
    });

    it("rejects deleting a migration added after the squash, even one versioned before squashedThrough", () => {
      const squashedBase = [
        { name: "20260422000000_init.sql", blobId: "squashed" },
        { name: "20261211000000_new_feature.sql", blobId: "e" },
      ];
      expect(codes(checkMigrationsAgainstBase(squashedBase, [squashedBase[0]!], squash))).toEqual([
        "deleted:20261211000000_new_feature.sql",
      ]);
    });
  });

  it("accepts any well-formed addition when the base has no migrations", () => {
    expect(
      checkMigrationsAgainstBase([], [{ name: "20200101000000_first.sql", blobId: "a" }]),
    ).toEqual([]);
  });
});

describe("parseMigrationSquash", () => {
  const valid = {
    baseline: "20260422000000_init.sql",
    baselineBlobId: "0123abcd",
    squashedThrough: "20261220183200",
    sourceCommit: "01bd65a4be1f",
  };

  it("reads a valid manifest", () => {
    expect(parseMigrationSquash(JSON.stringify(valid))).toEqual(valid);
  });

  it("rejects missing fields and malformed versions", () => {
    expect(() => parseMigrationSquash(JSON.stringify({ ...valid, baselineBlobId: "" }))).toThrow(
      /baselineBlobId/,
    );
    expect(() => parseMigrationSquash(JSON.stringify({ ...valid, baseline: "init.sql" }))).toThrow(
      /baseline must be/,
    );
    expect(() =>
      parseMigrationSquash(JSON.stringify({ ...valid, squashedThrough: "20261340000000" })),
    ).toThrow(/squashedThrough/);
  });
});

describe("squawkDiagnostics", () => {
  it("reports each finding with its 1-based line, rule, and how to waive it", () => {
    const report = JSON.stringify([
      {
        file: "supabase/migrations/20990101000000_drop_column.sql",
        line: 2,
        column: 23,
        level: "Warning",
        message: "dropping a column may break existing clients",
        note: null,
        help: null,
        rule_name: "ban-drop-column",
      },
    ]);
    const [diagnostic, ...rest] = squawkDiagnostics(report);
    expect(rest).toEqual([]);
    expect(diagnostic.code).toBe("lint");
    expect(diagnostic.file).toBe("20990101000000_drop_column.sql");
    expect(diagnostic.message).toContain("20990101000000_drop_column.sql:3 [ban-drop-column]");
    expect(diagnostic.message).toContain("-- squawk-ignore ban-drop-column");
  });

  it("accepts an empty report", () => {
    expect(squawkDiagnostics("[]")).toEqual([]);
    expect(squawkDiagnostics("")).toEqual([]);
  });

  it("throws on output that is not squawk's report, so a broken linter never passes", () => {
    expect(() => squawkDiagnostics("error: could not parse config")).toThrow();
    expect(() => squawkDiagnostics(JSON.stringify([{ file: "a.sql" }]))).toThrow(
      "squawk did not return its JSON report.",
    );
  });
});

describe("checkLintIgnoreReasons", () => {
  const file = "20990101000000_retire_column.sql";

  it("accepts directives under a comment that explains them", () => {
    const sql = [
      "set lock_timeout = '5s';",
      "-- No reader has used this column since the 2026-11 release.",
      "-- squawk-ignore ban-drop-column",
      "alter table public.sessions drop column legacy_note;",
      "-- Both constraints are replaced in the same transaction below.",
      "-- squawk-ignore ban-drop-constraint",
      "-- squawk-ignore constraint-missing-not-valid",
      "alter table public.sessions drop constraint a, add constraint b check (true);",
    ].join("\n");
    expect(checkLintIgnoreReasons(file, sql)).toEqual([]);
  });

  it("rejects directives with no reason above them", () => {
    const sql = [
      "set lock_timeout = '5s';",
      "-- squawk-ignore ban-drop-column",
      "alter table public.sessions drop column legacy_note;",
      "",
      "-- squawk-ignore ban-drop-table",
      "drop table public.retired;",
      "--",
      "/* squawk-ignore ban-drop-function */ drop function public.retired();",
    ].join("\n");
    expect(
      checkLintIgnoreReasons(file, sql).map(({ code, message }) => [code, message.split(" ")[0]]),
    ).toEqual([
      ["unexplained-lint-ignore", `${file}:2`],
      ["unexplained-lint-ignore", `${file}:5`],
      ["unexplained-lint-ignore", `${file}:8`],
    ]);
  });

  it("ignores text that only mentions squawk-ignore inside a statement", () => {
    expect(checkLintIgnoreReasons(file, "select 'squawk-ignore ban-drop-table';")).toEqual([]);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: generate }));

import {
  checkDbTypesDrift,
  generatedDatabaseTypesPath,
} from "../../../scripts/check-db-types-drift";

describe("generated database types check", () => {
  let directory: string;
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "wallie-types-drift-"));
    mkdirSync(dirname(join(directory, generatedDatabaseTypesPath)), { recursive: true });
  });
  afterAll(() => rmSync(directory, { force: true, recursive: true }));

  // Fix: c502dbfd (#556)
  it("passes exactly when the committed file is identical to the types generated from the schema", () => {
    const name = fc.stringMatching(/^[a-z][a-z_]{0,8}$/);
    const projection = fc
      .dictionary(name, fc.constantFrom("string", "number", "boolean | null"), { maxKeys: 5 })
      .map(
        (columns) =>
          `export type Database = {\n  Row: {\n${Object.entries(columns)
            .map(([column, type]) => `    ${column}: ${type};\n`)
            .join("")}  };\n};\n`,
      );
    type Edit = (text: string, at: number, inserted: string) => string;
    const edits: Record<string, Edit> = {
      "a changed character": (text, at, inserted) =>
        text.slice(0, at) + inserted + text.slice(at + 1),
      "an added line": (text, at, inserted) => text.replace(/\n {2}\};/, `\n    ${inserted}: x;$&`),
      "a missing final newline": (text) => text.trimEnd(),
      "a removed line": (text) => text.replace(/\n[^\n]*\n(?=\};)/, "\n"),
      "an extra blank line": (text) => `${text}\n`,
      "other line endings": (text) => text.replaceAll("\n", "\r\n"),
      nothing: (text) => text,
    };
    const verdicts = new Set<number>();
    fc.assert(
      fc.property(
        projection,
        fc.constantFrom(...Object.keys(edits)),
        fc.nat(),
        fc.constantFrom("Z", "é", " ", "\t"),
        fc.boolean(),
        (generated, edit, position, inserted, commitIsStale) => {
          // Edits stay after the header, so both sides are valid type files.
          const header = "export type Database = {".length;
          const edited = edits[edit](
            generated,
            header + (position % (generated.length - header)),
            inserted,
          );
          const [committed, fromSchema] = commitIsStale ? [edited, generated] : [generated, edited];
          const file = join(directory, generatedDatabaseTypesPath);
          writeFileSync(file, committed);
          generate.mockReturnValue(fromSchema);

          const { exitCode } = checkDbTypesDrift(directory);
          verdicts.add(exitCode);
          expect(exitCode, edit).toBe(
            Buffer.from(committed).equals(Buffer.from(fromSchema)) ? 0 : 1,
          );
          expect(readFileSync(file, "utf8")).toBe(committed);
        },
      ),
      { numRuns: 300 },
    );
    expect([...verdicts].sort()).toEqual([0, 1]);
  });
});

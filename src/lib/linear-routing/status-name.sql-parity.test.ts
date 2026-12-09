import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { normalizeLinearStatusName } from "./contracts";

// The reconciler classifies a Linear status with normalizeLinearStatusName();
// public.apply_linear_session_transition() decides the route again in SQL
// with internal.normalize_linear_status_name(). Migration 20261220182700
// introduced the helper so both normalize whitespace the same way. This test
// proves the helper's whitespace class is exactly the set JavaScript's trim()
// and \s strip, that TypeScript returns what the pgTAP cases say SQL returns,
// and that the transition RPC is its previous body with only the two
// normalization expressions replaced.
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrations = join(root, "supabase/migrations");
const replacement = "20261220182700_normalize_linear_status_whitespace.sql";
const previous = "20261116021941_persist_linear_route_stage_identity.sql";
const transition = "public.apply_linear_session_transition";
const substitutions = [
  [
    "lower(regexp_replace(btrim(p_status_name), '\\s+', ' ', 'g'))",
    "internal.normalize_linear_status_name(p_status_name)",
  ],
  [
    "lower(regexp_replace(btrim(name), '\\s+', ' ', 'g'))",
    "internal.normalize_linear_status_name(name)",
  ],
] as const;

function functionBody(file: string, name: string) {
  const source = readFileSync(join(migrations, file), "utf8");
  const header = `CREATE OR REPLACE FUNCTION ${name}(`;
  const bodies: string[] = [];
  for (let start = source.indexOf(header); start >= 0; start = source.indexOf(header, start + 1)) {
    const end = source.indexOf("\n$function$;\n", start);
    if (end < 0) throw new Error(`Unterminated ${name} in ${file}.`);
    bodies.push(source.slice(start, end + "\n$function$;\n".length));
  }
  if (bodies.length !== 1)
    throw new Error(`Expected one ${name} in ${file}, found ${bodies.length}.`);
  return bodies[0]!;
}

function latestDefinition(name: string) {
  const pattern = new RegExp(`create (or replace )?function ${name.replace(".", "\\.")}\\(`, "i");
  return readdirSync(migrations)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()
    .filter((entry) => pattern.test(readFileSync(join(migrations, entry), "utf8")))
    .at(-1);
}

function helperWhitespaceClasses() {
  const source = readFileSync(join(migrations, replacement), "utf8");
  const helper = source.match(
    /create function internal\.normalize_linear_status_name\(p_status_name text\)[\s\S]*?\n\$\$;/,
  )?.[0];
  if (!helper) throw new Error("The normalization helper is missing.");
  return [...helper.matchAll(/\[((?:\\u[0-9a-f]{4}(?:-\\u[0-9a-f]{4})?)+)\]/g)].map(([, body]) => {
    const codePoints = new Set<number>();
    for (const [, from, to] of body!.matchAll(/\\u([0-9a-f]{4})(?:-\\u([0-9a-f]{4}))?/g)) {
      const start = Number.parseInt(from!, 16);
      const end = to ? Number.parseInt(to, 16) : start;
      for (let codePoint = start; codePoint <= end; codePoint++) codePoints.add(codePoint);
    }
    return [...codePoints].sort((left, right) => left - right);
  });
}

function pgTapCases() {
  const source = readFileSync(
    join(root, "supabase/tests/linear_status_name_normalization.sql"),
    "utf8",
  );
  const block = source.match(
    /-- linear-status-cases:begin\n([\s\S]*?)\n\s*-- linear-status-cases:end/,
  )?.[1];
  if (!block) throw new Error("The pgTAP Linear status case markers are missing.");
  const decode = (literal: string) => JSON.parse(`"${literal}"`) as string;
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const row = line.match(/^\(E'([^'"]*)', E?'([^'"]*)'\),?$/);
      if (!row) throw new Error(`Unrecognized Linear status case: ${line}`);
      return { expected: decode(row[2]!), input: decode(row[1]!) };
    });
}

describe("Linear status name SQL parity", () => {
  it("uses exactly JavaScript's whitespace set for trimming and collapsing", () => {
    const javascriptWhitespace: number[] = [];
    for (let codePoint = 0; codePoint <= 0xffff; codePoint++) {
      const character = String.fromCharCode(codePoint);
      const isWhitespace = /^\s$/.test(character);
      expect(character.trim() === "").toBe(isWhitespace);
      if (isWhitespace) javascriptWhitespace.push(codePoint);
    }
    const classes = helperWhitespaceClasses();
    expect(classes).toHaveLength(3);
    for (const codePoints of classes) expect(codePoints).toEqual(javascriptWhitespace);
  });

  const cases = pgTapCases();
  it.each(cases.map((entry) => [JSON.stringify(entry.input), entry] as const))(
    "normalizes %s as the pgTAP case expects",
    (_label, { expected, input }) => {
      expect(normalizeLinearStatusName(input)).toBe(expected);
    },
  );

  it("covers tabs, NBSP, line terminators, and whitespace-only names", () => {
    const inputs = cases.map((entry) => entry.input).join("");
    for (const character of ["\t", "\n", "\r", " ", "﻿", " ", "　"]) {
      expect(inputs).toContain(character);
    }
    expect(cases.some((entry) => entry.expected === "")).toBe(true);
  });

  it("redefines the transition RPC with only the normalization substituted", () => {
    expect(latestDefinition(transition)).toBe(replacement);
    let expected = functionBody(previous, transition);
    for (const [before, after] of substitutions) {
      expect(expected.split(before)).toHaveLength(2);
      expected = expected.replace(before, after);
    }
    expect(functionBody(replacement, transition)).toBe(expected);
  });
});

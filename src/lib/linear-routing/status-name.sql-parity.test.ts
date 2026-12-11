import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { latestRoutine } from "../../../test/support/migration-sql";

import { normalizeLinearStatusName } from "./contracts";

// The reconciler classifies a Linear status with normalizeLinearStatusName();
// public.apply_linear_session_transition() decides the route again in SQL
// with internal.normalize_linear_status_name(), so both normalize whitespace
// the same way. This test proves the helper's whitespace class is exactly the
// set JavaScript's trim() and \s strip, that TypeScript returns what the pgTAP
// cases say SQL returns, and that the transition RPC normalizes only through
// the helper.
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function helperWhitespaceClasses() {
  const helper = latestRoutine("internal.normalize_linear_status_name").statement;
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

  it("normalizes status names in the transition RPC only through the helper", () => {
    const { body } = latestRoutine("public.apply_linear_session_transition");
    expect(body.split("internal.normalize_linear_status_name(")).toHaveLength(3);
    expect(body).not.toMatch(/regexp_replace\(\s*btrim\(/);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FOREMAN_MODELS, FOREMAN_OPENROUTER_DENYLIST } from "./foreman-provider-route";

// `supabase/tests/factory_workflow_foreman.sql` proves that the database rows in
// `internal.factory_workflow_foreman_models` and
// `internal.factory_workflow_foreman_model_denylist` equal literal arrays. This
// test proves that the same literals equal `FOREMAN_MODELS` and
// `FOREMAN_OPENROUTER_DENYLIST`, so the TypeScript mirrors and the database
// cannot drift apart unnoticed: changing one without the other fails either
// Vitest or pgTAP.
const pgTapPath = join(process.cwd(), "supabase/tests/factory_workflow_foreman.sql");
const registryLabel =
  "'the foreman model registry matches FOREMAN_MODELS in foreman-provider-route.ts'";
const denylistLabel =
  "'the foreman OpenRouter denylist matches FOREMAN_OPENROUTER_DENYLIST in foreman-provider-route.ts'";

function pgTapArray(assertionLabel: string): string[] {
  const sql = readFileSync(pgTapPath, "utf8");
  const end = sql.indexOf(assertionLabel);
  expect(end, "the pgTAP registry assertion is missing").toBeGreaterThan(0);
  const start = sql.lastIndexOf("array[", end);
  const close = sql.indexOf("]", start);
  expect(start, "the pgTAP registry assertion has no array literal").toBeGreaterThan(0);
  expect(close).toBeLessThan(end);
  const literal = sql.slice(start + "array[".length, close);
  const entries = [...literal.matchAll(/'([^']*)'/g)].map((match) => match[1]);
  // Every element is a quoted literal; nothing else may sit between the commas.
  expect(literal.replace(/'[^']*'/g, "").replace(/[\s,]/g, "")).toBe("");
  return entries;
}

describe("foreman model registry drift", () => {
  it("lists exactly FOREMAN_MODELS in the pgTAP registry expectation", () => {
    const expected = Object.entries(FOREMAN_MODELS).flatMap(([provider, models]) =>
      models.map((model) => `${provider}:${model}`),
    );
    expect([...pgTapArray(registryLabel)].sort()).toEqual([...expected].sort());
  });

  it("lists exactly FOREMAN_OPENROUTER_DENYLIST in the pgTAP denylist expectation", () => {
    expect([...pgTapArray(denylistLabel)].sort()).toEqual([...FOREMAN_OPENROUTER_DENYLIST].sort());
  });
});

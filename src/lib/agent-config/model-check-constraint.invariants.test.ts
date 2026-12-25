import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AGENT_MODEL_RECOMMENDATIONS } from "./model-recommendations";
import { parseAgentConfigValue } from "./contracts";

const MIGRATIONS = path.resolve(process.cwd(), "supabase/migrations");
const CONSTRAINT = "workspace_agent_config_value_json_known_keys";

/** The database's `agent_model` rule, read from the last migration that defines the constraint. */
function readModelCheck() {
  const definitions = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(path.join(MIGRATIONS, name), "utf8"))
    .flatMap((sql) => sql.split(new RegExp(`constraint\\s+${CONSTRAINT}\\s+check`, "i")).slice(1));
  const branch = /when\s+'agent_model'(?:::text)?\s+then([\s\S]*?)\n\s*(?:when\s|else\s)/i.exec(
    definitions.at(-1) ?? "",
  )?.[1];
  if (!branch) throw new Error(`No agent_model rule found in ${CONSTRAINT}.`);

  const patterns = [...branch.matchAll(/~\s*'([^']+)'/g)].map((match) => new RegExp(match[1]!));
  // Anything beyond "a string, 1 to 100 long, matching one of the patterns" needs a new reader.
  const rule = branch
    .replace(/~\s*'[^']+'/g, "~ PATTERN")
    .replace(/::text(\[\])?|[()\s]/g, "")
    .toLowerCase()
    .replace(/>=1andlength.*?<=100/, "between1and100");
  const value = "value_json#>>'{}'";
  expect(rule).toBe(
    `jsonb_typeofvalue_json='string'andlength${value}between1and100and` +
      patterns.map(() => `${value}~pattern`).join("or"),
  );
  return (model: string) =>
    model.length >= 1 && model.length <= 100 && patterns.some((pattern) => pattern.test(model));
}

const slug = (maxLength: number) =>
  fc
    .array(fc.constantFrom(..."abcxyz0189._-"), { minLength: 1, maxLength })
    .map((characters) => characters.join(""));
const family = fc.constantFrom(
  "claude-",
  "gpt-",
  "o1",
  "o3",
  "o4",
  "auto",
  "composer-",
  "cursor-",
  "deepseek-",
  "gemini-",
  "grok-",
  "kimi-",
);
const typedModel = fc.oneof(
  fc.constantFrom(...Object.values(AGENT_MODEL_RECOMMENDATIONS).map(({ id }) => id)),
  fc.tuple(family, slug(99), fc.constantFrom("", "[1m]")).map((parts) => parts.join("")),
  fc
    .tuple(
      fc.oneof(fc.constantFrom("opencode", "opencode-go", "openrouter"), slug(30)),
      fc.constantFrom("/", "/~"),
      fc.array(slug(40), { minLength: 1, maxLength: 4 }),
    )
    .map(([provider, separator, segments]) => provider + separator + segments.join("/")),
);

describe("agent model CHECK constraint", () => {
  // Fix: a1cdbea3 (#395)
  it("accepts every model id that the settings validation accepts", () => {
    const databaseAccepts = readModelCheck();
    const accepted = { plain: 0, slashed: 0 };
    fc.assert(
      fc.property(typedModel, fc.constantFrom("", " "), (model, padding) => {
        const result = parseAgentConfigValue("agent_model", `${padding}${model}`);
        if (!result.ok) return;
        const saved = String(result.value);
        accepted[saved.includes("/") ? "slashed" : "plain"] += 1;
        expect(databaseAccepts(saved), `the database refuses ${saved}`).toBe(true);
      }),
      { numRuns: 2_000 },
    );
    expect(accepted.plain).toBeGreaterThan(100);
    expect(accepted.slashed).toBeGreaterThan(100);
  });
});

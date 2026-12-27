import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  analyzeTrustedPrompts,
  type TrustedPromptConfig,
} from "../../../scripts/verify-trusted-prompts";

type Value = { text: string; trusted: boolean };
type Call = { module: string; source: string; value: Value };

/** Each call is the only one in its own module, on a line the diagnostics name. */
function verifyProject(calls: readonly Call[], sources: TrustedPromptConfig["sources"]) {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), "wallie-trusted-prompts-")));
  try {
    const files: Record<string, string> = {
      "src/constants.ts": 'export const IMPORTED = "imported literal";\n',
      "src/prompt-safety.ts":
        "export function trustedPromptValue(source: string, value: string) {\n  return { source, value };\n}\n",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { module: "esnext", moduleResolution: "bundler", noLib: true, types: [] },
        include: ["src/**/*"],
      }),
    };
    for (const { module, source, value } of calls) {
      files[module] = `import { IMPORTED } from "./constants";
import { trustedPromptValue } from "./prompt-safety";
void IMPORTED;
declare function readFeedback(): string;
const LOCAL = "local literal";
const LINES = ["first", LOCAL];
const DERIVED = \`\${LOCAL} and \${LINES.join("; ")}\`;
export function render(session: { prompt: string; reviewed: string }, feedback: string, flag: boolean) {
  let rebound = "initial";
  rebound = feedback;
  const copied = session.prompt;
  const grown = ["first"];
  grown.push(feedback);
  return trustedPromptValue(${JSON.stringify(source)}, ${value.text});
}
`;
    }
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(dirname(join(projectRoot, path)), { recursive: true });
      writeFileSync(join(projectRoot, path), source);
    }
    return analyzeTrustedPrompts({
      config: { promptSafetyModule: "src/prompt-safety.ts", sourceRoots: ["src"], sources },
      projectRoot,
    }).diagnostics;
  } finally {
    rmSync(projectRoot, { force: true, recursive: true });
  }
}

const trustedLeaf = fc.oneof(
  fc.string({ maxLength: 12 }).map((text) => JSON.stringify(text)),
  fc.constantFrom("`plain template`", "LOCAL", "DERIVED", "IMPORTED", 'LINES.join("\\n")', "42"),
);
const untrustedLeaf = fc.constantFrom(
  "session.prompt",
  "feedback",
  "rebound",
  "copied",
  "readFeedback()",
  'grown.join("\\n")',
  '[feedback].join("")',
  "session.prompt.trim()",
);
const leaf = fc.oneof(
  { arbitrary: trustedLeaf.map((text) => ({ text, trusted: true })), weight: 3 },
  { arbitrary: untrustedLeaf.map((text) => ({ text, trusted: false })), weight: 1 },
);
const { value } = fc.letrec<{ value: Value }>((tie) => ({
  value: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    leaf,
    fc
      .tuple(tie("value"), tie("value"))
      .chain(([left, right]) =>
        fc
          .constantFrom(
            `\`before \${${left.text}} between \${${right.text}} after\``,
            `(${left.text} + ${right.text})`,
            `(flag ? ${left.text} : ${right.text})`,
            `[${left.text}, ${right.text}].join("\\n")`,
          )
          .map((text) => ({ text, trusted: left.trusted && right.trusted })),
      ),
  ),
}));

const modules = Array.from({ length: 24 }, (_, index) => `src/module-${index}.ts`);
const calls = fc
  .array(value, { maxLength: modules.length, minLength: modules.length })
  .map((values) => values.map((value, index) => ({ module: modules[index], value })));

describe("trusted prompt minting", () => {
  // Fix: 51c372aa (#1151)
  it("rejects exactly the values with a part that is not a literal or an unmutated const", () => {
    fc.assert(
      fc.property(calls, (list) => {
        const diagnostics = verifyProject(
          list.map((call) => ({ ...call, source: "wallie.policy" })),
          { "wallie.policy": { modules } },
        );
        expect(new Set(diagnostics.map(({ code }) => code))).toEqual(
          new Set(list.some(({ value }) => !value.trusted) ? ["untrusted-value"] : []),
        );
        const rejected = new Set(diagnostics.map(({ module }) => module));
        for (const { module, value } of list) {
          expect(rejected.has(module), value.text).toBe(!value.trusted);
        }
      }),
      { numRuns: 8 },
    );
  });

  // Fix: 51c372aa (#1151)
  it("rejects exactly the calls whose source is unmapped or not mapped to the calling module", () => {
    const sources = ["wallie.policy", "stage.slug", "agent.prompt", "unmapped"];
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom(...sources), fc.constantFrom(...sources, undefined)), {
          maxLength: modules.length,
          minLength: modules.length,
        }),
        (pairs) => {
          // Module n calls with `called` and is mapped to `mapped`.
          const mapped = (source: string) =>
            modules.filter((_, index) => pairs[index][1] === source);
          const config = Object.fromEntries(
            sources.slice(0, 3).map((source) => [source, { modules: mapped(source) }]),
          );
          const rejected = verifyProject(
            pairs.map(([source], index) => ({
              module: modules[index],
              source,
              value: { text: '"literal"', trusted: true },
            })),
            config,
          )
            .filter(({ code }) => code !== "stale-config-entry")
            .map(({ module }) => module);
          const expected = modules.filter(
            (_, index) => pairs[index][0] === "unmapped" || pairs[index][0] !== pairs[index][1],
          );
          expect(rejected.sort()).toEqual(expected.sort());
        },
      ),
      { numRuns: 8 },
    );
  });

  // Fix: 51c372aa (#1151)
  it("accepts an allowlisted expression only for its own source, module and exact text", () => {
    const fields = {
      expression: fc.constantFrom("session.reviewed", "session.prompt"),
      module: fc.constantFrom(...modules),
      source: fc.constantFrom("wallie.policy", "stage.slug"),
    };
    const place = fc.record(fields);
    fc.assert(
      fc.property(
        fc.uniqueArray(place, { maxLength: 8, minLength: 4, selector: ({ module }) => module }),
        // The entry matches one of the calls or differs from it in one or more fields.
        fc.tuple(fc.nat(), fc.oneof(fc.constant({}), fc.record(fields, { requiredKeys: [] }))),
        (list, [at, change]) => {
          const approved = { ...list[at % list.length], ...change };
          const rule = (source: string) => ({
            modules,
            trustedExpressions:
              approved.source === source
                ? [
                    {
                      expression: approved.expression,
                      module: approved.module,
                      reason: "Reviewed.",
                    },
                  ]
                : [],
          });
          const rejected = verifyProject(
            list.map((call) => ({
              ...call,
              value: { text: call.expression, trusted: false },
            })),
            { "stage.slug": rule("stage.slug"), "wallie.policy": rule("wallie.policy") },
          )
            .filter(({ code }) => code === "untrusted-value")
            .map(({ module }) => module);
          expect(rejected.sort()).toEqual(
            list
              .filter(
                ({ expression, module, source }) =>
                  expression !== approved.expression ||
                  module !== approved.module ||
                  source !== approved.source,
              )
              .map(({ module }) => module)
              .sort(),
          );
        },
      ),
      { numRuns: 15 },
    );
  });
});

import { execFileSync } from "node:child_process";

import { ESLint, type Linter } from "eslint";
import fc from "fast-check";
import ts from "typescript";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

let eslint: ESLint;
beforeAll(() => {
  eslint = new ESLint({ cwd: process.cwd() });
});

const segment = fc.oneof(
  fc.constantFrom("src", "plugins", "cache", "node", ".tmp", "scripts", "dist-x", "skills"),
  fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,11}$/),
);
const lintablePath = fc
  .tuple(
    fc.array(segment, { minLength: 1, maxLength: 5 }),
    fc.constantFrom("js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts"),
  )
  .map(([segments, extension]) => `${segments.join("/")}.${extension}`);

async function expectOnlyDirectoryIgnored(directory: string, sibling: string) {
  await fc.assert(
    fc.asyncProperty(lintablePath, async (path) => {
      expect(await eslint.isPathIgnored(`${directory}/${path}`), `${directory}/${path}`).toBe(true);
      expect(await eslint.isPathIgnored(`${sibling}/${path}`), `${sibling}/${path}`).toBe(false);
    }),
    { numRuns: 200 },
  );
}

describe("ESLint scope", () => {
  // Fix: de91d057 (#173)
  it("ignores every file below .codex, whatever its depth and extension, and no file below src/features", async () => {
    await expectOnlyDirectoryIgnored(".codex", "src/features");
  });

  // Fix: 9d7ec3b6 (#1164)
  it("ignores every file of every checkout below .claude/worktrees, and no file below .claude/hooks", async () => {
    await expectOnlyDirectoryIgnored(".claude/worktrees", ".claude/hooks");
  });

  it.each([".vercel", "test-results", ".playwright-mcp", ".pnpm-store"])(
    "ignores every file below %s, which a tool fills and .gitignore excludes, and no file below scripts",
    async (directory) => {
      await expectOnlyDirectoryIgnored(directory, "scripts");
    },
  );
});

type RuleWithDocs = { meta?: { docs?: { requiresTypeChecking?: boolean } } };

function enabledTypeAwareRules(config: Linter.Config) {
  return Object.entries(config.rules ?? {}).filter(([name, setting]) => {
    const severity = Array.isArray(setting) ? setting[0] : setting;
    if (severity === 0 || severity === "off" || !name.includes("/")) return false;
    const plugin = config.plugins?.[name.slice(0, name.lastIndexOf("/"))];
    const rule = plugin?.rules?.[name.slice(name.lastIndexOf("/") + 1)] as RuleWithDocs | undefined;
    return rule?.meta?.docs?.requiresTypeChecking === true;
  });
}

describe("ESLint type information", () => {
  afterEach(() => vi.restoreAllMocks());

  // Fix: 54a0e99c (#1062)
  it("asks the parser for a TypeScript program for a tracked file exactly when a type-aware rule is on for it", async () => {
    const files = execFileSync("git", ["ls-files", "*.ts", "*.tsx"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const wrong: string[] = [];
    let typed = 0;
    for (const file of files) {
      const config = (await eslint.calculateConfigForFile(file)) as Linter.Config | undefined;
      if (!config) continue; // ignored by ESLint
      const parserOptions: Linter.ParserOptions = config.languageOptions?.parserOptions ?? {};
      const asksForProgram = Boolean(
        parserOptions.projectService || parserOptions.project || parserOptions.programs,
      );
      const needsProgram = enabledTypeAwareRules(config).length > 0;
      if (needsProgram) typed += 1;
      if (asksForProgram !== needsProgram) wrong.push(file);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(typed).toBeGreaterThan(0);
    expect(typed).toBeLessThan(files.length);
  }, 60_000);

  // Fix: 54a0e99c (#1062)
  it("starts no TypeScript program for a file whose every rpc reference is a direct call or a member of a local object", async () => {
    // Every program starts by looking for a tsconfig and reading library files.
    const typeScriptReads = [vi.spyOn(ts.sys, "fileExists"), vi.spyOn(ts.sys, "readFile")];
    const readCount = () => typeScriptReads.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    const receiver = fc.constantFrom(
      "client",
      "admin.db",
      "getClient()",
      "this.client",
      "clients[0]",
    );
    const access = fc.constantFrom(".rpc", '["rpc"]', "?.rpc", "[`rpc`]", "!.rpc");
    const statement = fc.oneof(
      fc
        .tuple(receiver, access)
        .map(([target, member]) => `export const NAME = () => ${target}${member}("f", {});`),
      fc
        .tuple(receiver, access)
        .map(([target, member]) => `export const NAME = () => (${target}${member} as F)("f");`),
      fc.constant("const NAME = { rpc: () => 1 };\nvoid NAME.rpc;"),
      fc.constant("export const NAME = { rpc: 1, other: 2 };"),
      receiver.map((target) => `export const NAME = () => ${target}.from("sessions");`),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(statement, { minLength: 1, maxLength: 6 }), async (statements) => {
        const code = statements
          .map((text, index) => text.replaceAll("NAME", `value${index}`))
          .join("\n");
        const [result] = await eslint.lintText(code, { filePath: "src/lib/virtual-rpc.ts" });
        expect(result.messages.filter((message) => message.fatal)).toEqual([]);
        expect(readCount(), code).toBe(0);
      }),
      { numRuns: 40, examples: [[['export const NAME = () => client.rpc("f", {});']]] },
    );

    // The spies do see the lazy program as soon as one file needs types.
    await eslint.lintText("export const f = (client: never) => client.rpc;\n", {
      filePath: "src/lib/virtual-rpc.ts",
    });
    expect(readCount()).toBeGreaterThan(0);
  }, 60_000);
});

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { withoutRepositoryGitEnv } from "@/lib/verification/git-environment";

const directory = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const modules = await Promise.all(
  readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map(async (name) => ({
      file: name,
      exported: (await import(/* @vite-ignore */ join(directory, name))) as Record<string, unknown>,
    })),
);

function environmentKeys(value: unknown): string[] {
  let schema = value;
  while (schema instanceof z.ZodEffects) schema = schema.innerType();
  if (!(schema instanceof z.ZodObject)) return [];
  return Object.keys(schema.shape as z.ZodRawShape).filter((key) => /^[A-Z][A-Z0-9_]+$/.test(key));
}

const validated = modules.flatMap(({ file, exported }) =>
  Object.values(exported).flatMap((value) => environmentKeys(value).map((key) => ({ file, key }))),
);

// Set by the tool or system that starts the process, never by an operator.
const PLATFORM_KEYS = new Map([
  ["NODE_ENV", "set by Next.js, Vitest and the worker scripts"],
  ["PATH", "set by the operating system"],
  ["WALLIE_RUN_ENV_FILE", "set by Wallie inside a sandbox run"],
]);

/** Direct `process.env.KEY` and `process.env["KEY"]` reads in application code. */
const read = execFileSync(
  "git",
  ["ls-files", "src/*.ts", "src/*.tsx", "cloudflare/*.ts", "next.config.ts"],
  { cwd: root, encoding: "utf8", env: withoutRepositoryGitEnv(process.env) },
)
  .split("\n")
  .filter((file) => file && !/\.test\.tsx?$|^cloudflare\/tests\//.test(file))
  .flatMap((file) =>
    [
      ...readFileSync(join(root, file), "utf8").matchAll(
        /\bprocess\.env(?:\.|\[["'])([A-Z][A-Z0-9_]*)\b/g,
      ),
    ].map((match) => ({ file, key: match[1]! })),
  );

describe(".env.example", () => {
  // Fix: 75c66ee7 (#1156)
  it("documents every environment variable that application code reads directly or a src/env schema validates, except the named platform variables", () => {
    expect(validated.length).toBeGreaterThan(20);
    expect(read.length).toBeGreaterThan(5);

    const example = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
    // A commented assignment documents an optional variable.
    const documented = new Set(
      example.split("\n").flatMap((line) => /^(?:# ?)?([A-Z][A-Z0-9_]+)=/.exec(line)?.[1] ?? []),
    );
    const undocumented = [...validated, ...read].filter(
      ({ key }) => !documented.has(key) && !PLATFORM_KEYS.has(key),
    );
    expect(undocumented).toEqual([]);
  });
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import fc from "fast-check";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = process.cwd();
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  scripts: Record<string, string>;
};
const [program, ...workerArgs] = manifest.scripts.worker.split(/\s+/);
const entry = workerArgs[workerArgs.length - 1];
const nodeFlags = workerArgs.slice(0, -1);
const envFileFlags = nodeFlags.filter((flag) => flag.startsWith("--env-file"));

function isFile(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function resolveSource(importer: string, specifier: string) {
  const base = specifier.startsWith("@/")
    ? join(root, "src", specifier.slice(2))
    : resolve(dirname(importer), specifier);
  const found = ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"]
    .map((suffix) => base + suffix)
    .find(isFile);
  if (!found) throw new Error(`Cannot resolve ${specifier} from ${importer}`);
  return found;
}

/** Imports that remain at run time, static and dynamic. */
function runtimeImports(file: string) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    fileName: file,
  });
  return ts.preProcessFile(outputText, true, true).importedFiles.map(({ fileName }) => fileName);
}

function reachableModules(start: string) {
  const seen = new Set<string>();
  const queue = [start];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of runtimeImports(file)) {
      if (/^(?:@\/|\.)/.test(specifier)) queue.push(resolveSource(file, specifier));
    }
  }
  return [...seen];
}

describe("pnpm worker", () => {
  it("runs Node on the worker entry point", () => {
    expect([program, entry]).toEqual(["node", "src/worker/index.ts"]);
  });

  // Fix: c4dcb1dd (#69)
  it("can load every module the worker entry point reaches in plain Node with the script's own flags", () => {
    // Loading the entry point itself would start the daemon.
    const modules = reachableModules(join(root, entry)).filter(
      (file) => file !== join(root, entry),
    );
    expect(modules.length).toBeGreaterThan(100);
    const result = spawnSync(
      process.execPath,
      [
        ...nodeFlags.filter((flag) => !envFileFlags.includes(flag)),
        "--input-type=module",
        "--eval",
        `const { readFileSync } = await import("node:fs");
         const { pathToFileURL } = await import("node:url");
         const failed = [];
         for (const file of JSON.parse(readFileSync(0, "utf8"))) {
           try { await import(pathToFileURL(file).href); }
           catch (error) { failed.push(file + ": " + String(error.message).split("\\n")[0]); }
         }
         console.log("RESULT" + JSON.stringify(failed));
         process.exit(0);`,
      ],
      { cwd: root, encoding: "utf8", env: { NODE_ENV: "test" }, input: JSON.stringify(modules) },
    );
    const [, report] = /^RESULT(.*)$/m.exec(result.stdout) ?? [];
    expect(report, result.stderr).toBeDefined();
    const failed = JSON.parse(report) as string[];
    expect({ failed: failed.length, first: failed.slice(0, 3) }).toEqual({ failed: 0, first: [] });
  }, 60_000);

  describe("local environment", () => {
    let directory: string;
    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), "wallie-worker-env-"));
    });
    afterAll(() => rmSync(directory, { force: true, recursive: true }));

    // Fix: c4dcb1dd (#69)
    it("hands the worker every variable in .env.local, and starts without that file", () => {
      const name = fc.stringMatching(/^[A-Z][A-Z0-9_]{0,15}$/).map((text) => `WALLIE_T_${text}`);
      const value = fc.stringMatching(/^[A-Za-z0-9:/._=-]{1,30}$/);
      fc.assert(
        fc.property(
          fc.option(fc.dictionary(name, value, { minKeys: 1, maxKeys: 6 }), { nil: null }),
          (variables) => {
            const file = join(directory, ".env.local");
            rmSync(file, { force: true });
            if (variables) {
              writeFileSync(
                file,
                Object.entries(variables)
                  .map(([key, text]) => `${key}=${text}\n`)
                  .join(""),
              );
            }
            const result = spawnSync(
              process.execPath,
              [
                ...envFileFlags,
                "-p",
                'JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("WALLIE_T_"))))',
              ],
              { cwd: directory, encoding: "utf8", env: { NODE_ENV: "test" } },
            );
            expect(result.status, result.stderr).toBe(0);
            expect(JSON.parse(result.stdout)).toEqual({ ...variables });
          },
        ),
        { numRuns: 15, examples: [[{ WALLIE_T_A: "1" }], [null]] },
      );
    }, 30_000);
  });

  // Fix: 575740cd (#168)
  it("has every package that its preloads are, or import, in production dependencies", () => {
    const image = readFileSync(join(root, "docker/worker.Dockerfile"), "utf8");
    const imageCommand = JSON.parse(/^CMD (\[.*\])$/m.exec(image)![1]) as string[];
    const preloads = [workerArgs, imageCommand].flatMap((args) =>
      args.flatMap((arg, index) => (args[index - 1] === "--import" ? [arg] : [])),
    );
    expect(preloads.length).toBeGreaterThan(0);

    const packages = preloads
      .flatMap((preload) => {
        if (!preload.startsWith(".")) return [preload];
        const source = readFileSync(join(root, preload), "utf8");
        return [
          ...runtimeImports(join(root, preload)),
          ...[...source.matchAll(/import\.meta\.resolve\("([^"]+)"\)/g)].map((match) => match[1]),
        ];
      })
      .filter((specifier) => !/^(?:\.|node:)/.test(specifier))
      .map((specifier) => specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/"));
    expect(packages.length).toBeGreaterThan(0);
    expect([...new Set(packages)].filter((name) => !(name in manifest.dependencies))).toEqual([]);
  });
});

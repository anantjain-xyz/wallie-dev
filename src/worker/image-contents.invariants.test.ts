import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, matchesGlob, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const lines = (file: string) =>
  readFileSync(join(root, file), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

const dockerfile = lines("docker/worker.Dockerfile");
const finalStage = dockerfile.slice(dockerfile.findLastIndex((line) => line.startsWith("FROM ")));
const command = JSON.parse(
  finalStage.find((line) => line.startsWith("CMD "))!.slice(4),
) as string[];

/** Files under a relative or `@/` specifier; null for packages and Node modules. */
function resolveSource(importer: string, specifier: string) {
  if (!/^(?:@\/|\.)/.test(specifier)) return null;
  const base = specifier.startsWith("@/")
    ? join(root, "src", specifier.slice(2))
    : resolve(dirname(importer), specifier);
  const found = ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"]
    .map((suffix) => base + suffix)
    .find((path) => existsSync(path) && statSync(path).isFile());
  if (!found) throw new Error(`Cannot resolve ${specifier} from ${importer}`);
  return found;
}

/** Every repository file the image's command loads, by static or dynamic import. */
function modulesOfTheWorker() {
  const seen = new Set<string>();
  const queue = command
    .filter((argument) => /^(?:\.\/)?(?:src|scripts)\//.test(argument))
    .map((argument) => join(root, argument));
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
      fileName: file,
    });
    for (const { fileName } of ts.preProcessFile(outputText, true, true).importedFiles) {
      const found = resolveSource(file, fileName);
      if (found) queue.push(found);
    }
  }
  return [...seen].map((file) => relative(root, file)).sort();
}

/** Docker's rule: the last pattern that matches a file, or a folder it is in, decides. */
function inBuildContext(file: string) {
  const parts = file.split("/");
  const paths = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  let included = true;
  for (const line of lines("docker/worker.Dockerfile.dockerignore")) {
    const pattern = line.replace(/^!/, "").replace(/\/$/, "");
    if (paths.some((path) => matchesGlob(path, pattern))) included = line.startsWith("!");
  }
  return included;
}

const copied = finalStage
  .filter((line) => line.startsWith("COPY ") && !line.includes("--from="))
  .flatMap((line) =>
    line
      .split(/\s+/)
      .slice(1)
      .filter((word) => !word.startsWith("--"))
      .slice(0, -1),
  );

describe("the worker image", () => {
  // Fix: c502dbfd (#556)
  // Fix: e3a2e0d8 (#386)
  it("is built from every repository module its command loads, so a change to any of them changes the image", () => {
    const modules = modulesOfTheWorker();
    expect(modules).toEqual(
      expect.arrayContaining(["src/worker/index.ts", "scripts/register-server-only.mjs"]),
    );
    expect(modules.length).toBeGreaterThan(100);
    const missing = modules.filter(
      (file) =>
        !inBuildContext(file) ||
        !copied.some((source) => file === source || file.startsWith(`${source}/`)),
    );
    expect(missing).toEqual([]);
  }, 30_000);
});

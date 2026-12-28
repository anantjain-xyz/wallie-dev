import { readFileSync } from "node:fs";
import { join, matchesGlob, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { reachableModules } from "../../test/support/runtime-modules";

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

/** Every repository file the image's command loads, by static or dynamic import. */
function modulesOfTheWorker() {
  const files = command
    .filter((argument) => /^(?:\.\/)?(?:src|scripts)\//.test(argument))
    .flatMap((argument) => reachableModules(join(root, argument)));
  return [...new Set(files)].map((file) => relative(root, file)).sort();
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

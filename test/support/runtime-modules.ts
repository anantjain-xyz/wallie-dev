import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import ts from "typescript";

function isFile(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function resolveSource(importer: string, specifier: string) {
  const base = specifier.startsWith("@/")
    ? join(process.cwd(), "src", specifier.slice(2))
    : resolve(dirname(importer), specifier);
  const found = ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"]
    .map((suffix) => base + suffix)
    .find(isFile);
  if (!found) throw new Error(`Cannot resolve ${specifier} from ${importer}`);
  return found;
}

/** Imports that remain at run time, static and dynamic. */
export function runtimeImports(file: string) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    fileName: file,
  });
  return ts.preProcessFile(outputText, true, true).importedFiles.map(({ fileName }) => fileName);
}

/** The module itself and every repository module it loads at run time, as absolute paths. */
export function reachableModules(start: string) {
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

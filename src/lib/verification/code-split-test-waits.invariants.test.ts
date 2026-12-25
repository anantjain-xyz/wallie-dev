import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** Resolves an import between source files; null for a package. */
function resolveImport(from: string, specifier: string) {
  const base = specifier.startsWith("@/")
    ? path.join("src", specifier.slice(2))
    : specifier.startsWith(".")
      ? path.join(path.dirname(from), specifier)
      : null;
  if (!base) return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
  return candidates.find((file) => /\.tsx?$/.test(file) && existsSync(file)) ?? null;
}

type Source = { lazy: { index: number; target: string }[]; loaded: string[]; text: string };

const sources = new Map<string, Source>();

function source(file: string): Source {
  const known = sources.get(file);
  if (known) return known;
  const text = readFileSync(file, "utf8");
  const targets = (pattern: RegExp) =>
    [...text.matchAll(pattern)].flatMap(({ 1: specifier, index }) => {
      const target = resolveImport(file, specifier!);
      return target ? { index, target } : [];
    });
  const entry = {
    lazy: targets(/\bimport\(\s*"([^"]+)"\s*,?\s*\)/g),
    loaded: targets(/^(?:import|export)\s(?!type\s)[^;]*?"([^"]+)";$/gm).map(
      ({ target }) => target,
    ),
    text,
  };
  sources.set(file, entry);
  return entry;
}

/** Every module that loading `roots` loads, without the mocked ones. */
function loadedWith(roots: string[], mocked: Set<string>) {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file) || mocked.has(file)) continue;
    seen.add(file);
    queue.push(...source(file).loaded);
  }
  return seen;
}

/** The arguments of each `findBy…` and `waitFor` call. */
function waits(text: string) {
  return [...text.matchAll(/\b(?:find(?:All)?By\w+|waitFor)\(/g)].map((match) => {
    const start = match.index + match[0].length;
    let end = start;
    for (let depth = 1; depth && end < text.length; end += 1) {
      if (text[end] === "(") depth += 1;
      if (text[end] === ")") depth -= 1;
    }
    const line = text.slice(0, start).split("\n").length;
    return { args: text.slice(start, end - 1), index: match.index, line, query: match[0] };
  });
}

/** Each text, quoted or as a pattern, that a wait names, as tests on a module's source. */
function namedTexts(args: string) {
  const quoted = [...args.matchAll(/"([^"\n]*[A-Z ][^"\n]*)"/g)].map(([, words]) => ({
    isIn: (text: string) => text.includes(words!),
    // A longer sentence that only mentions the words doesn't satisfy the wait.
    isWholeIn: (text: string) =>
      text.includes(`"${words}"`) || text.replace(/\s*([<>])\s*/g, "$1").includes(`>${words}<`),
  }));
  const patterns = [...args.matchAll(/(?<=^|[\s(:,])\/((?:\\.|[^/\n])+)\/([a-z]*)/g)].map(
    ([, body, flags]) => {
      const pattern = new RegExp(body!, flags!.replace("g", ""));
      const isIn = (text: string) => pattern.test(text);
      return { isIn, isWholeIn: isIn };
    },
  );
  return [...quoted, ...patterns];
}

/** Waits for a text or a name that isn't written in the call, so nothing here can judge them. */
function unreadableWaits(test: string) {
  return waits(source(test).text).flatMap(({ args, line, query }) => {
    const givesText =
      query.startsWith("find") && (!query.includes("Role") || /\bname\b/.test(args));
    return givesText && !namedTexts(args).length ? { line, test } : [];
  });
}

/** The waits of one test for text that only a code-split module can render. */
function codeSplitWaits(test: string) {
  const { lazy, text } = source(test);
  const mocked = new Set(
    [...text.matchAll(/\bvi\.mock\(\s*(?:import\()?"([^"]+)"/g)].flatMap(
      (match) => resolveImport(test, match[1]!) ?? [],
    ),
  );
  const upFront = loadedWith([test], mocked);
  const preloads = lazy.map(({ index, target }) => ({
    index,
    modules: loadedWith([target], mocked),
  }));
  const splitRoots = [...upFront].flatMap((file) => (file === test ? [] : source(file).lazy));
  const split = [
    ...loadedWith(
      splitRoots.map(({ target }) => target),
      mocked,
    ),
  ].filter((file) => !upFront.has(file));
  const rendersNow = [...upFront].filter((file) => file !== test);
  return waits(text).flatMap(({ args, index, line }) =>
    namedTexts(args).flatMap(({ isIn, isWholeIn }) => {
      const owners = split.filter((file) => isIn(source(file).text));
      if (!owners.length || rendersNow.some((file) => isWholeIn(source(file).text))) return [];
      const bounded = /\btimeout:/.test(args);
      const loadedFirst = preloads.some(
        (preload) => preload.index < index && owners.some((file) => preload.modules.has(file)),
      );
      return { line, safe: bounded || loadedFirst, test };
    }),
  );
}

describe("onboarding tests", () => {
  // Fix: 251d42b7 (#1272)
  it("load a code-split component before they wait for text only it renders, or set that wait's own timeout", () => {
    const root = "src/features/onboarding";
    const tests = readdirSync(root, { encoding: "utf8", recursive: true })
      .filter((file) => /\.test\.tsx?$/u.test(file))
      .map((file) => `${root}/${file}`);
    expect(tests.flatMap(unreadableWaits)).toEqual([]);
    const found = tests.flatMap(codeSplitWaits);
    // The Agent step's Codex panel is code-split and awaited today; finding none is a broken scan.
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(({ safe }) => !safe)).toEqual([]);
  });
});

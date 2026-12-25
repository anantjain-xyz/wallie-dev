import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { siteConfig } from "@/lib/site-config";

import { LandingPage } from "./landing-page";
import { scenario } from "./scenario";

const root = process.cwd();
const filesIn = (folder: string, extension: string) =>
  readdirSync(join(root, folder), { encoding: "utf8", recursive: true })
    .filter((file) => file.endsWith(extension))
    .map((file) => `${folder}/${file}`)
    .sort();
const read = (file: string) => readFileSync(join(root, file), "utf8");

/** Slugs of the stages new workspaces get, from the last migration that defines the seed. */
function seededStages() {
  const definition = filesIn("supabase/migrations", ".sql")
    .flatMap((file) => [
      ...read(file).matchAll(
        /FUNCTION\s+internal\.default_pipeline_stages\(\)[\s\S]*?AS (\$\w*\$)([\s\S]*?)\1/gi,
      ),
    ])
    .at(-1)![2];
  return [...definition.matchAll(/\(\s*\d+,\s*'([a-z-]+)',/g)].map(([, slug]) => slug);
}

/** Every "default a → b → c" or "seeded with a → b → c". */
function defaultSequences(text: string) {
  return [
    ...text.matchAll(/\b(?:default|seeded with|starter)\s+`?([a-z]+(?: ?(?:→|->) ?[a-z]+)+)/gi),
  ].map(([, sequence]) => sequence.toLowerCase().split(/ ?(?:→|->) ?/));
}

/** Every "a, b, and c stages". */
function listedStages(text: string) {
  return [...text.matchAll(/((?:[a-z]+, )+(?:(?:and|or) )?[a-z]+) stages\b/gi)].map(([, list]) =>
    list.toLowerCase().split(/, (?:(?:and|or) )?/),
  );
}

const visibleText = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("default stage names in product copy", () => {
  // Fix: 780dd5eb
  it("are the seeded stages, in order, wherever the README, AGENTS.md or docs spell them out", () => {
    const files = ["README.md", "AGENTS.md", ...filesIn("docs", ".md")];
    const named = files.flatMap((file) =>
      defaultSequences(read(file)).map((stages) => ({ file, stages })),
    );
    expect(new Set(named.map(({ file }) => file))).toContain("README.md");
    expect(named).toEqual(named.map(({ file }) => ({ file, stages: seededStages() })));
  });

  // Fix: 780dd5eb
  it.each([
    ["site metadata", () => Object.values(siteConfig).join("\n")],
    ["landing page", () => visibleText(renderToStaticMarkup(<LandingPage />))],
  ])(
    "are the seeded stages in the sample factory and in any list of stages in the %s",
    (_, copy) => {
      const seed = seededStages();
      // The landing tour's sample factory stands for a new workspace's factory.
      expect(scenario.stages.map(({ name }) => name.toLowerCase())).toEqual(seed);
      const named = [...defaultSequences(copy()), ...listedStages(copy())];
      expect(named).toEqual(named.map(() => seed));
    },
  );
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CURRENT_WALLIE_SKILL_VERSION } from "@/lib/repo-onboarding/contracts";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_FILES,
  UPGRADABLE_WALLIE_LEGACY_FILES,
} from "./skills";

const migrations = fileURLToPath(new URL("../../../supabase/migrations", import.meta.url));

const provisionDefinition =
  /create (?:or replace )?function internal\.provision_factory_builtin_skills\([^)]*\)[\s\S]*?\bas (\$\w*\$)([\s\S]*?)\1;/gi;
const migrationSources = readdirSync(migrations)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => readFileSync(join(migrations, file), "utf8"));

/** The rows of internal.provision_factory_builtin_skills in every migration that defines it, oldest first. */
function provisionedSkills() {
  return migrationSources
    .flatMap((source) => [...source.matchAll(provisionDefinition)])
    .map(([, , body]) =>
      [...body!.matchAll(/\('([^']+)', '([^']+)', \$skill\$([\s\S]*?)\$skill\$\)/g)].map(
        ([, slug, sourceRef, content]) => ({ slug, sourceRef, content }),
      ),
    );
}

const history = provisionedSkills();
const provisioned = history.at(-1) ?? [];
const retiredSlugs = RETIRED_WALLIE_SKILL_FILES.map(({ path }) => path.split("/").at(-2)!);
const everySlug = [
  ...new Set([
    ...DEFAULT_WALLIE_SKILLS.map((skill) => skill.name),
    ...retiredSlugs,
    ...provisioned.map((skill) => skill.slug),
  ]),
];

describe("skills the database gives a new factory", () => {
  // Fix: 006770e3 (#1171)
  it("match the current onboarding skill byte for byte, or are absent, for every skill ever shipped", () => {
    expect(everySlug.length).toBeGreaterThan(DEFAULT_WALLIE_SKILLS.length);
    for (const slug of everySlug) {
      const current = DEFAULT_WALLIE_SKILLS.filter((skill) => skill.name === slug);
      expect(
        provisioned.filter((skill) => skill.slug === slug),
        slug,
      ).toEqual(
        current.map((skill) => ({
          slug,
          sourceRef: `wallie-onboarding/v${CURRENT_WALLIE_SKILL_VERSION}/${skill.path}`,
          content: skill.content,
        })),
      );
    }
  });
});

describe("skills the database gives an existing factory", () => {
  it("are refreshed by the migration that last changed their text", () => {
    const latest = migrationSources.findLast((source) => source.search(provisionDefinition) >= 0);
    // A generated baseline has no factories to refresh.
    if (latest === migrationSources[0]) return;
    expect(latest?.replace(provisionDefinition, "")).toMatch(
      /select internal\.provision_factory_builtin_skills\(workspace_id, id\)\s+from public\.factories\b/,
    );
  });
});

describe("the text of a skill Wallie shipped before", () => {
  it("is known to setup, which updates or removes it instead of reporting a conflict", () => {
    const known = [
      ...DEFAULT_WALLIE_SKILLS,
      ...UPGRADABLE_WALLIE_LEGACY_FILES,
      ...RETIRED_WALLIE_SKILL_FILES,
    ].map(({ content, path }) => `${path}\n${content}`);
    const shipped = history.flat();
    expect(shipped.length).toBeGreaterThan(0);
    for (const { slug, content } of shipped)
      expect(known, slug).toContain(`.agents/skills/${slug}/SKILL.md\n${content}`);
  });
});

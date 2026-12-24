import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_WALLIE_SKILLS, RETIRED_WALLIE_SKILL_FILES, WALLIE_SKILL_VERSION } from "./skills";

const migrations = fileURLToPath(new URL("../../../supabase/migrations", import.meta.url));

/** Rows of internal.provision_factory_builtin_skills in the last migration that defines it. */
function provisionedSkills() {
  const definition =
    /create (?:or replace )?function internal\.provision_factory_builtin_skills\([^)]*\)[\s\S]*?\bas (\$\w*\$)([\s\S]*?)\1;/gi;
  const body = readdirSync(migrations)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .flatMap((file) => [...readFileSync(join(migrations, file), "utf8").matchAll(definition)])
    .at(-1)?.[2];
  return [...(body ?? "").matchAll(/\('([^']+)', '([^']+)', \$skill\$([\s\S]*?)\$skill\$\)/g)].map(
    ([, slug, sourceRef, content]) => ({ slug, sourceRef, content }),
  );
}

const provisioned = provisionedSkills();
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
          sourceRef: `wallie-onboarding/v${WALLIE_SKILL_VERSION}/${skill.path}`,
          content: skill.content,
        })),
      );
    }
  });
});

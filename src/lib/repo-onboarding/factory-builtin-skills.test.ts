import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CURRENT_WALLIE_SKILL_VERSION } from "./contracts";
import { DEFAULT_WALLIE_SKILLS, RETIRED_WALLIE_SKILL_PATHS } from "./skills";

// Every new factory receives the built-in skills that
// internal.provision_factory_builtin_skills() provisions. They must be the
// repository onboarding defaults, byte for byte, at the current skill version,
// so a retired skill or an outdated directive cannot reach agents through a
// factory definition. A skill version bump needs a migration that redefines
// the function.
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrations = join(root, "supabase/migrations");
const definition = /create (or replace )?function internal\.provision_factory_builtin_skills\(/i;

function latestProvisioningMigration() {
  const file = readdirSync(migrations)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()
    .filter((entry) => definition.test(readFileSync(join(migrations, entry), "utf8")))
    .at(-1);
  if (!file) throw new Error("No migration defines internal.provision_factory_builtin_skills.");
  return file;
}

function provisionedCatalog() {
  const source = readFileSync(join(migrations, latestProvisioningMigration()), "utf8");
  const body = source.slice(source.search(definition));
  const catalog = body.match(
    /with catalog\(slug, source_ref, content_md\) as \(values\n([\s\S]*?)\n {2}\), created_skills/,
  )?.[1];
  if (!catalog) throw new Error("The provisioning catalog is missing.");
  return [...catalog.matchAll(/\('([a-z-]+)', '([^']+)', \$skill\$([\s\S]*?)\$skill\$\)/g)].map(
    ([, slug, sourceRef, content]) => ({ content, slug, sourceRef }),
  );
}

describe("factory built-in skills", () => {
  it("provisions exactly the current onboarding skills, byte for byte", () => {
    expect(provisionedCatalog()).toEqual(
      DEFAULT_WALLIE_SKILLS.map((skill) => ({
        content: skill.content,
        slug: skill.name,
        sourceRef: `wallie-onboarding/v${CURRENT_WALLIE_SKILL_VERSION}/${skill.path}`,
      })),
    );
  });

  it("provisions no retired onboarding skill", () => {
    const provisioned = provisionedCatalog().map(
      (entry) => `.agents/skills/${entry.slug}/SKILL.md`,
    );
    expect(RETIRED_WALLIE_SKILL_PATHS.length).toBeGreaterThan(0);
    for (const path of RETIRED_WALLIE_SKILL_PATHS) expect(provisioned).not.toContain(path);
  });
});

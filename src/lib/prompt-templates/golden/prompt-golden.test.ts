/**
 * Golden tests for fully rendered stage prompts (audit item T11).
 *
 * Each case in `test/support/prompt-templates/prompt-cases.ts` is rendered and compared with
 * `__golden__/<case>.txt`. `__golden__/manifest.json` records
 * `STAGE_PROMPT_RENDERER_VERSION` and a SHA-256 per case:
 *
 * - Rendered output that changes while the version stays the same fails, even
 *   under `-u`. Bump `STAGE_PROMPT_RENDERER_VERSION` in `../index.ts` (and the
 *   mock that pins it in `src/lib/pipeline/processor.test.ts`).
 * - A version bump without regenerated goldens fails on the manifest.
 *
 * After an intentional change, bump the version and regenerate:
 *
 *   pnpm test src/lib/prompt-templates/golden -u
 *
 * Review the `.txt` diffs before committing. Default stage prompts come from
 * the latest migration; their MD5 digests are also pinned in
 * `supabase/tests/default_pipeline.sql`, which this file checks.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { STAGE_PROMPT_RENDERER_VERSION } from "../index";
import { loadDefaultPipelinePrompts } from "./default-pipeline-sql";
import {
  buildPromptCases,
  HOSTILE_SESSION,
} from "../../../../test/support/prompt-templates/prompt-cases";

type GoldenManifest = { rendererVersion: number; prompts: Record<string, string> };

const goldenDir = "./__golden__";
const manifestPath = fileURLToPath(new URL(`${goldenDir}/manifest.json`, import.meta.url));
const pgTapDigestPath = fileURLToPath(
  new URL("../../../../supabase/tests/default_pipeline.sql", import.meta.url),
);

// Read before any snapshot is rewritten, so `-u` cannot hide a missing bump.
const committedManifest: GoldenManifest | null = existsSync(manifestPath)
  ? (JSON.parse(readFileSync(manifestPath, "utf8")) as GoldenManifest)
  : null;

const cases = buildPromptCases(HOSTILE_SESSION);
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const currentManifest: GoldenManifest = {
  rendererVersion: STAGE_PROMPT_RENDERER_VERSION,
  prompts: Object.fromEntries(cases.map(({ name, prompt }) => [name, sha256(prompt)])),
};

describe("rendered prompt goldens", () => {
  it("changes rendered prompts only together with a renderer version bump", async () => {
    if (committedManifest) {
      expect(
        STAGE_PROMPT_RENDERER_VERSION,
        "STAGE_PROMPT_RENDERER_VERSION must not go backwards",
      ).toBeGreaterThanOrEqual(committedManifest.rendererVersion);
      const changed =
        STAGE_PROMPT_RENDERER_VERSION === committedManifest.rendererVersion
          ? Object.keys(currentManifest.prompts).filter(
              (name) =>
                name in committedManifest.prompts &&
                committedManifest.prompts[name] !== currentManifest.prompts[name],
            )
          : [];
      // Fails before the manifest snapshot below, so `-u` cannot record new
      // digests under the old version.
      expect(
        changed,
        `Rendered prompts changed at renderer version ${STAGE_PROMPT_RENDERER_VERSION}. Bump STAGE_PROMPT_RENDERER_VERSION, then run \`pnpm test src/lib/prompt-templates/golden -u\`.`,
      ).toEqual([]);
    }
    // A bump without regenerated goldens fails here.
    await expect(`${JSON.stringify(currentManifest, null, 2)}\n`).toMatchFileSnapshot(
      `${goldenDir}/manifest.json`,
    );
  });

  it.each(cases)("renders $name", async ({ name, prompt }) => {
    await expect(prompt).toMatchFileSnapshot(`${goldenDir}/${name}.txt`);
  });

  it("keeps hostile session data inside untrusted boundaries", () => {
    for (const { name, prompt } of cases) {
      // Variables in untrusted data are never expanded, and forged markers bump the delimiter.
      expect(prompt, name).toContain("Literal template text: {{session.title}}");
      expect(prompt, name).toContain("<<<WALLIE_UNTRUSTED_SESSION_PROMPT_1_BEGIN>>>");
      expect(prompt, name).toContain("<<<WALLIE_UNTRUSTED_SESSION_TITLE_1_BEGIN>>>");
    }
  });

  it("pins the default stage digests that pgTAP checks against the database", () => {
    const defaults = loadDefaultPipelinePrompts();
    const md5 = (text: string) => createHash("md5").update(text, "utf8").digest("hex");
    const pgTap = readFileSync(pgTapDigestPath, "utf8");
    const expected = [
      ...defaults.stages.map((stage) => `${stage.slug}:${md5(stage.promptTemplateMd)}`),
      `operating_rules:${md5(defaults.operatingRulesMd)}`,
    ];
    const missing = expected.filter((entry) => !pgTap.includes(`'${entry.split(":")[1]}'`));
    expect(
      missing,
      `Update the default prompt digests in supabase/tests/default_pipeline.sql (from ${defaults.sources.stages} and ${defaults.sources.operatingRules}).`,
    ).toEqual([]);
  });
});

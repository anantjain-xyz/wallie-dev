import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const onboardingRoot = join(process.cwd(), "src/features/onboarding");

/**
 * Onboarding files that still render a raw `<summary>`. Each entry is waiting
 * on another change that owns the file; migrate it to `Disclosure`
 * (`@/components/ui/disclosure`) and delete the entry. This list only shrinks:
 * the second test fails once an entry no longer needs it.
 */
const RAW_SUMMARY_ALLOWLIST = new Set([
  // Replaced by the vertical step list.
  "setup-step-map.tsx",
  // Agent step restructure owns this file.
  "steps/runtime-step.tsx",
]);

function sourceFilesWithRawSummary() {
  return readdirSync(onboardingRoot, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && /\.[jt]sx$/u.test(entry.name) && !/\.test\.[jt]sx$/u.test(entry.name),
    )
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => /<summary[\s>]/u.test(readFileSync(path, "utf8")))
    .map((path) => relative(onboardingRoot, path).split("\\").join("/"))
    .sort();
}

describe("onboarding disclosures", () => {
  it("uses the Disclosure primitive instead of raw <summary> elements", () => {
    const unexpected = sourceFilesWithRawSummary().filter(
      (path) => !RAW_SUMMARY_ALLOWLIST.has(path),
    );

    expect(
      unexpected,
      "Render collapsible content with <Disclosure> from @/components/ui/disclosure",
    ).toEqual([]);
  });

  it("keeps the raw <summary> allowlist free of migrated files", () => {
    const remaining = new Set(sourceFilesWithRawSummary());
    const stale = [...RAW_SUMMARY_ALLOWLIST].filter((path) => !remaining.has(path));

    expect(stale, "Remove migrated files from RAW_SUMMARY_ALLOWLIST").toEqual([]);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const onboardingRoot = join(process.cwd(), "src/features/onboarding");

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
    expect(
      sourceFilesWithRawSummary(),
      "Render collapsible content with <Disclosure> from @/components/ui/disclosure",
    ).toEqual([]);
  });
});

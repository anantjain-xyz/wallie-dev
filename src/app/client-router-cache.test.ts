import { describe, expect, it } from "vitest";

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const APP_DIR = join(process.cwd(), "src/app");
const STALE_TIME_EXPORT = /export const unstable_dynamicStaleTime = (\d+);/;

// Each entry is reviewed: a page may reuse its payload on revisit only when it
// reconciles itself on mount or tolerates brief staleness without user-visible harm.
// See docs/performance/client-router-cache.md before adding a page.
const ALLOWED_STALE_TIMES: Record<string, number> = {
  // Realtime recovery re-reads the board on mount.
  "w/[workspaceSlug]/(app)/(pipeline)/page.tsx": 60,
  // Realtime recovery re-verifies the inbox on mount.
  "w/[workspaceSlug]/(app)/inbox/page.tsx": 60,
  // Reporting aggregates; the page has a manual refresh.
  "w/[workspaceSlug]/(app)/analytics/page.tsx": 30,
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("client router cache", () => {
  it("keeps page payload reuse to reviewed pages", () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles(APP_DIR)) {
      const source = readFileSync(file, "utf8");
      if (!source.includes("unstable_dynamicStaleTime")) continue;
      const match = STALE_TIME_EXPORT.exec(source);
      expect(match, `${file} must export a literal stale time`).not.toBeNull();
      found[relative(APP_DIR, file)] = Number(match![1]);
    }
    expect(found).toEqual(ALLOWED_STALE_TIMES);
  });

  it("does not enable a global dynamic stale time", () => {
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(config).not.toMatch(/staleTimes/);
  });
});

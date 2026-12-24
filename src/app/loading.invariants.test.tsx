// @vitest-environment jsdom

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { hasUsableRouteContent } from "@/components/ui/route-progress";

const appDirectory = join(process.cwd(), "src/app");
const loadingFiles = readdirSync(appDirectory, { recursive: true, encoding: "utf8" }).filter(
  (file) => /(^|\/)loading\.tsx$/.test(file),
);

/** Skeletons without the loading marker: only the missing heading keeps them from counting. */
const UNMARKED = new Set(
  [
    "agents",
    "agents/[agentId]",
    "failure-groups",
    "improvements",
    "improvements/[proposalId]",
    "scorers",
    "workspace",
  ].map((route) => `w/[workspaceSlug]/(app)/${route}/loading.tsx`),
);

afterEach(cleanup);

describe("route loading files", () => {
  // Fix: b87bb1d1 (#429)
  it("never count as loaded content on their own, nor beside a heading unless listed as unmarked", async () => {
    expect(loadingFiles.length).toBeGreaterThan(UNMARKED.size);
    const countedAsLoaded: string[] = [];
    for (const file of loadingFiles) {
      const loaded = (await import(/* @vite-ignore */ join(appDirectory, file))) as {
        default: ComponentType;
      };
      for (const heading of UNMARKED.has(file) ? [false] : [false, true]) {
        const view = render(
          <>
            {heading ? <h1>Heading</h1> : null}
            <loaded.default />
          </>,
        );
        if (!document.getElementById("main-content")) view.container.id = "main-content";
        if (hasUsableRouteContent())
          countedAsLoaded.push(heading ? `${file} beside a heading` : file);
        view.unmount();
        view.container.remove();
      }
    }
    expect(countedAsLoaded).toEqual([]);
  });
});

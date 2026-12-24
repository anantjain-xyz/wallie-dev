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

afterEach(cleanup);

describe("route loading files", () => {
  // Fix: b87bb1d1 (#429)
  it("never count as loaded content, whichever route is loading", async () => {
    expect(loadingFiles.length).toBeGreaterThan(0);
    const countedAsLoaded: string[] = [];
    for (const file of loadingFiles) {
      const loaded = (await import(/* @vite-ignore */ join(appDirectory, file))) as {
        default: ComponentType;
      };
      const view = render(<loaded.default />);
      if (!document.getElementById("main-content")) view.container.id = "main-content";
      if (hasUsableRouteContent()) countedAsLoaded.push(file);
      view.unmount();
      view.container.remove();
    }
    expect(countedAsLoaded).toEqual([]);
  });
});

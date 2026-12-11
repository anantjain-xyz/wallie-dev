import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SettingsLoadingSkeleton } from "@/features/settings/loading-skeleton";
import { SettingsOutlineProvider } from "@/features/settings/settings-outline";

function placeholders(html: string) {
  return [...html.matchAll(/data-settings-placeholder="([^"]+)"/g)].map(([, id]) => id);
}

describe("SettingsLoadingSkeleton", () => {
  it("renders an accessible non-interactive fallback for the content column only", () => {
    const html = renderToStaticMarkup(createElement(SettingsLoadingSkeleton));

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("data-route-loading");
    expect(html).toContain('aria-label="Loading settings"');
    expect(html).toContain("settings-section-header");
    expect(html).toContain("space-y-7 sm:space-y-8");
    // The title row and category rail are the layout's, so the skeleton draws neither.
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<nav");
    expect(html).not.toContain("lg:grid-cols-[176px_minmax(0,1fr)]");
    expect(placeholders(html)).toEqual(["github", "repository", "linear"]);
    expect((html.match(/animate-pulse/g) ?? []).length).toBeLessThan(40);
    expect(html).not.toMatch(/<(?:a|button|input|select|textarea)\b/);
  });

  it("draws one placeholder per section the rail lists, at its loaded height", () => {
    const html = renderToStaticMarkup(
      createElement(
        SettingsOutlineProvider,
        {
          category: "advanced",
          items: [
            { id: "usage", label: "Usage" },
            { id: "run-history", label: "Retention and exports" },
            { id: "maintenance", label: "Maintenance" },
          ],
        },
        createElement(SettingsLoadingSkeleton),
      ),
    );

    expect(placeholders(html)).toEqual(["usage", "run-history", "maintenance"]);
    expect(html).toContain("h-40");
    expect(html).toContain("h-72");
    expect(html).toContain("h-48");
  });
});

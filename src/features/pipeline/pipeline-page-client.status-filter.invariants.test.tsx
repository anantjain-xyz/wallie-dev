// @vitest-environment jsdom

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch() {}, refresh() {}, replace() {} }),
  useSearchParams: () => null,
}));

setUpOverlayDom();

describe("Board status filter", () => {
  // Fix: 24fb89b6 (#1189)
  it("sizes its menu to the longest status label, never to the trigger, at every width that shows a menu", async () => {
    const styleOf = await createClassStyler();
    render(
      <OverlayProvider>
        <PipelinePageClient
          enableRealtime={false}
          initialData={{
            hasAnySession: true,
            lanes: [
              {
                cards: [],
                cursor: null,
                description: "Plan the work.",
                id: "stage-1",
                name: "Plan",
                pipeline: { id: "pipeline-1", isDefault: true, name: "Default" },
                position: 1,
                slug: "plan",
                totalCount: 1,
              },
            ],
            onboarding: null,
            workspace: { id: "workspace-1", name: "Acme", slug: "acme" },
          }}
        />
      </OverlayProvider>,
    );
    const trigger = screen.getByRole("combobox", { name: "Filter by status" });
    await act(async () => void fireEvent.click(trigger));
    const menu = screen.getByRole("listbox");
    const labels = within(menu)
      .getAllByRole("option")
      .map(({ textContent }) => textContent ?? "");
    expect(labels.length).toBeGreaterThanOrEqual(6);
    const longest = Math.max(...labels.map(({ length }) => length));
    for (const widthRem of [40, 47.9, 48, 63.9, 64, 80, 120]) {
      // `ui-*` classes are in the components layer, which every utility overrides.
      const utilities = menu.className.replace(/\bui-\S+/g, "");
      const style = styleOf(utilities, { coarsePointer: false, widthRem });
      expect(style.width, `menu width at ${widthRem}rem`).toBe("max-content");
      // Its cap leaves room for the label at half an em of 0.875rem text per character.
      const cap = /^min\(([\d.]+rem),/.exec(style["max-width"] ?? "")?.[1];
      expect(lengthInRem(cap)).toBeGreaterThan(longest * 0.5 * 0.875 + 3);
      expect(style["min-width"]).toContain("var(--radix-select-trigger-width)");
    }
  });
});

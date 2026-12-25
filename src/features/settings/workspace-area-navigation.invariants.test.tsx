// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  WORKSPACE_AREA_SECTIONS_ID,
  WorkspaceAreaNavigation,
} from "@/features/settings/workspace-area-navigation";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/workspace/integrations",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const scrolled = vi.fn<(id: string) => void>();
beforeEach(() => {
  scrolled.mockReset();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.id);
  };
  // jsdom has no CSS.escape. Escaping every character by its code point is always valid.
  vi.stubGlobal("CSS", {
    escape: (value: string) =>
      Array.from(value, (letter) => `\\${letter.codePointAt(0)!.toString(16)} `).join(""),
  });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => void callback());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens the page at `#id`; its sections stream in later. */
function open(id: string) {
  window.history.replaceState(null, "", `/w/acme/workspace/integrations#${encodeURIComponent(id)}`);
  const view = render(
    <OverlayProvider>
      <WorkspaceAreaNavigation>
        <div id={WORKSPACE_AREA_SECTIONS_ID} />
      </WorkspaceAreaNavigation>
    </OverlayProvider>,
  );
  return { ...view, sections: document.getElementById(WORKSPACE_AREA_SECTIONS_ID)! };
}

function section(id: string) {
  const element = document.createElement("section");
  element.id = id;
  element.innerHTML = '<h2 data-settings-heading tabindex="-1">Title</h2><p>Body</p>';
  return element;
}

const heading = (element: HTMLElement) => element.querySelector("h2");
/** Applies a DOM change and lets mutation observers report it. */
const change = (apply: () => void) => act(async () => apply());

const sectionId = fc.oneof(
  fc.constantFrom("github", "sandbox", "members", "factory-row-6b1f", "1st", "a.b:c", "équipe"),
  fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/),
);

describe("a #hash link into a Workspace area page", () => {
  // Fix: f6c14ea8 (#344)
  it("focuses and scrolls to its section as soon as that section is on the page and visible, however many others arrive first", async () => {
    await fc.assert(
      fc.asyncProperty(
        sectionId,
        fc.nat({ max: 4 }),
        fc.constantFrom("section", "hidden section", "section in a wrapper"),
        async (id, earlier, arrival) => {
          scrolled.mockReset();
          cleanup();
          const { sections } = open(id);
          for (let index = 0; index < earlier; index += 1) {
            await change(() => sections.append(section(`other_${index}`)));
            expect(document.activeElement).toBe(document.body);
          }
          const target = section(id);
          const wrapper = document.createElement("div");
          wrapper.append(target);
          target.hidden = arrival === "hidden section";
          await change(() => sections.append(arrival === "section" ? target : wrapper));
          if (target.hidden) {
            expect(document.activeElement).toBe(document.body);
            await change(() => (target.hidden = false));
          }

          expect(document.activeElement).toBe(heading(target));
          expect(scrolled.mock.calls).toEqual([[id]]);
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: ae7ffb60 (#1278)
  it("keeps focus on the section through every replacement of its element until the reader's first input, and never moves focus after it", async () => {
    const step = fc.oneof(
      {
        arbitrary: fc.constantFrom("replace", "remove, then add", "add another section"),
        weight: 5,
      },
      { arbitrary: fc.constantFrom("keydown", "pointerdown", "touchmove", "wheel"), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        sectionId,
        fc.constantFrom("replace", "remove, then add"),
        fc.array(step, { maxLength: 6 }),
        async (id, first, rest) => {
          cleanup();
          const { sections } = open(id);
          let target = section(id);
          await change(() => sections.append(target));
          let reading = false;

          for (const action of [first, ...rest]) {
            const replacement = section(id);
            const replaced = action === "replace" || action === "remove, then add";
            if (action === "replace") {
              await change(() => target.replaceWith(replacement));
            } else if (replaced) {
              await change(() => target.remove());
              await change(() => sections.prepend(replacement));
            } else if (action === "add another section") {
              await change(() => sections.append(section("other_section")));
            } else {
              await change(() => window.dispatchEvent(new Event(action)));
              reading = true;
            }
            if (replaced) target = replacement;

            // Removing the focused element leaves focus on the body.
            if (!reading) expect(document.activeElement).toBe(heading(target));
            else if (replaced) expect(document.activeElement).toBe(document.body);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

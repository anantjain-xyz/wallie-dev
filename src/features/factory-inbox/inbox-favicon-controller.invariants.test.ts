// @vitest-environment jsdom
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { createInboxFaviconController } from "./inbox-favicon-controller";

vi.mock("./inbox-favicon", () => ({
  badgedFaviconSvgDataUrl: (label: string) => `data:image/svg+xml,${label}`,
  renderBadgedFaviconDataUrl: async (label: string) => `data:image/png,${label}`,
}));

const rel = fc.constantFrom(
  "icon",
  "shortcut icon",
  "ICON",
  "alternate  icon",
  "apple-touch-icon",
  "manifest",
  "stylesheet",
);
const rels = fc.array(rel, { minLength: 1, maxLength: 5 });
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ type: fc.constant("show" as const), label: fc.string() }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constantFrom("clear" as const, "dispose") }) },
  { weight: 3, arbitrary: fc.record({ type: fc.constant("navigate" as const), rels }) },
);

describe("inbox favicon controller invariants", () => {
  // Fix: b50bb43b (#1112)
  it("never detaches or reorders a link the framework put in the head, and gives each its own rel back when the badge clears", async () => {
    await fc.assert(
      fc.asyncProperty(rels, fc.array(step, { maxLength: 8 }), async (initial, steps) => {
        document.head.innerHTML = "";
        const controller = createInboxFaviconController();
        let owned: { node: HTMLLinkElement; rel: string }[] = [];
        const mount = (names: string[]) => {
          owned = names.map((name, index) => {
            const node = document.createElement("link");
            node.setAttribute("rel", name);
            node.setAttribute("href", `/${index}`);
            document.head.append(node);
            return { node, rel: name };
          });
        };
        const expectAttached = () => {
          const attached = [...document.head.children].filter((node) =>
            owned.some((entry) => entry.node === node),
          );
          expect(attached).toEqual(owned.map(({ node }) => node));
        };
        const badge = () => document.head.querySelector("[data-wallie-inbox-favicon]");

        mount(initial);
        for (const next of [...steps, { type: "clear" as const }]) {
          if (next.type === "show") await controller.show(next.label);
          else if (next.type === "navigate") {
            // React removes a hoisted node through its parent, and throws when it has none.
            for (const { node } of owned) node.parentNode!.removeChild(node);
            mount(next.rels);
          } else controller[next.type]();
          // Mutation observers report in a microtask.
          await Promise.resolve();
          await Promise.resolve();

          expectAttached();
          const active = document.head.querySelectorAll('link[rel~="icon" i]');
          if (badge()) expect([...active]).toEqual([badge()]);
          else
            expect(owned.map(({ node }) => node.getAttribute("rel"))).toEqual(
              owned.map((entry) => entry.rel),
            );
          if (next.type === "clear" || next.type === "dispose") expect(badge()).toBeNull();
        }
      }),
      { numRuns: 60 },
    );
  });
});

// @vitest-environment jsdom

import { render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { LinearConfigurationSection } from "@/features/settings/linear-configuration-section";
import {
  DEFAULT_LINEAR_ROUTING_CONFIG,
  LINEAR_ROUTE_KEYS,
  type LinearRoutingConfig,
} from "@/lib/linear-routing/contracts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const statuses = fc.uniqueArray(fc.stringMatching(/^[A-Z][a-z]{1,8}$/), { maxLength: 3 });
const routing: fc.Arbitrary<LinearRoutingConfig> = fc
  .tuple(...LINEAR_ROUTE_KEYS.map(() => statuses))
  .map((lists) => ({
    ...DEFAULT_LINEAR_ROUTING_CONFIG,
    statusMappings: Object.fromEntries(
      LINEAR_ROUTE_KEYS.map((key, index) => [key, lists[index]]),
    ) as LinearRoutingConfig["statusMappings"],
  }));

describe("Linear configuration section", () => {
  // Fix: a31e3188 (#1197)
  it("gives every heading the level of its place: section, then group, then part of a group", () => {
    fc.assert(
      fc.property(
        fc.record({
          canManage: fc.boolean(),
          isLoadingSecrets: fc.boolean(),
          routing,
          saved: fc.boolean(),
          stageRoutingHref: fc.option(fc.constant("/w/acme/factory/connectors"), {
            nil: undefined,
          }),
        }),
        ({ saved, ...props }) => {
          const view = render(
            <LinearConfigurationSection
              {...props}
              linearSecret={
                saved
                  ? {
                      createdAt: "2026-05-16T18:00:00.000Z",
                      createdByMemberId: null,
                      id: "secret-1",
                      key: "LINEAR_API_KEY",
                      updatedAt: "2026-05-16T18:00:00.000Z",
                      valuePreview: "lin_...123",
                      workspaceId: "workspace-1",
                    }
                  : null
              }
              setSecrets={vi.fn()}
              workspaceId="workspace-1"
            />,
          );
          try {
            const headings = [...view.container.querySelectorAll("h1, h2, h3, h4, h5, h6")];
            // Each enclosing <section> or sheet is one step down from the page's own h1.
            const placed = headings.map((heading) => {
              let level = 1;
              for (let at = heading.parentElement; at; at = at.parentElement) {
                if (at.matches("section, .ui-sheet")) level += 1;
              }
              return `H${level} ${heading.textContent}`;
            });
            expect(headings.map((item) => `${item.tagName} ${item.textContent}`)).toEqual(placed);
            expect(headings.map((item) => item.textContent)).toEqual(
              expect.arrayContaining(["Linear", "Linear routing", "Status mappings"]),
            );
          } finally {
            view.unmount();
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});

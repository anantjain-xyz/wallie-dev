// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { RunsListFilters } from "@/features/wallie/runs-list-filters";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
afterEach(cleanup);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** A filter of the address and the name the server found for it: none, or one of its own. */
const filter = fc.option(
  fc.record({
    id: fc.uuid(),
    name: fc.option(fc.constantFrom("Plan", "Review the export", "Planner r3"), {
      nil: null,
      freq: 2,
    }),
  }),
  { nil: null, freq: 5 },
);

describe("the Runs filters", () => {
  // Fix: 95264ff1 (#839)
  it("never show an ID, whether or not the filtered session, stage and prompt revision still have a name", () => {
    fc.assert(
      fc.property(filter, filter, filter, (session, stage, prompt) => {
        const { baseElement } = render(
          <PortalRootProvider>
            <RunsListFilters
              invalidQuery={false}
              loadedAt="2026-11-14T21:00:00.000Z"
              promptFilterLabel={prompt?.name}
              query={{
                agentId: prompt?.id,
                agentPromptRevisionId: prompt?.id,
                sessionId: session?.id,
                stageId: stage?.id,
              }}
              sessionOption={session?.name ? { id: session.id, label: session.name } : null}
              stages={stage?.name ? [{ id: stage.id, label: stage.name }] : []}
              workspaceId="a0000000-0000-4000-8000-000000000001"
              workspaceSlug="acme"
            />
          </PortalRootProvider>,
        );
        const shown = [...baseElement.querySelectorAll("*")].flatMap((element) => [
          ...[...element.childNodes].flatMap((node) =>
            node.nodeType === Node.TEXT_NODE ? (node.textContent ?? "") : [],
          ),
          element.matches("input:not([type=hidden], [aria-hidden=true])")
            ? (element as HTMLInputElement).value
            : "",
          ...["aria-label", "title", "placeholder"].flatMap(
            (name) => element.getAttribute(name) ?? [],
          ),
        ]);
        cleanup();
        for (const { name } of [session, stage, prompt].filter((entry) => entry !== null)) {
          if (name) expect(shown.join("\n")).toContain(name);
        }
        expect(shown.filter((text) => UUID.test(text))).toEqual([]);
      }),
      { numRuns: 25 },
    );
  });
});

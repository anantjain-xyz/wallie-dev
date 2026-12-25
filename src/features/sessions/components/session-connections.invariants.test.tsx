// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";
import { SessionConnections } from "@/features/sessions/components/session-connections";

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
beforeAll(async () => {
  styleOf = await createClassStyler();
});
afterEach(cleanup);

const pullRequest = fc.record({
  id: fc.uuid(),
  pullRequestNumber: fc.option(fc.integer({ min: 1 })),
  pullRequestUrl: fc.option(fc.webUrl()),
});

describe("SessionConnections", () => {
  // Fix: b0f153d0 (#748)
  it("gives every issue link and pull request link the touch-target class and at least 24px of height, compact or not", () => {
    fc.assert(
      fc.property(
        fc.option(fc.webUrl()),
        fc.option(fc.string()),
        fc.array(pullRequest, { maxLength: 4 }),
        fc.webUrl(),
        fc.boolean(),
        (linearIssueUrl, linearIssueId, pullRequests, url, quiet) => {
          for (const compact of [true, false]) {
            cleanup();
            const linked = [
              ...pullRequests,
              { id: "always-linked", pullRequestNumber: 1, pullRequestUrl: url },
            ];
            const { container } = render(
              <SessionConnections
                compact={compact}
                linearIssueId={linearIssueId}
                linearIssueUrl={linearIssueUrl}
                pullRequests={linked}
                quiet={quiet}
              />,
            );
            const targets = [...container.querySelectorAll("a, button")];
            expect(targets).toHaveLength(
              (linearIssueUrl ? 1 : 0) + linked.filter((pr) => pr.pullRequestUrl).length,
            );
            for (const target of targets) {
              const style = styleOf(target.className, { coarsePointer: false, widthRem: 80 });
              const height = Math.max(
                lengthInRem(style["min-height"]) ?? 0,
                lengthInRem(style.height) ?? 0,
              );
              expect(height * 16).toBeGreaterThanOrEqual(24);
              expect(target.classList).toContain("ui-touch-target");
            }
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("names a Linear issue by its key, and never by the raw UUID a session linked before keys were stored", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.uuid(),
          fc.uuid().map((id) => id.toUpperCase()),
          fc.constantFrom("ENG-12", null),
        ),
        (linearIssueId) => {
          cleanup();
          const { container } = render(
            <SessionConnections
              linearIssueId={linearIssueId}
              linearIssueUrl="https://linear.app/a"
            />,
          );
          const label = container.querySelector("a")!.textContent;
          if (linearIssueId === "ENG-12") expect(label).toBe("ENG-12");
          else expect(label).toMatch(/^(Open Linear issue|Linear)$/);
        },
      ),
      { numRuns: 20 },
    );
  });
});

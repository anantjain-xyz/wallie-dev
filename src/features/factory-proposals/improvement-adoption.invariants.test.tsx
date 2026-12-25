// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FactoryImprovementPublication } from "@/lib/factory-proposals/publication-contracts";

import { ImprovementAdoption } from "./improvement-adoption";
import { loadImprovementReceipts } from "./improvement-receipts";

const reads = vi.hoisted(() => ({ publication: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/factory-proposals/adoption-server", () => ({
  readFactoryImprovementAdoption: async () => null,
}));
vi.mock("@/lib/factory-proposals/outcome-server", () => ({
  readFactoryImprovementOutcomes: async () => null,
}));
vi.mock("@/lib/factory-proposals/publication-server", () => ({
  readFactoryImprovementPublication: reads.publication,
}));
vi.mock("@/lib/factory-proposals/validation-server", () => ({
  readFactoryImprovementValidation: async () => null,
}));

const comparison = { experimentId: "experiment", suiteRevisionId: "suite" };
const release = fc.record({
  activationNumber: fc.integer({ min: 1, max: 3 }),
  digest: fc.constantFrom("digest-a", "digest-b"),
  revisionId: fc.constantFrom("revision-a", "revision-b"),
});
const failure = fc.record({
  code: fc.constantFrom("57014", "PGRST301", "42501", ""),
  message: fc.string(),
});
/** What the read of the active definition answers. */
const head = fc.oneof(
  fc.record({ kind: fc.constant("failed" as const), error: failure, thrown: fc.boolean() }),
  fc.record({ kind: fc.constant("read" as const), release: fc.option(release) }),
);

function supabase(answer: () => Promise<unknown>) {
  const query = {
    eq: () => query,
    in: async () => ({ data: [], error: null }),
    limit: () => query,
    maybeSingle: answer,
    order: () => query,
    select: () => query,
  };
  return { from: () => query };
}

afterEach(cleanup);

describe("improvement adoption invariants", () => {
  // Fix: 3f517447 (#831)
  it("says the active configuration could not be verified for every failed read, and that the base changed exactly when a read does not show the recorded release", async () => {
    await fc.assert(
      fc.asyncProperty(release, fc.boolean(), head, async (base, published, answer) => {
        reads.publication.mockResolvedValue(
          published
            ? {
                base,
                comparisons: { holdout: comparison, targeted: comparison },
                createdAt: "2026-11-21T21:00:00Z",
                pullRequest: null,
              }
            : null,
        );
        const scope = {
          actorUserId: "user",
          factory: { canManage: true },
          factoryId: "factory",
          supabase: supabase(async () => {
            if (answer.kind === "failed") {
              if (answer.thrown) throw new Error(answer.error.message);
              return { data: null, error: answer.error };
            }
            return {
              data: answer.release && {
                activation_number: answer.release.activationNumber,
                factory_definition_revisions: { canonical_digest: answer.release.digest },
                revision_id: answer.release.revisionId,
              },
              error: null,
            };
          }),
          workspaceId: "workspace",
        } as unknown as Parameters<typeof loadImprovementReceipts>[0];
        const receipts = await loadImprovementReceipts(scope, "proposal", "proposal-revision");
        render(
          <ImprovementAdoption
            activeRelease={receipts.activeRelease}
            adoption={receipts.adoption}
            baseActivationNumber={base.activationNumber}
            canManage
            command={null}
            endpoint="/api/adoption"
            factoryId="factory"
            publication={receipts.publication as FactoryImprovementPublication | null}
            qualification={null}
            revisionBlocker={null}
            suites={receipts.suites}
            workspaceOperator
            workspaceId="workspace"
            workspaceSlug="acme"
          />,
        );
        try {
          const row = screen.getByRole("rowheader", { name: "Base release" }).closest("tr")!;
          const [state, detail] = within(row).getAllByRole("cell");
          if (answer.kind === "failed") {
            expect(state!.textContent).toBe("Unavailable");
            expect(detail!.textContent).toMatch(/^Could not verify the active configuration/);
          } else {
            const active = answer.release;
            const same =
              active?.activationNumber === base.activationNumber &&
              (!published ||
                (active.revisionId === base.revisionId && active.digest === base.digest));
            expect(state!.textContent).toBe(same ? "Unchanged" : "Changed");
          }
        } finally {
          cleanup();
        }
      }),
      { numRuns: 60 },
    );
  });
});

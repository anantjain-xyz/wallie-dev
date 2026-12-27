import { expect, it, vi } from "vitest";

import { loadGroupProposals } from "./failure-group-proposals";

const uuid = (n: number) => `63600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { workspaceId: uuid(1), factoryId: uuid(2) };

function proposal(n: number, disposition: string) {
  return {
    proposalId: uuid(100 + n),
    diagnosisId: uuid(200 + n),
    cohortId: uuid(3),
    rationale: "Tighten the check",
    expectedBenefit: "Fewer failures",
    baseCurrent: true,
    revisionId: uuid(300 + n),
    revisionNumber: 1,
    status: "compiled",
    createdAt: "2026-01-01T00:00:00Z",
    disposition,
  };
}

it("counts proposals to review from a read filtered by review state", async () => {
  const rpc = vi.fn((_name: string, args: Record<string, unknown>) =>
    Promise.resolve({
      data:
        args.p_review_state === "open"
          ? {
              proposals: [proposal(8, "open"), proposal(9, "open")],
              nextProposalId: uuid(109),
              nextRevisionId: uuid(309),
            }
          : {
              proposals: [
                proposal(1, "dismissed"),
                proposal(2, "investigate"),
                proposal(3, "open"),
              ],
              nextProposalId: null,
              nextRevisionId: null,
            },
      error: null,
    }),
  );
  const result = await loadGroupProposals({ rpc } as never, scope, uuid(3));
  expect(rpc).toHaveBeenCalledWith(
    "list_factory_improvement_workbench",
    expect.objectContaining({ p_cohort_id: uuid(3), p_review_state: "open" }),
  );
  // The count and its paging come from the unfiltered read; the waiting ones from the filtered read.
  expect(result).toEqual({ count: 3, more: false, toReview: 2, moreToReview: true });
});

it("reports proposal state as unavailable instead of failing the page", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const rpc = vi
    .fn()
    .mockResolvedValue({ data: null, error: { code: "57014", message: "timeout" } });
  expect(await loadGroupProposals({ rpc } as never, scope, uuid(3))).toBeNull();
  error.mockRestore();
});

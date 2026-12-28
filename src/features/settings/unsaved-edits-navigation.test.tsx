// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { DeliveryPolicySection } from "@/features/settings/delivery-policy-section";
import { MergeOnApprovalSection } from "@/features/settings/merge-on-approval-section";
import { ReviewReadyHoldSection } from "@/features/settings/review-ready-hold-section";
import {
  UnsavedEditsProvider,
  useUnsavedEditsBlocked,
} from "@/features/settings/unsaved-edits-navigation";
import { WorkspaceConcurrencySection } from "@/features/settings/workspace-concurrency-section";

const pipelineId = "00000000-0000-4000-8000-000000000001";
const props = { canManage: true, pipelineId, workspaceId: "00000000-0000-4000-8000-000000000002" };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Guard() {
  return <output>{useUnsavedEditsBlocked() ? "asks before leaving" : "leaves"}</output>;
}

it.each([
  {
    name: "delivery policy",
    form: <DeliveryPolicySection {...props} />,
    saved: { policy: null },
    field: "Require code owner review",
  },
  {
    name: "review-ready hold",
    form: <ReviewReadyHoldSection {...props} />,
    saved: {
      setting: {
        pipelineId,
        holdUntilReviewReady: false,
        settleTimeoutSeconds: 1800,
        autoRepairCi: false,
        autoRepairReviewComments: false,
        revision: 0,
        updatedAt: null,
      },
    },
    field: "Hold review until the pull request is review-ready",
  },
  {
    name: "merge on approval",
    form: <MergeOnApprovalSection {...props} />,
    saved: { setting: { pipelineId, mergeOnApproval: true, revision: 0, updatedAt: null } },
    field: "Merge the pull request when the last stage is approved",
  },
  {
    name: "run concurrency",
    form: <WorkspaceConcurrencySection {...props} />,
    saved: { concurrencyLimit: null, defaultConcurrencyLimit: 2 },
    field: /Concurrent agent jobs/,
  },
])("asks before leaving unsaved $name edits", async ({ field, form, saved }) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(saved)));
  render(
    <UnsavedEditsProvider>
      <Guard />
      {form}
    </UnsavedEditsProvider>,
  );
  const input = await screen.findByLabelText(field);
  expect(screen.getByRole("status").textContent).toBe("leaves");
  if (input.getAttribute("type") === "checkbox") fireEvent.click(input);
  else fireEvent.change(input, { target: { value: "5" } });
  await waitFor(() => expect(screen.getByText("asks before leaving")).toBeTruthy());
});

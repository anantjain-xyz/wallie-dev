import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { listImprovementProposals } from "@/lib/factory-proposals/workbench";
import type { Database } from "@/lib/supabase/database.types";

import { pendingProposalsByCohort } from "./failure-group-insights";

type Client = Pick<SupabaseClient<Database>, "rpc">;

/**
 * Improvement proposals not yet reviewed, optionally for one group. Null when
 * they span more than one page or improvements are unavailable to the viewer.
 */
export async function loadPendingProposals(
  client: Client,
  scope: { workspaceId: string; factoryId: string },
  cohortId?: string,
) {
  try {
    return pendingProposalsByCohort(
      await listImprovementProposals(client, scope, { cohortId, reviewState: "open" }),
    );
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "P0002"))
      console.error("Could not read improvement proposals waiting for review", error);
    return null;
  }
}

/**
 * Proposals citing one group: how many in any review state, and how many are
 * still waiting for review. The waiting ones come from their own filtered read,
 * because the review state is filtered before paging and an open proposal can
 * sit past the first page of the unfiltered list.
 */
export async function loadGroupProposals(
  client: Client,
  scope: { workspaceId: string; factoryId: string },
  cohortId: string,
) {
  try {
    const [all, open] = await Promise.all([
      listImprovementProposals(client, scope, { cohortId }),
      listImprovementProposals(client, scope, { cohortId, reviewState: "open" }),
    ]);
    return {
      count: all.proposals.length,
      more: Boolean(all.nextProposalId),
      toReview: open.proposals.length,
      moreToReview: Boolean(open.nextProposalId),
    };
  } catch (error) {
    // Proposal state is a summary next to evidence that has already loaded,
    // so an error reading it shows as unavailable instead of failing the page.
    if (!(error && typeof error === "object" && "code" in error && error.code === "P0002"))
      console.error("Could not read improvement proposals for a failure group", error);
    return null;
  }
}

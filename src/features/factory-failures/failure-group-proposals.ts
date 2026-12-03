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
    if (error && typeof error === "object" && "code" in error && error.code === "P0002")
      return null;
    throw error;
  }
}

/** Every proposal citing one group, in any review state: does the loop have a proposal yet? */
export async function loadGroupProposals(
  client: Client,
  scope: { workspaceId: string; factoryId: string },
  cohortId: string,
) {
  try {
    const list = await listImprovementProposals(client, scope, { cohortId });
    return {
      count: list.proposals.length,
      more: Boolean(list.nextProposalId),
      toReview: list.proposals.filter((proposal) => proposal.disposition === "open").length,
    };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P0002")
      return null;
    throw error;
  }
}

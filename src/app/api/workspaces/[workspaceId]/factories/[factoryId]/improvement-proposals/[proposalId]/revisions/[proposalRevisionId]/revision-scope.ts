import { z } from "zod";

import { factoryProposalUuidSchema } from "@/lib/factory-proposals/contracts";

export type ProposalRevisionRouteContext = {
  params: Promise<{
    workspaceId: string;
    factoryId: string;
    proposalId: string;
    proposalRevisionId: string;
  }>;
};

export const proposalRevisionScopeSchema = z.object({
  proposalId: factoryProposalUuidSchema,
  proposalRevisionId: factoryProposalUuidSchema,
});

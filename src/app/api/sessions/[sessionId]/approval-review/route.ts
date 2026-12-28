import { loadApprovalSummary } from "@/features/sessions/review/approval-summary";
import {
  loadReviewContext,
  reviewErrorResponse,
  reviewJson,
  reviewSessionParamsSchema,
} from "@/features/sessions/review/http";

export const preferredRegion = "home";

/** Capture the token before the count: concurrent changes invalidate approval. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { sessionId } = reviewSessionParamsSchema.parse(await params);
    const { supabase, session } = await loadReviewContext(sessionId);
    return reviewJson(await loadApprovalSummary(supabase, session));
  } catch (error) {
    return reviewErrorResponse(error);
  }
}

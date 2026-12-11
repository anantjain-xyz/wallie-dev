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
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { sessionId } = reviewSessionParamsSchema.parse(await params);
    const { supabase, session } = await loadReviewContext(sessionId);
    const includeBlockingTarget =
      new URL(request.url).searchParams.get("include") === "blockingTarget";
    return reviewJson(await loadApprovalSummary(supabase, session, { includeBlockingTarget }));
  } catch (error) {
    return reviewErrorResponse(error);
  }
}

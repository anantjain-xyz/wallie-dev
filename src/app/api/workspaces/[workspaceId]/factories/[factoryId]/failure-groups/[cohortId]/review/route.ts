import { errorCode } from "@/lib/error-code";
import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import {
  failureCohortIdSchema,
  failureCohortReviewSchema,
} from "@/lib/factory-failures/cohort-contracts";
import { reviewFailureCohort } from "@/lib/factory-failures/cohorts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";

type RouteContext = {
  params: Promise<{ workspaceId: string; factoryId: string; cohortId: string }>;
};

const failures = {
  "42501": [403, "You do not have permission to review this failure group."],
  P0002: [404, "The failure group is unavailable."],
  P0011: [409, "This factory is archived."],
  PT409: [409, "The failure group changed. Reload it before saving a review."],
  "22023": [422, "Check the review fields and the runs selected for the split."],
} as const;

export async function POST(request: Request, { params }: RouteContext) {
  const parsedParams = await params;
  const id = failureCohortIdSchema.safeParse(parsedParams.cohortId);
  if (!id.success) return privateError("Provide a valid failure group ID.", 400);

  let archived = false;
  try {
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    archived = context.archived;
    const raw = await readBoundedJsonBody(request, 8 * 1024);
    if (!raw.ok) {
      switch (raw.code) {
        case "request_too_large":
          return privateError("The review request is too large.", 413);
        case "unsupported_media_type":
          return privateError("Send the review as JSON.", 415);
        case "invalid_request":
          return privateError("The review request could not be read.", 400);
      }
    }
    const command = failureCohortReviewSchema.safeParse(raw.body);
    if (!command.success) return privateError("Check the failure group review fields.", 400);

    const result = await reviewFailureCohort(
      context.access.supabase,
      context,
      id.data,
      command.data,
    );
    return privateJson(result);
  } catch (error) {
    // The database refuses every review in an archived factory as a missing permission.
    const refusal = errorCode(error);
    const code = archived && refusal === "42501" ? "P0011" : refusal;
    for (const [key, response] of Object.entries(failures)) {
      if (key === code) return privateError(response[1], response[0]);
    }
    return privateError("Could not save the failure group review.", 500);
  }
}

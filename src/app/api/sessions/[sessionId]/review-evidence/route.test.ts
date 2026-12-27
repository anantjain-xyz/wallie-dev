import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadReviewContext: vi.fn(),
  loadSessionPrReadinessDetails: vi.fn(),
  createSupabaseAdminClient: vi.fn(() => ({ admin: true })),
}));

vi.mock("@/features/sessions/review/http", async () => ({
  ...(await vi.importActual("@/features/sessions/review/http")),
  loadReviewContext: mocks.loadReviewContext,
}));
vi.mock("@/lib/pipeline/pr-readiness", () => ({
  loadSessionPrReadinessDetails: mocks.loadSessionPrReadinessDetails,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocks.createSupabaseAdminClient,
}));

import { readyReviewDelivery } from "@/features/sessions/detail/review-delivery.fixtures";

import { GET } from "./route";

const sessionId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const params = { params: Promise.resolve({ sessionId }) };
const delivery = { ...readyReviewDelivery(), artifactBlockingTarget: null, reviewHold: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadReviewContext.mockResolvedValue({
    session: { id: sessionId, workspace_id: workspaceId },
    supabase: {},
  });
});

it("returns the live server-owned readiness detail for the authenticated session", async () => {
  mocks.loadSessionPrReadinessDetails.mockResolvedValue(delivery);
  const response = await GET(new Request("http://localhost"), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ delivery });
  expect(mocks.loadSessionPrReadinessDetails).toHaveBeenCalledWith({ admin: true }, sessionId);
});

it("omits delivery detail when the pipeline has no policy", async () => {
  mocks.loadSessionPrReadinessDetails.mockResolvedValue(null);
  const response = await GET(new Request("http://localhost"), params);
  expect(await response.json()).toEqual({ delivery: null });
});

it("requires an authenticated workspace member before reading provider state", async () => {
  mocks.loadReviewContext.mockRejectedValue({ code: "42501" });
  const response = await GET(new Request("http://localhost"), params);
  expect(response.status).toBe(403);
  expect(mocks.loadSessionPrReadinessDetails).not.toHaveBeenCalled();
});

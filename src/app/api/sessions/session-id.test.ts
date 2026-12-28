import { beforeEach, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: mocked.from }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));

import { DELETE as unarchive, POST as archive } from "./[sessionId]/archive/route";
import { POST as cancel } from "./[sessionId]/cancel/route";
import { POST as phaseAction } from "./[sessionId]/phase-action/route";
import { GET as reviewCapabilities } from "./[sessionId]/review-capabilities/route";
import { POST as reviewHold } from "./[sessionId]/review-hold/route";
import { GET as state } from "./[sessionId]/state/route";

const id = "10000000-0000-4000-8000-000000000001";
const approval = {
  action: "approve",
  artifactId: id,
  expectedReviewRevision: 0,
  stageId: id,
  version: 1,
};

beforeEach(() => vi.clearAllMocks());

it.each([
  ["archive", archive, {}],
  ["unarchive", unarchive, {}],
  ["cancel", cancel, { expectedRunId: id, requestId: id }],
  ["phase-action", phaseAction, approval],
  ["review-capabilities", reviewCapabilities, null],
  ["review-hold", reviewHold, { artifactId: id }],
  ["state", state, null],
] as const)("%s answers 404 for a malformed session id", async (_name, handler, body) => {
  const response = await handler(
    new Request("http://localhost/", body ? { body: JSON.stringify(body), method: "POST" } : {}),
    { params: Promise.resolve({ sessionId: "foo" }) },
  );
  expect(response.status).toBe(404);
  expect(mocked.from).not.toHaveBeenCalled();
});

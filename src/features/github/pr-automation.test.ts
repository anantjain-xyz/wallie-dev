import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

import { captureGitHubAutomationPullRequest } from "./pr-automation";

const workspaceA = "10000000-0000-4000-8000-000000000001";
const workspaceB = "10000000-0000-4000-8000-000000000002";
const deliveryId = "20000000-0000-4000-8000-000000000001";

function openedPayload() {
  return {
    action: "opened",
    installation: { id: 71 },
    repository: { id: 555 },
    pull_request: {
      id: 9001,
      number: 42,
      draft: false,
      merged: false,
      state: "open",
      html_url: "https://github.com/acme/app/pull/42",
      updated_at: "2026-12-13T08:00:00Z",
      base: { ref: "main", repo: { id: 555 } },
      head: { ref: "contributor/change", sha: "a".repeat(40), repo: { id: 555 } },
    },
  };
}

function receipt(workspaceId: string, status: string) {
  return { workspaceId, status, receiptId: null, occurrenceCount: 0, replayed: false };
}

let result: { data: unknown; error: unknown } = { data: null, error: null };

describe("captureGitHubAutomationPullRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.rpc.mockImplementation(() => ({ abortSignal: async () => result }));
    mocked.createSupabaseAdminClient.mockReturnValue({ rpc: mocked.rpc });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("accepts one receipt per linked workspace", async () => {
    result = {
      data: { receipts: [receipt(workspaceA, "accepted"), receipt(workspaceB, "duplicate")] },
      error: null,
    };

    await expect(captureGitHubAutomationPullRequest(openedPayload(), deliveryId)).resolves.toBe(
      undefined,
    );
    expect(mocked.rpc).toHaveBeenCalledWith(
      "ingest_factory_github_automation_pr",
      expect.objectContaining({ p_installation_id: 71, p_github_repository_id: 555 }),
    );
  });

  it("reports whether a person or an app opened the pull request, and nothing when GitHub does not say", async () => {
    result = { data: { receipts: [] }, error: null };
    const authorKinds = [];
    for (const user of [
      { type: "User" },
      { type: "Bot" },
      { type: "Organization" },
      null,
      undefined,
    ]) {
      const payload = openedPayload();
      await captureGitHubAutomationPullRequest(
        { ...payload, pull_request: { ...payload.pull_request, user } },
        deliveryId,
      );
      authorKinds.push(mocked.rpc.mock.lastCall?.[1].p_author_kind);
    }

    expect(authorKinds).toEqual(["human", "service", "service", undefined, undefined]);
  });

  it("fails the delivery after the other workspaces committed when one was busy", async () => {
    result = {
      data: { receipts: [receipt(workspaceA, "accepted"), receipt(workspaceB, "busy")] },
      error: null,
    };

    await expect(captureGitHubAutomationPullRequest(openedPayload(), deliveryId)).rejects.toThrow(
      "busy for a linked workspace",
    );
    expect(console.error).toHaveBeenCalledWith("[github] PR automation skipped busy workspaces", {
      deliveryId,
      workspaceIds: [workspaceB],
    });
  });

  it("treats no linked workspace as nothing to capture", async () => {
    result = { data: { receipts: [] }, error: null };

    await expect(captureGitHubAutomationPullRequest(openedPayload(), deliveryId)).resolves.toBe(
      undefined,
    );
  });
});

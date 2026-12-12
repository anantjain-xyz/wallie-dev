// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";

import type { SupabasePublicConfig } from "@/lib/supabase/config";
import type { Database } from "@/lib/supabase/database.types";
import { useSessionPrMerge } from "./use-session-pr-merge";

const mocked = vi.hoisted(() => ({
  config: null as SupabasePublicConfig | null,
  loadClient: vi.fn<() => Promise<SupabaseClient<Database>>>(),
}));

vi.mock("@/lib/supabase/public-config-provider", () => ({
  useSupabasePublicConfig: () => mocked.config,
}));
vi.mock("@/lib/supabase/deferred-browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/deferred-browser")>()),
  loadSupabaseBrowserClient: mocked.loadClient,
}));

function realtimeClient(rpc: ReturnType<typeof vi.fn>) {
  const channel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "session-token" } },
        error: null,
      }),
    },
    realtime: { setAuth: vi.fn().mockResolvedValue(undefined) },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(),
    rpc,
  };
  return { client: client as unknown as SupabaseClient<Database>, calls: client, channel };
}

afterEach(() => {
  cleanup();
  mocked.config = null;
  mocked.loadClient.mockReset();
});

it("re-reads merge eligibility when the session's PR is published", async () => {
  mocked.config = { url: "https://example.supabase.co", publishableKey: "public-key" };
  // Before the PR exists approval cannot merge; once it is published it can.
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data: { mergesOnFinalApproval: false, request: null }, error: null })
    .mockResolvedValue({ data: { mergesOnFinalApproval: true, request: null }, error: null });
  const realtime = realtimeClient(rpc);
  mocked.loadClient.mockResolvedValue(realtime.client);

  const { result, unmount } = renderHook(() => useSessionPrMerge("session", "build:awaiting"));
  await waitFor(() => expect(result.current?.mergesOnFinalApproval).toBe(false));
  await waitFor(() => expect(realtime.channel.subscribe).toHaveBeenCalled());
  const tables = realtime.channel.on.mock.calls.map((call) => (call[1] as { table: string }).table);
  expect(tables).toEqual([
    "session_pr_merge_requests",
    "session_pr_sync",
    "pipeline_merge_on_approval_settings",
  ]);

  const prSync = realtime.channel.on.mock.calls.find(
    (call) => (call[1] as { table: string }).table === "session_pr_sync",
  );
  act(() => (prSync?.[2] as () => void)());
  await waitFor(() => expect(result.current?.mergesOnFinalApproval).toBe(true));
  unmount();
  expect(realtime.calls.removeChannel).toHaveBeenCalledOnce();
});

it("re-reads merge eligibility when a manager changes the merge setting", async () => {
  mocked.config = { url: "https://example.supabase.co", publishableKey: "public-key" };
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data: { mergesOnFinalApproval: false, request: null }, error: null })
    .mockResolvedValue({ data: { mergesOnFinalApproval: true, request: null }, error: null });
  const realtime = realtimeClient(rpc);
  mocked.loadClient.mockResolvedValue(realtime.client);

  const { result } = renderHook(() => useSessionPrMerge("session", "build:awaiting"));
  await waitFor(() => expect(result.current?.mergesOnFinalApproval).toBe(false));
  await waitFor(() => expect(realtime.channel.subscribe).toHaveBeenCalled());
  const setting = realtime.channel.on.mock.calls.find(
    (call) => (call[1] as { table: string }).table === "pipeline_merge_on_approval_settings",
  );
  act(() => (setting?.[2] as () => void)());
  await waitFor(() => expect(result.current?.mergesOnFinalApproval).toBe(true));
});

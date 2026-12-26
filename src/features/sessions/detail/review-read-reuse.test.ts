// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useApprovalReview } from "./use-approval-review";
import { useReviewEvidence } from "./use-review-evidence";

const mocked = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/deferred-browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/deferred-browser")>()),
  loadSupabaseBrowserClient: async () => mocked.client,
}));
const config = { publishableKey: "public", url: "https://example.supabase.co" };
vi.mock("@/lib/supabase/public-config-provider", () => ({
  useSupabasePublicConfig: () => config,
}));

type Handler = (payload?: { commit_timestamp?: string }) => void;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
let visibility: DocumentVisibilityState = "visible";

/** A page whose channel is live and whose reads take `latency.ms`. */
async function openPage(hook: "evidence" | "approval") {
  const latency = { ms: 1_000 };
  const world = {
    latency,
    reads: 0,
    status: vi.fn() as (status: string) => void,
    handlers: {} as Record<string, Handler>,
  };
  const channel = {
    on: (_event: string, filter: { table: string }, handler: Handler) => {
      world.handlers[filter.table] = handler;
      return channel;
    },
    subscribe: (onStatus: (status: string) => void) => {
      world.status = onStatus;
      return channel;
    },
  };
  mocked.client = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: "reviewer" } }, error: null }),
    },
    channel: () => channel,
    realtime: { setAuth: async () => undefined },
    removeChannel: () => undefined,
  };
  vi.stubGlobal("fetch", async () => {
    // Each answer is numbered by the order its read started in.
    const reviewRevision = ++world.reads;
    await new Promise((resolve) => setTimeout(resolve, latency.ms));
    return Response.json(
      hook === "evidence" ? { delivery: null } : { blockingCount: 0, reviewRevision },
    );
  });
  const { result } = renderHook((): { value: unknown } =>
    hook === "evidence" ? useReviewEvidence("session") : useApprovalReview("session", "artifact"),
  );
  await pass(0);
  act(() => world.status("SUBSCRIBED"));
  await pass(5_000);
  world.reads = 0;
  return Object.assign(world, { result });
}

const signals = {
  focus: () => window.dispatchEvent(new Event("focus")),
  visible: () => {
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  },
};
async function returnToTab(order: Array<keyof typeof signals>) {
  visibility = "hidden";
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await pass(60_000);
  act(() => order.forEach((name) => signals[name]()));
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(["evidence", "approval"] as const)("%s reads", (hook) => {
  it.each([{ order: ["visible", "focus"] as const }, { order: ["focus", "visible"] as const }])(
    "returning to the tab reads once, at once ($order)",
    async ({ order }) => {
      const page = await openPage(hook);
      await returnToTab([...order]);
      expect(page.reads).toBe(1);
      await pass(10_000);
      expect(page.reads).toBe(1);
    },
  );

  it("reads again for recovery when the channel changed after the focus read began", async () => {
    const page = await openPage(hook);
    await returnToTab(["visible", "focus"]);
    act(() => page.status("SUBSCRIBED"));
    await pass(10_000);
    expect(page.reads).toBe(2);
  });

  it("reads again for recovery when the channel is down", async () => {
    const page = await openPage(hook);
    act(() => page.status("CHANNEL_ERROR"));
    await pass(1_500);
    page.reads = 0;
    await returnToTab(["visible", "focus"]);
    await pass(1_000);
    expect(page.reads).toBe(2);
  });

  it("does not let a stalled focus read stand in for a later recovery", async () => {
    const page = await openPage(hook);
    page.latency.ms = 600_000;
    act(() => void signals.focus());
    await pass(2_000);
    act(() => void signals.visible());
    await pass(1_000);
    expect(page.reads).toBe(2);
  });

  it("reads at once for a change during the return, and once more for recovery", async () => {
    const page = await openPage(hook);
    await returnToTab(["visible", "focus"]);
    act(() => page.handlers.artifact_review_threads!({ commit_timestamp: "t1" }));
    expect(page.reads).toBe(2);
    await pass(10_000);
    expect(page.reads).toBe(3);
  });

  it("reads once per transaction and at once for each new one, also in a hidden tab", async () => {
    const page = await openPage(hook);
    visibility = "hidden";
    const change = page.handlers.artifact_review_threads!;
    act(() => change({ commit_timestamp: "t1" }));
    expect(page.reads).toBe(1);
    act(() => change({ commit_timestamp: "t1" }));
    expect(page.reads).toBe(1);
    act(() => change({ commit_timestamp: "t2" }));
    expect(page.reads).toBe(2);
    // An event that names no commit is never skipped.
    act(() => change());
    act(() => change());
    expect(page.reads).toBe(4);
  });
});

it("shows the answer of the one read a tab return makes", async () => {
  const page = await openPage("approval");
  await returnToTab(["visible", "focus"]);
  expect(page.result.current.value).not.toMatchObject({ reviewRevision: 1 });
  await pass(1_000);
  expect(page.result.current.value).toMatchObject({ reviewRevision: 1 });
});

it("reads evidence twice for a PR refresh: when it is claimed and when it finishes", async () => {
  const page = await openPage("evidence");
  act(() => page.handlers.session_pr_refresh_queue!({ commit_timestamp: "claimed" }));
  await pass(1_500);
  // finish_github_pr_refresh writes both rows in one transaction.
  act(() => page.handlers.session_pr_verification_observations!({ commit_timestamp: "finished" }));
  act(() => page.handlers.session_pr_refresh_queue!({ commit_timestamp: "finished" }));
  await pass(5_000);
  expect(page.reads).toBe(2);
});

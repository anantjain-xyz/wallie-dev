// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { CodexConnectionPanel } from "@/features/settings/codex-connection-panel";
import { CursorConnectionPanel } from "@/features/settings/cursor-connection-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const FLOW_MS = 10 * 60_000;
const popup = { close: vi.fn(), closed: false, location: {} };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("open", () => popup);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const elapse = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** Ways a poll's answer can fail to arrive while the sign-in itself goes on. */
const losses = {
  "lost connection": () => Promise.reject(new TypeError("Failed to fetch")),
  "gateway error": () => Promise.resolve(new Response("<h1>Bad gateway</h1>", { status: 502 })),
  "route error": () => Promise.resolve(Response.json({ error: "failed" }, { status: 500 })),
  "unreadable body": () => Promise.resolve(new Response("<h1>Hi</h1>", { status: 200 })),
};
type Loss = keyof typeof losses;
const loss = fc.constantFrom(...(Object.keys(losses) as Loss[]));

const providers = {
  ChatGPT: {
    account: { accountEmail: "me@example.test", credentialType: "chatgpt_auth_json" },
    start: "Sign in with ChatGPT",
    statusEndpoint: "/api/codex/connection",
    ui: (
      <CodexConnectionPanel
        initialStatus={{ checkedAt: "2099-01-01T00:00:00.000Z", connected: false }}
        sandboxConnectionReady
        workspaceId="workspace"
      />
    ),
    waiting: () => screen.queryByText("ABCD-1234") !== null,
  },
  Cursor: {
    account: { accountEmail: "me@example.test" },
    start: "Sign in with Cursor",
    statusEndpoint: "/api/cursor/connection",
    ui: (
      <CursorConnectionPanel
        initialStatus={{ checkedAt: "2099-01-01T00:00:00.000Z", connected: false }}
      />
    ),
    waiting: () => screen.queryByRole("button", { name: "Waiting for sign-in…" }) !== null,
  },
};
type Provider = keyof typeof providers;
const provider = fc.constantFrom(...(Object.keys(providers) as Provider[]));

/** Starts a sign-in against a server that answers each poll as told. */
async function signIn(name: Provider) {
  cleanup();
  popup.close.mockClear();
  const { account, start, statusEndpoint, ui } = providers[name];
  const flow = {
    expiresAt: new Date(Date.now() + FLOW_MS).toISOString(),
    flowId: "flow",
    loginUrl: "https://cursor.test/login",
    status: "prompted",
    userCode: "ABCD-1234",
  };
  const server = {
    connected: false,
    /** Set once the flow is finished and deleted: the next poll finds nothing. */
    gone: false,
    polls: 0,
    lose: null as Loss | null,
  };
  const connection = () => ({
    checkedAt: new Date().toISOString(),
    connected: server.connected,
    ...(server.connected ? account : {}),
  });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" || url.startsWith("/auth/codex?")) return Response.json(flow);
    if (url === statusEndpoint) return Response.json(connection());
    server.polls += 1;
    if (server.lose) return losses[server.lose]();
    if (server.gone) return Response.json({ error: "state_invalid" }, { status: 404 });
    return Response.json(flow);
  });
  render(<OverlayProvider>{ui}</OverlayProvider>);
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: start })));
  return server;
}

const failure = () => screen.queryByText(/Start again\.$/);

describe("personal sign-in polling", () => {
  it("keeps a sign-in through any lost polls, and shows it connected even when the answer that saved it was lost", async () => {
    await fc.assert(
      fc.asyncProperty(
        provider,
        fc.array(fc.option(loss), { maxLength: 6 }),
        loss,
        async (name, polls, final) => {
          const server = await signIn(name);
          for (const lose of polls) {
            server.lose = lose;
            const before = server.polls;
            await elapse(2_000);
            expect(server.polls).toBeGreaterThan(before);
            expect(failure()).toBeNull();
            expect(providers[name].waiting()).toBe(true);
            expect(popup.close).not.toHaveBeenCalled();
          }
          // The poll that finished the sign-in was answered, but the answer never arrived.
          server.connected = true;
          server.gone = true;
          server.lose = final;
          await elapse(2_000);
          server.lose = null;
          await elapse(2_000);
          expect(screen.getByText(/me@example\.test/)).toBeVisible();
          expect(failure()).toBeNull();
          const settled = server.polls;
          await elapse(10_000);
          expect(server.polls).toBe(settled);
          cleanup();
        },
      ),
      {
        examples: [
          ["ChatGPT", ["lost connection"], "lost connection"],
          ["Cursor", ["lost connection"], "lost connection"],
        ],
        numRuns: 30,
      },
    );
  });

  it("stops and asks to start again once the sign-in is gone unsaved, or its polls are still lost when it expires", async () => {
    await fc.assert(
      fc.asyncProperty(provider, fc.option(loss), async (name, lose) => {
        const server = await signIn(name);
        server.gone = true;
        server.lose = lose;
        await elapse(lose ? FLOW_MS - 2_000 : 2_000);
        if (lose) {
          expect(failure()).toBeNull();
          await elapse(4_000);
        }
        expect(failure()).toHaveAttribute("role", "alert");
        expect(providers[name].waiting()).toBe(false);
        expect(screen.getByRole("button", { name: providers[name].start })).toBeEnabled();
        const settled = server.polls;
        await elapse(10_000);
        expect(server.polls).toBe(settled);
        cleanup();
      }),
      {
        examples: [
          ["ChatGPT", null],
          ["Cursor", "gateway error"],
        ],
        numRuns: 10,
      },
    );
  });
});

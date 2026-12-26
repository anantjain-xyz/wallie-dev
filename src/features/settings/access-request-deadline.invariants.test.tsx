// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import fc from "fast-check";
import { type ReactNode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  ACCESS_REQUEST_TIMEOUT_MS,
  LONGEST_ROUTE_TIMEOUT_MS,
  withAccessDeadline,
} from "@/features/settings/access-request-deadline";
import { ClaudeCodeConnectionPanel } from "@/features/settings/claude-code-connection-panel";
import { CodexConnectionPanel } from "@/features/settings/codex-connection-panel";
import { CursorConnectionPanel } from "@/features/settings/cursor-connection-panel";
import { OpenCodeConnectionPanel } from "@/features/settings/opencode-connection-panel";
import { DisconnectPersonalClient } from "@/features/settings/personal-oauth-actions";
import { useProviderRemoval } from "@/features/settings/provider-removal";
import { useApiAction } from "@/features/settings/use-api-action";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const never = () => new Promise<never>(() => {});
const elapse = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

/** A server that accepts the request, then sends nothing or stops inside the body. */
function stall(point: "response" | "body", status = 200) {
  // A failed run leaves its page behind, which would mislead the next one.
  cleanup();
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    return point === "response"
      ? never()
      : Promise.resolve(new Response(new ReadableStream({}), { status }));
  });
  return signals;
}

const stallPoint = fc.constantFrom("response" as const, "body" as const);
const earlier = fc.integer({ min: 0, max: ACCESS_REQUEST_TIMEOUT_MS - 1 });

const panels = {
  "Claude Code": ClaudeCodeConnectionPanel,
  Codex: CodexConnectionPanel,
  Cursor: CursorConnectionPanel,
  OpenCode: OpenCodeConnectionPanel,
};

function Removal() {
  const fallbackFocusRef = useRef(null);
  const removal = useProviderRemoval("Codex", {}, async () => null, useRef(false));
  const target = {
    action: "key" as const,
    description: "This removes the key.",
    endpoint: "/api/codex/connection",
    fallbackFocusRef,
    onRemoved: () => undefined,
    successMessage: "Removed.",
    tag: "tag",
    title: "Remove key?",
  };
  return (
    <>
      <button onClick={() => void removal.request(() => target, null)} type="button">
        Open removal
      </button>
      {removal.dialog}
    </>
  );
}

const disconnected = () => ({ checkedAt: "2099-01-01T00:00:00.000Z", connected: false });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const codexPanel = () => (
  <CodexConnectionPanel initialStatus={disconnected()} sandboxConnectionReady workspaceId="w" />
);

/** Every action of the panels above that writes, with its button before and while it is sent. */
const writes: Record<
  string,
  { idle: string; limit?: number; pending: string; prepare?: () => void; ui: () => ReactNode }
> = {
  "saving an Anthropic key": {
    idle: "Save API key",
    pending: "Saving and checking…",
    prepare: () => type("Anthropic API key", "sk-ant-key"),
    ui: () => <ClaudeCodeConnectionPanel initialStatus={disconnected()} />,
  },
  "starting ChatGPT sign-in": {
    idle: "Sign in with ChatGPT",
    limit: LONGEST_ROUTE_TIMEOUT_MS,
    pending: "Starting…",
    ui: codexPanel,
  },
  "saving a Codex access token": {
    idle: "Save access token",
    pending: "Saving…",
    prepare: () => {
      press("Codex access token (Business/Enterprise)");
      type("Codex access token (Business/Enterprise)", "token");
    },
    ui: codexPanel,
  },
  "starting Cursor sign-in": {
    idle: "Sign in with Cursor",
    pending: "Starting…",
    ui: () => <CursorConnectionPanel initialStatus={disconnected()} />,
  },
  "saving an OpenAI key": {
    idle: "Save API key",
    pending: "Saving and checking…",
    prepare: () => {
      press("OpenAI API key");
      type("OpenAI API key", "sk-key");
    },
    ui: codexPanel,
  },
  "saving an OpenCode Zen key": {
    idle: "Save API key",
    pending: "Saving…",
    prepare: () => type("OpenCode Zen API key", "sk-key"),
    ui: () => <OpenCodeConnectionPanel initialStatus={disconnected()} />,
  },
  "saving an OpenCode provider key": {
    idle: "Save provider key",
    pending: "Saving and checking…",
    prepare: () => {
      type("Provider ID", "openrouter");
      type("Provider API key", "sk-key");
    },
    ui: () => <OpenCodeConnectionPanel initialStatus={disconnected()} />,
  },
};

describe("provider access requests", () => {
  // Fix: 5cb4f7de (#927)
  it("settle with their own result before the deadline and are aborted and rejected at it otherwise", async () => {
    const settleAt = fc.oneof(
      fc.constant(null),
      fc.integer({ min: 0, max: 2 * ACCESS_REQUEST_TIMEOUT_MS }),
    );
    await fc.assert(
      fc.asyncProperty(settleAt, fc.boolean(), async (delay, succeeds) => {
        fc.pre(delay !== ACCESS_REQUEST_TIMEOUT_MS);
        const started = Date.now();
        let signal: AbortSignal | undefined;
        let settled: { at: number; result: unknown } | null = null;
        const settle = (result: unknown) => (settled = { at: Date.now() - started, result });
        void withAccessDeadline((requestSignal) => {
          signal = requestSignal;
          return new Promise<string>((resolve, reject) => {
            if (delay === null) return;
            setTimeout(() => (succeeds ? resolve("done") : reject("refused")), delay);
          });
        }).then(settle, settle);
        await vi.advanceTimersByTimeAsync(3 * ACCESS_REQUEST_TIMEOUT_MS);
        const inTime = delay !== null && delay < ACCESS_REQUEST_TIMEOUT_MS;
        expect(settled).toEqual({
          at: inTime ? delay : ACCESS_REQUEST_TIMEOUT_MS,
          result: inTime ? (succeeds ? "done" : "refused") : expect.any(Error),
        });
        expect(signal?.aborted).toBe(!inTime);
      }),
      { examples: [[null, true]] },
    );
  });

  // Fix: 5cb4f7de (#927)
  it("end every provider's status check at the deadline, wherever the server stalls", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...(Object.keys(panels) as (keyof typeof panels)[])),
        stallPoint,
        earlier,
        async (provider, point, before) => {
          const signals = stall(point);
          const Panel = panels[provider];
          render(<Panel />);
          await elapse(before);
          expect(screen.getByRole("status")).toHaveTextContent(`Checking ${provider} access…`);
          await elapse(ACCESS_REQUEST_TIMEOUT_MS - before);
          expect(screen.queryByRole("status")).not.toBeInTheDocument();
          expect(screen.getByRole("button", { name: "Retry status check" })).toBeEnabled();
          expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
          cleanup();
        },
      ),
      { numRuns: 16 },
    );
  });

  // Fix: 5cb4f7de (#927)
  it("end a credential removal at the deadline when the server never answers", async () => {
    await fc.assert(
      fc.asyncProperty(earlier, async (before) => {
        const signals = stall("response");
        render(
          <OverlayProvider>
            <Removal />
          </OverlayProvider>,
        );
        press("Open removal");
        press("Remove API key");
        await elapse(before);
        expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();
        await elapse(ACCESS_REQUEST_TIMEOUT_MS - before);
        expect(screen.queryByText("Removing…")).not.toBeInTheDocument();
        expect(screen.getByText(/couldn’t confirm/)).toHaveAttribute("role", "alert");
        expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
        cleanup();
      }),
      { numRuns: 10 },
    );
  });

  // Fix: 5cb4f7de (#927)
  it("end an app disconnect at the deadline, wherever the server stalls", async () => {
    await fc.assert(
      fc.asyncProperty(
        stallPoint,
        fc.constantFrom(200, 500),
        earlier,
        async (point, status, before) => {
          const signals = stall(point, status);
          render(
            <OverlayProvider>
              <DisconnectPersonalClient
                describedBy="grant"
                grantId="grant"
                identity="Client"
                metadata="Metadata"
                name="Client"
                workspaceId="workspace"
              />
            </OverlayProvider>,
          );
          press("Disconnect app: Client");
          press("Disconnect app");
          await elapse(before);
          expect(screen.getByRole("button", { name: "Disconnecting…" })).toBeDisabled();
          await elapse(ACCESS_REQUEST_TIMEOUT_MS - before);
          expect(screen.queryByText("Disconnecting…")).not.toBeInTheDocument();
          expect(screen.getByText(/couldn’t confirm/)).toHaveAttribute("role", "alert");
          expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
          cleanup();
        },
      ),
      { numRuns: 12 },
    );
  });

  it.each(Object.keys(writes))(
    "end %s at the deadline as unconfirmed, wherever the server stalls",
    async (name) => {
      const { idle, limit = ACCESS_REQUEST_TIMEOUT_MS, pending, prepare, ui } = writes[name]!;
      vi.stubGlobal("open", () => null);
      await fc.assert(
        fc.asyncProperty(stallPoint, fc.integer({ min: 0, max: limit - 1 }), async (point, at) => {
          const signals = stall(point);
          render(<OverlayProvider>{ui()}</OverlayProvider>);
          prepare?.();
          press(idle);
          await elapse(at);
          expect(screen.getByRole("button", { name: pending })).toBeDisabled();
          await elapse(limit - at);
          expect(screen.queryByRole("button", { name: pending })).not.toBeInTheDocument();
          expect(screen.getByRole("button", { name: idle })).toBeEnabled();
          expect(screen.getByText(/couldn’t confirm/)).toHaveAttribute("role", "alert");
          expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
          cleanup();
        }),
        { numRuns: 6 },
      );
    },
  );
});

describe("useApiAction", () => {
  it("ends an unanswered action as unconfirmed once no route can still be running, then accepts another", async () => {
    await fc.assert(
      fc.asyncProperty(
        stallPoint,
        fc.integer({ min: 0, max: LONGEST_ROUTE_TIMEOUT_MS - 1 }),
        fc.constantFrom(undefined, {}, { unconfirmed: "Couldn’t confirm the rename." }),
        async (point, before, safeError) => {
          stall(point);
          const onSuccess = vi.fn();
          const setFlashMessage = vi.fn();
          const { result } = renderHook(() =>
            useApiAction({
              call: () => fetch("/api/action"),
              errorText: "The action failed.",
              onSuccess,
              safeError,
              setFlashMessage,
            }),
          );
          act(() => void result.current.run());
          await elapse(before);
          expect(result.current.isBusy).toBe(true);
          await elapse(LONGEST_ROUTE_TIMEOUT_MS - before);
          expect(result.current.isBusy).toBe(false);
          expect(setFlashMessage.mock.calls).toEqual([
            [
              {
                kind: "error",
                text: safeError?.unconfirmed ?? expect.stringMatching(/^Couldn’t confirm/),
              },
            ],
          ]);
          expect(onSuccess).not.toHaveBeenCalled();
          act(() => void result.current.run());
          expect(result.current.isBusy).toBe(true);
          cleanup();
        },
      ),
      { numRuns: 20 },
    );
  });
});

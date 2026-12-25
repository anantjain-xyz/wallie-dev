// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { sandboxStepData } from "@/features/onboarding/fixtures";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// The Agent step loads these panels with next/dynamic; import them before a render waits on one.
beforeAll(async () => {
  // A loaded machine can take longer than the default second to render a panel.
  configure({ asyncUtilTimeout: 10_000 });
  await import("@/features/settings/codex-connection-panel");
  await import("@/features/settings/claude-code-connection-panel");
  await import("@/features/settings/opencode-connection-panel");
  for (const name of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: () => false });
  }
});
beforeEach(() => void vi.stubGlobal("PointerEvent", MouseEvent));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const providers = [
  {
    credentialType: "platform_api_key",
    health: "codexConnection",
    menu: "Codex credential actions",
    provider: "codex",
    save: "Save API key",
  },
  {
    credentialType: undefined,
    health: "claudeCodeConnection",
    menu: "Claude Code credential actions",
    provider: "claude-code",
    save: "Save API key",
  },
  {
    credentialType: undefined,
    health: "openCodeConnection",
    menu: "OpenCode Zen credential actions",
    provider: "opencode",
    save: "Save API key",
  },
] as const;

/** The credential the server holds. Every answer is read from it. */
function serveCredential(connected: boolean, credentialType?: string) {
  const server = { connected, version: 1 };
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") server.connected = true;
    if (init?.method === "DELETE") server.connected = false;
    if (init?.method) server.version += 1;
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({
      checkedAt: new Date().toISOString(),
      connected: server.connected,
      ...(server.connected ? { credentialTag: `tag-${server.version}`, credentialType } : {}),
    });
  });
  return server;
}

describe("the Agent step's view of personal provider access", { timeout: 60_000 }, () => {
  // Fix: c66b4dc7 (#114)
  it.each(providers)(
    "matches the server after every check, save and removal of $provider access",
    async ({ credentialType, health, menu, provider, save }) => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      for (const loaded of [false, true]) {
        for (const actual of [false, true]) {
          const server = serveCredential(actual, credentialType);
          const initial = sandboxStepData("e2b");
          initial.onboarding.currentStep = "runtime";
          initial.agentConfig = { agent_provider: provider };
          Object.assign(initial.setupHealth[health], {
            // Old enough that the panel checks access as soon as it opens.
            checkedAt: "2026-01-01T00:00:00.000Z",
            connected: loaded,
            status: loaded ? "connected" : "missing",
            ...(credentialType && loaded ? { credentialType } : {}),
          });
          let data: WorkspaceOnboardingData = initial;
          const Step = () => {
            const [current, setCurrent] = useState(initial);
            data = current;
            return (
              <OverlayProvider>
                <RuntimeStep
                  data={current}
                  isSaving={false}
                  onCompleteStep={async () => true}
                  onDataChange={setCurrent}
                  onRefresh={async () => true}
                  onRepositoryOnboardingChange={() => undefined}
                  onRepositorySetupMessage={() => undefined}
                  onSelectGithubRepository={async () => true}
                  onSelectStep={() => undefined}
                />
              </OverlayProvider>
            );
          };
          render(<Step />);
          const seesServer = () =>
            waitFor(() => {
              expect(data.setupHealth[health].connected).toBe(server.connected);
              expect(data.setupHealth[health].status).toBe(
                server.connected ? "connected" : "missing",
              );
            });
          const removable = () => screen.queryByRole("button", { name: menu }) !== null;
          await waitFor(() => expect(screen.queryByText(/^(Checking|Loading) /)).toBeNull());
          await waitFor(() => expect(removable()).toBe(actual));
          await seesServer();
          for (let change = 0; change < 2; change += 1) {
            const before = server.version;
            if (removable()) {
              await user.click(screen.getByRole("button", { name: menu }));
              await user.click(await screen.findByRole("menuitem", { name: "Remove API key" }));
              const dialog = await screen.findByRole("alertdialog");
              await user.click(within(dialog).getByRole("button", { name: "Remove API key" }));
            } else {
              const method = screen.queryByRole("button", { name: "OpenAI API key" });
              if (method) await user.click(method);
              fireEvent.change(document.querySelector('input[type="password"]')!, {
                target: { value: "sk-ant-0123456789012345678901234567890" },
              });
              await user.click(screen.getByRole("button", { name: save }));
            }
            await waitFor(() => expect(server.version).toBe(before + 1));
            await waitFor(() => expect(removable()).toBe(server.connected));
            await seesServer();
          }
          cleanup();
        }
      }
    },
  );
});

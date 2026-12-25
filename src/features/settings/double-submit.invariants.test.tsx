// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceOnboardingForm } from "@/components/onboarding/workspace-onboarding-form";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AgentConfigSection } from "@/features/settings/agent-config-section";
import { ClaudeCodeConnectionPanel } from "@/features/settings/claude-code-connection-panel";
import { CodexConnectionPanel } from "@/features/settings/codex-connection-panel";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
setUpOverlayDom();

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const notConnected = { checkedAt: "2099-01-01T00:00:00.000Z", connected: false };
const codex = (
  <CodexConnectionPanel
    initialStatus={notConnected}
    sandboxConnectionReady
    workspaceId={WORKSPACE}
  />
);

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));

type Action = {
  control: ReactNode;
  prepare: (() => void)[];
  /** What sends the request: a button, or a form submitted by Enter. */
  target: () => HTMLElement;
  /** The one request the action may send. */
  request: string;
};
const ACTIONS: Record<string, Action> = {
  "cancel ChatGPT sign-in": {
    target: () => button("Cancel sign-in"),
    control: codex,
    prepare: [() => click("Sign in with ChatGPT")],
    request: "DELETE /auth/callback/codex",
  },
  "create workspace": {
    target: () => screen.getByLabelText("Workspace name").closest("form")!,
    control: <WorkspaceOnboardingForm appHost="wallie.dev" />,
    prepare: [() => type("Workspace name", "Acme")],
    request: "POST /api/workspaces",
  },
  "remove Claude Code key": {
    control: (
      <ClaudeCodeConnectionPanel
        initialStatus={{ ...notConnected, connected: true, credentialTag: "tag" }}
      />
    ),
    prepare: [
      () => {
        button("Claude Code credential actions").focus();
        fireEvent.keyDown(button("Claude Code credential actions"), { key: "Enter" });
      },
      () => fireEvent.click(screen.getByRole("menuitem")),
    ],
    request: "DELETE /api/claude-code/connection",
    target: () =>
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove API key" }),
  },
  "save Claude Code key": {
    target: () => button("Save API key"),
    control: <ClaudeCodeConnectionPanel initialStatus={notConnected} />,
    prepare: [() => type("Anthropic API key", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz")],
    request: "POST /api/claude-code/connection",
  },
  "save Codex key": {
    target: () => button("Save API key"),
    control: codex,
    prepare: [
      () => click("OpenAI API key"),
      () => type("OpenAI API key", "sk-abcdefghijklmnopqrstuvwxyz"),
    ],
    request: "POST /api/codex/connection",
  },
  "save runtime settings": {
    target: () => button("Save runtime settings"),
    control: (
      <AgentConfigSection
        canManage
        initialAgentConfig={{ agent_provider: "codex", max_retries: 3 }}
        setFlashMessage={vi.fn()}
        workspaceId={WORKSPACE}
        workspaceSlug="acme"
      />
    ),
    prepare: [() => type("Max retries", "4")],
    request: "POST /api/agent-config",
  },
  "start ChatGPT sign-in": {
    target: () => button("Sign in with ChatGPT"),
    control: codex,
    prepare: [],
    request: "GET /auth/codex",
  },
};

describe("actions with their own request guard", () => {
  // Fix: 07fec74d (#267)
  it.each(Object.entries(ACTIONS))(
    "%s: sends one request for any burst of activations, in one frame or later, while the first is unanswered",
    async (_name, { control, prepare, request, target }) => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ max: 5, min: 2 }),
          fc.nat({ max: 2 }),
          async (sameFrame, later) => {
            const sent: string[] = [];
            let preparing = true;
            vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
              sent.push(`${init?.method ?? "GET"} ${String(url).split("?")[0]}`);
              if (preparing && String(url).startsWith("/auth/codex"))
                return Promise.resolve(Response.json({ flowId: "flow", status: "prompted" }));
              return new Promise(() => undefined);
            });
            cleanup();
            render(<OverlayProvider>{control}</OverlayProvider>);
            for (const step of prepare) await act(async () => step());
            preparing = false;

            const element = target();
            const activate = () =>
              element instanceof HTMLFormElement
                ? fireEvent.submit(element)
                : fireEvent.click(element);
            await act(async () => {
              for (let count = 0; count < sameFrame; count += 1) activate();
            });
            for (let count = 0; count < later; count += 1) await act(async () => void activate());
            expect(sent.filter((line) => line === request)).toEqual([request]);
          },
        ),
        { numRuns: 6 },
      );
    },
  );
});

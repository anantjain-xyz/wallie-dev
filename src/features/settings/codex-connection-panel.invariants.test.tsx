// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ChatGptSubscriptionControls,
  CodexConnectionPanel,
} from "@/features/settings/codex-connection-panel";
import { listSandboxProviders, providerLabel } from "@/lib/sandbox/provider-contract";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);

type DeviceFlow = NonNullable<ComponentProps<typeof ChatGptSubscriptionControls>["deviceFlow"]>;

const flowStatuses = {
  authenticated: true,
  canceled: true,
  error: true,
  expired: true,
  prompted: true,
  starting: true,
} satisfies Record<DeviceFlow["status"], true>;

describe("Codex access panel", () => {
  // Fix: 53e0554f (#132)
  it("asks for a ChatGPT code only while showing one, for every sign-in state with and without a code", () => {
    const wrong = [];
    let asked = 0;
    for (const status of Object.keys(flowStatuses) as DeviceFlow["status"][]) {
      for (const userCode of [null, "", "ABCD-1234"]) {
        for (const verificationUri of [null, "https://chatgpt.test/device"]) {
          const { container, unmount } = render(
            <ChatGptSubscriptionControls
              blocked={false}
              deviceFlow={{
                error: null,
                expiresAt: "2026-12-01T00:00:00.000Z",
                flowId: "flow",
                instructions: null,
                status,
                userCode,
                verificationUri,
              }}
              isBusy={false}
              onCancel={() => undefined}
              onStart={() => undefined}
            />,
          );
          const text = container.textContent ?? "";
          const asks = /enter this code/i.test(text);
          if (asks) asked += 1;
          if (asks && !(userCode && text.includes(userCode))) wrong.push({ status, userCode });
          unmount();
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(asked).toBeGreaterThan(0);
  });

  // Fix: 249ab0f3 (#301)
  it("names no single sandbox provider in any state where ChatGPT sign-in is blocked", () => {
    // The first word is enough: "Vercel" for "Vercel Sandbox".
    const names = listSandboxProviders().map((provider) => providerLabel(provider).split(" ")[0]!);
    expect(names.length).toBeGreaterThan(1);
    const guidance = [];
    for (const workspaceId of [undefined, "workspace"]) {
      for (const sandboxConnectionReady of [undefined, false, true]) {
        for (const sandboxConnectionUnavailable of [undefined, false, true]) {
          for (const sandboxConnectionHref of [undefined, "/w/northwind/onboarding?step=sandbox"]) {
            const { container, getByRole, unmount } = render(
              <CodexConnectionPanel
                initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
                sandboxConnectionHref={sandboxConnectionHref}
                sandboxConnectionReady={sandboxConnectionReady}
                sandboxConnectionUnavailable={sandboxConnectionUnavailable}
                workspaceId={workspaceId}
              />,
            );
            const signIn = getByRole("button", { name: "Sign in with ChatGPT" });
            if (signIn.hasAttribute("disabled")) guidance.push(container.textContent ?? "");
            unmount();
          }
        }
      }
    }
    expect(guidance.length).toBeGreaterThan(0);
    expect(guidance.filter((text) => names.some((name) => text.includes(name)))).toEqual([]);
  });
});

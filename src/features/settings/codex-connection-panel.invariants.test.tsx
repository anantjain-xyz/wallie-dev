// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ChatGptSubscriptionControls,
  CodexConnectionPanel,
} from "@/features/settings/codex-connection-panel";
import { codexCredentialTypeLabel, type CodexCredentialType } from "@/lib/codex/contracts";
import { providerLabel } from "@/lib/sandbox/provider-contract";
import { SANDBOX_PROVIDER_IDS } from "@/lib/sandbox/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
    const names = SANDBOX_PROVIDER_IDS.map((provider) => providerLabel(provider).split(" ")[0]!);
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

  it("sends a typed credential only as the type it was typed for, however the method is switched", async () => {
    const saved = ["codex_access_token", "platform_api_key"] as const;
    const method = fc.constantFrom<CodexCredentialType>("chatgpt_auth_json", ...saved);
    const step = fc.oneof(
      { weight: 2, arbitrary: fc.record({ choose: method }) },
      { weight: 2, arbitrary: fc.constant({ type: true as const }) },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 6 }),
        fc.constantFrom(...saved),
        async (steps, last) => {
          const sent: { credential: string; credentialType: string; expiresAt: string | null }[] =
            [];
          vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
            sent.push(JSON.parse(String(init.body)));
            return Response.json({ error: "refused" }, { status: 400 });
          });
          cleanup();
          render(
            <CodexConnectionPanel
              initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
            />,
          );
          const choose = (type: CodexCredentialType) => {
            fireEvent.click(screen.getByRole("button", { name: codexCredentialTypeLabel(type) }));
            selected = type;
          };
          let selected: CodexCredentialType = "chatgpt_auth_json";
          for (const next of steps) {
            if ("choose" in next) choose(next.choose);
            else if (selected !== "chatgpt_auth_json") {
              fireEvent.change(screen.getByLabelText(codexCredentialTypeLabel(selected)), {
                target: { value: `typed as ${selected}` },
              });
              const expires = screen.queryByLabelText("Expiration date (optional)");
              if (expires) fireEvent.change(expires, { target: { value: "2099-01-01" } });
            }
          }
          choose(last);
          const input = screen.getByLabelText<HTMLInputElement>(codexCredentialTypeLabel(last));
          await act(async () => void fireEvent.submit(input.form!));
          for (const { credential, credentialType, expiresAt } of sent) {
            expect(credential).toBe(`typed as ${credentialType}`);
            expect(expiresAt !== null).toBe(credentialType === "codex_access_token");
          }
        },
      ),
      {
        examples: [[[{ choose: "platform_api_key" }, { type: true }], "codex_access_token"]],
        numRuns: 40,
      },
    );
  });

  it("keeps what was typed when the selected method is chosen again", () => {
    render(
      <CodexConnectionPanel
        initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
      />,
    );
    const choose = () => fireEvent.click(screen.getByRole("button", { name: "OpenAI API key" }));
    choose();
    fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: "sk-typed" } });
    choose();
    expect(screen.getByLabelText<HTMLInputElement>("OpenAI API key").value).toBe("sk-typed");
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { onboardingData } from "@/features/onboarding/fixtures";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// The Agent step loads these panels with next/dynamic; import them before a render waits on one.
beforeAll(async () => {
  await import("@/features/settings/codex-connection-panel");
  await import("@/features/settings/claude-code-connection-panel");
  await import("@/features/settings/cursor-connection-panel");
  await import("@/features/settings/opencode-connection-panel");
  HTMLElement.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Every place on the step to type a credential, by provider. Cursor only signs in. */
const fields = {
  "claude-code": ["Anthropic API key"],
  codex: ["OpenAI API key", "Codex access token (Business/Enterprise)"],
  cursor: [],
  opencode: ["OpenCode Zen API key", "Provider API key"],
  pi: ["OpenCode Zen API key", "Provider API key"],
} as const;
type Provider = keyof typeof fields;
const providers = Object.keys(fields) as Provider[];

function show(provider: Provider) {
  cleanup();
  const seen = { draft: { dirty: false, pending: false }, footer: null } as {
    draft: { dirty: boolean; pending: boolean };
    footer: OnboardingStepActionState | null;
  };
  const data = onboardingData();
  data.canManage = true;
  data.agentConfig = { agent_provider: provider };
  for (const health of [
    data.setupHealth.codexConnection,
    data.setupHealth.claudeCodeConnection,
    data.setupHealth.openCodeConnection,
  ]) {
    Object.assign(health, {
      checkedAt: new Date().toISOString(),
      connected: false,
      status: "missing",
    });
  }
  data.setupHealth.cursorConnection = {
    accountEmail: null,
    checkedAt: new Date().toISOString(),
    connected: false,
    expiresAt: null,
    reconnectReason: null,
    reconnectRequired: false,
    status: "missing",
    updatedAt: null,
  };
  render(
    <OverlayProvider>
      <RuntimeStep
        data={data}
        isSaving={false}
        onCompleteStep={async () => true}
        onDataChange={() => undefined}
        onDraftStateChange={(draft) => (seen.draft = draft)}
        onRefresh={async () => true}
        onRepositoryOnboardingChange={() => undefined}
        onRepositorySetupMessage={() => undefined}
        onSelectGithubRepository={async () => true}
        onSelectStep={() => undefined}
        onStepActionStateChange={(state) => (seen.footer = state)}
      />
    </OverlayProvider>,
  );
  return seen;
}

const panelReady = () =>
  waitFor(() => expect(screen.queryByText(/^(Checking|Loading) .* access…$/)).toBeNull(), {
    timeout: 10_000,
  });

describe("a credential typed on the Agent step", { timeout: 60_000 }, () => {
  it("is guarded until it is cleared or its form is gone, whichever provider it is for", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    const edit = fc.record({ field: fc.nat(1), value: fc.constantFrom("", "typed-credential") });
    const step = fc.oneof(
      { arbitrary: edit, weight: 3 },
      { arbitrary: fc.record({ provider: fc.constantFrom(...providers) }), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...providers),
        fc.array(step, { maxLength: 6, minLength: 1 }),
        async (saved, steps) => {
          const seen = show(saved);
          await panelReady();
          let provider = saved;
          let typed: Record<string, string> = {};
          for (const next of steps) {
            if ("provider" in next) {
              const shares = (name: Provider) => name === "opencode" || name === "pi";
              const kept =
                next.provider === provider || (shares(next.provider) && shares(provider));
              if (!kept) typed = {};
              provider = next.provider;
              fireEvent.click(
                document.querySelector(`input[name="agent-provider"][value="${provider}"]`)!,
              );
              await panelReady();
            } else {
              const label = fields[provider][next.field % 2] ?? fields[provider][0];
              if (!label) continue;
              if (provider === "codex") {
                fireEvent.click(screen.getByRole("button", { name: label }));
                // Both Codex types share one form, which starts empty when the type changes.
                typed = { [label]: typed[label] ?? "" };
              }
              await act(
                async () =>
                  void fireEvent.change(screen.getByLabelText(label), {
                    target: { value: next.value },
                  }),
              );
              typed[label] = next.value;
            }
            const guarded = Object.values(typed).some(Boolean);
            const reason = seen.footer?.continueBlockedReason ?? "";
            expect({ blocked: /^Save or clear/.test(reason), provider }).toEqual({
              blocked: guarded,
              provider,
            });
            // Choosing another provider is an edit of its own.
            expect(seen.draft.dirty).toBe(guarded || provider !== saved);
          }
        },
      ),
      {
        examples: [
          ...providers
            .filter((provider) => provider !== "cursor")
            .flatMap((provider) =>
              [0, 1].map((field): [Provider, { field: number; value: string }[]] => [
                provider,
                [
                  { field, value: "typed-credential" },
                  { field, value: "" },
                ],
              ]),
            ),
          ["codex", [{ field: 0, value: "typed-credential" }, { provider: "cursor" }]],
        ],
        numRuns: 40,
      },
    );
  });
});

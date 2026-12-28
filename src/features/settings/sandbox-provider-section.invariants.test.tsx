// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";
import type { SandboxProvider } from "@/lib/sandbox";
import type {
  SandboxConnectionPreviews,
  SandboxSettingsResponse,
} from "@/lib/sandbox-connections/contracts";

const PROVIDERS = ["vercel", "e2b", "daytona"] as const satisfies readonly SandboxProvider[];
const STATUSES = ["absent", "connected", "error"] as const;
type Status = (typeof STATUSES)[number];
type State = { active: SandboxProvider; statuses: Record<SandboxProvider, Status> };

/** Every default provider with every combination of the three saved connection states. */
const STATES: State[] = PROVIDERS.flatMap((active) =>
  STATUSES.flatMap((vercel) =>
    STATUSES.flatMap((e2b) =>
      STATUSES.map((daytona) => ({ active, statuses: { daytona, e2b, vercel } })),
    ),
  ),
);
const PREVIEWS: Record<SandboxProvider, string> = {
  daytona: "dtn_…9012",
  e2b: "e2b_…5678",
  vercel: "vca_…1234",
};

function settingsFor({ active, statuses }: State): SandboxSettingsResponse {
  const common = (provider: SandboxProvider) => ({
    connectionRevision: `revision-${provider}`,
    lastValidationError: statuses[provider] === "error" ? "Validation failed." : null,
    status: statuses[provider] === "error" ? ("error" as const) : ("connected" as const),
    updatedAt: "2026-07-17T12:00:00.000Z",
    workspaceId: "workspace",
  });
  const connections: SandboxConnectionPreviews = {
    daytona:
      statuses.daytona === "absent"
        ? null
        : {
            ...common("daytona"),
            apiKeyPreview: PREVIEWS.daytona,
            apiUrl: "https://app.daytona.io/api",
            target: null,
          },
    e2b:
      statuses.e2b === "absent"
        ? null
        : { ...common("e2b"), apiKeyPreview: PREVIEWS.e2b, template: null },
    vercel:
      statuses.vercel === "absent"
        ? null
        : {
            ...common("vercel"),
            projectId: "prj_1",
            projectName: "sandboxes",
            teamId: "team_1",
            tokenPreview: PREVIEWS.vercel,
          },
  };
  return {
    activeProvider: active,
    connections,
    enabledProviders: [...PROVIDERS],
    revision: 1,
    updatedAt: null,
  };
}

function mount(state: State, canManage = true) {
  return render(
    <OverlayProvider>
      <SandboxProviderSection
        canManage={canManage}
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={settingsFor(state)}
        workspaceId="workspace"
      />
    </OverlayProvider>,
  );
}

function radio(container: HTMLElement, provider: SandboxProvider) {
  return container.querySelector<HTMLInputElement>(`input[type=radio][value=${provider}]`)!;
}

/** Selects a provider and lets the lazily loaded Vercel form resolve. */
async function select(container: HTMLElement, provider: SandboxProvider) {
  await act(async () => void fireEvent.click(radio(container, provider)));
}

const secretInputs = (container: HTMLElement) =>
  container.querySelectorAll("input[type=password]").length;
const button = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === name);

beforeAll(async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  await import("@/features/settings/vercel-target-picker");
});
afterEach(cleanup);

describe("sandbox provider panel", () => {
  // Fix: 288249f3 (#375)
  it("shows every saved connection as a masked summary, with a secret input only after Replace", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...STATES), fc.boolean(), async (state, canManage) => {
        cleanup();
        const { container } = mount(state, canManage);
        for (const provider of PROVIDERS) {
          await select(container, provider);
          const label = `${provider}, manage ${canManage}, ${JSON.stringify(state)}`;
          const saved = state.statuses[provider] !== "absent";
          const previews = () =>
            PROVIDERS.filter((name) => container.textContent!.includes(PREVIEWS[name]));

          expect(previews(), label).toEqual(saved ? [provider] : []);
          expect(secretInputs(container), label).toBe(saved || !canManage ? 0 : 1);
          expect(Boolean(button(container, "Replace connection")), label).toBe(saved && canManage);
          if (saved && canManage) {
            await act(async () => button(container, "Replace connection")!.click());
            expect(secretInputs(container), `${label}, replacing`).toBe(1);
            await act(async () => button(container, "Cancel")!.click());
            expect(secretInputs(container), `${label}, cancelled`).toBe(0);
            expect(previews(), `${label}, cancelled`).toEqual([provider]);
          }
        }
      }),
      { numRuns: 40 },
    );
  });

  // Fix: 47f0b398 (#378)
  it("puts the default provider's disconnect guidance beside the heading and actions row, never inside it", async () => {
    for (const provider of PROVIDERS) {
      for (const status of ["connected", "error"] as const) {
        for (const canManage of [true, false]) {
          for (const replacing of canManage ? [false, true] : [false]) {
            // The others are connected: without one to switch to there is no guidance.
            const statuses: State["statuses"] = {
              daytona: "connected",
              e2b: "connected",
              vercel: "connected",
              [provider]: status,
            };
            const { container, unmount } = mount({ active: provider, statuses }, canManage);
            await select(container, provider);
            if (replacing) {
              await act(async () => button(container, "Replace connection")!.click());
            }
            const label = `${provider} ${status}, manage ${canManage}, replacing ${replacing}`;
            const guidance = within(container).getByText(/before disconnecting this one/);
            const heading = within(container).getByRole("heading", {
              hidden: true,
              level: 3,
              name: /connection$|connected$|saved$/,
            });
            const action = button(container, "Replace connection");
            const row = [...guidance.parentElement!.children].find((node) =>
              node.contains(heading),
            );

            expect(row, `${label}: the guidance shares a column with the actions`).toBeDefined();
            expect(row!.contains(guidance), label).toBe(false);
            if (action) expect(row!.contains(action), label).toBe(true);
            unmount();
          }
        }
      }
    }
  });

  // Fix: 83c53d0d (#1243)
  it("badges a provider as the Workspace default exactly when it is the default and connected", () => {
    for (const state of STATES) {
      const { container, unmount } = mount(state);
      const badged = PROVIDERS.filter((provider) =>
        radio(container, provider).closest("label")!.textContent!.includes("Workspace default"),
      );

      expect(badged, JSON.stringify(state)).toEqual(
        state.statuses[state.active] === "connected" ? [state.active] : [],
      );
      unmount();
    }
    expect(screen.queryByRole("radio")).toBeNull();
  });
});

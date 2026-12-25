// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { ShellHeader } from "@/components/app-shell/shell-header";
import {
  matchWorkspaceLocation,
  resolveWorkspaceScope,
  workspaceScopeLocationKey,
} from "@/components/app-shell/workspace-location";
import { WorkspaceScopeHandoff } from "@/components/app-shell/workspace-scope-context";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const pathname = "/w/acme/sessions";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("factory=all"),
}));

setUpOverlayDom();

const settle = () => act(async () => void (await new Promise(setImmediate)));
const dialog = () => document.querySelector<HTMLElement>("[role='dialog']");
const prompt = () => document.querySelector<HTMLTextAreaElement>("#session-prompt")!;

const factories = fc
  .tuple(
    fc.uniqueArray(fc.stringMatching(/^[a-z]{4,10}$/), { maxLength: 5, minLength: 2 }),
    fc.nat({ max: 3 }),
  )
  .map(([names, archived]) =>
    names.map(
      (name, index): FactorySelectionOption => ({
        canManage: true,
        id: `factory-${index}`,
        isDefault: index === 0,
        name,
        // The picker needs at least two active factories to choose from.
        status: index >= Math.max(2, names.length - archived) ? "archived" : "active",
      }),
    ),
  );

async function openShell(options: FactorySelectionOption[], load: () => Promise<Response>) {
  cleanup();
  vi.stubGlobal("fetch", (input: RequestInfo | URL) =>
    String(input).endsWith("/session-factories") ? load() : Promise.resolve(Response.json({})),
  );
  const location = matchWorkspaceLocation(pathname, "acme");
  render(
    <OverlayProvider>
      <ShellHeader
        factories={options}
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail={null}
        viewerId="user-1"
        workspace={{ id: "workspace-1", name: "Acme", slug: "acme" }}
        workspaceAvatarUrl={null}
      >
        <WorkspaceScopeHandoff
          snapshot={{
            factories: options,
            locationKey: workspaceScopeLocationKey(pathname, "all"),
            picker: "header",
            resetParams: [],
            scope: resolveWorkspaceScope(location, options, "all"),
            viewerId: "user-1",
            workspaceId: "workspace-1",
          }}
        />
      </ShellHeader>
    </OverlayProvider>,
  );
  await settle();
}
async function openDialog() {
  const header = document.querySelector<HTMLElement>("[data-shell-header]")!;
  fireEvent.click(header.querySelector("button[aria-label='New session']")!);
  // The shell loads the dialog's code on demand.
  await act(async () => void (await vi.dynamicImportSettled()));
  await settle();
}

const loads = {
  failing: () => Promise.reject(new TypeError("Failed to fetch")),
  pending: () => new Promise<Response>(() => undefined),
  refused: async () => Response.json({ error: "Offline" }, { status: 503 }),
};
const load = fc.constantFrom(...Object.values(loads));

describe("New session in the application shell", () => {
  // Fix: 4245e123 (#410)
  it("shows the prompt as it was left every time the dialog is reopened from the header", async () => {
    const text = fc.stringMatching(/^[a-z ]{0,12}[a-z]$/);
    await fc.assert(
      fc.asyncProperty(
        factories,
        load,
        fc.array(text, { maxLength: 3, minLength: 1 }),
        async (options, answer, prompts) => {
          await openShell(options, answer);
          let left = "";
          for (const value of [...prompts, null]) {
            await openDialog();
            expect(prompt().value).toBe(left);
            if (value !== null) fireEvent.change(prompt(), { target: { value } });
            left = prompt().value;
            fireEvent.click(dialog()!.querySelector("button[aria-label='Close dialog']")!);
            await settle();
            expect(dialog()).toBeNull();
          }
        },
      ),
      { numRuns: 5 },
    );
  });

  // Fix: 54fde8b3 (#1045)
  it("offers every active factory the shell knows while the dialog's own list is loading or has failed", async () => {
    await fc.assert(
      fc.asyncProperty(factories, load, async (options, answer) => {
        await openShell(options, answer);
        await openDialog();
        expect(dialog()?.querySelector("[role='alert']")).toBeNull();
        fireEvent.click(document.querySelector("#session-factory")!);
        await settle();
        const offered = screen.getAllByRole("option").map((option) => option.textContent);
        const active = options.filter(({ status }) => status === "active");
        expect(offered.sort()).toEqual(active.map(({ name }) => name).sort());
      }),
      { numRuns: 8 },
    );
  });
});

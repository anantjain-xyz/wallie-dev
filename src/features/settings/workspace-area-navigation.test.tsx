// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Link from "next/link";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { useFactoryManagementGuard } from "@/features/settings/islands/factory-management-navigation";
import { useBlockPersonalSettings } from "@/features/settings/personal-settings-navigation";
import { WorkspaceAreaNavigation } from "@/features/settings/workspace-area-navigation";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/workspace/integrations",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));

// jsdom has no layout; the page scrolls to a linked section.
Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  router.push.mockReset();
});

/** Stands in for a default-factory editor (agent runtime, execution policy, factory draft). */
function Editor() {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [factoryBusy, setFactoryBusy] = useState(false);
  useBlockPersonalSettings(dirty, saving);
  useFactoryManagementGuard(false, factoryBusy);
  return (
    <section id="runtime">
      <button onClick={() => setDirty(!dirty)} type="button">
        {dirty ? "Revert edit" : "Edit runtime"}
      </button>
      <button onClick={() => setSaving(!saving)} type="button">
        {saving ? "Finish saving" : "Start saving"}
      </button>
      <button onClick={() => setFactoryBusy(!factoryBusy)} type="button">
        Toggle factory save
      </button>
      <Link href="/w/acme/settings?provider=codex#provider-access">Manage my provider access</Link>
      <Link href="/w/acme/settings">Settings</Link>
      <Link href="/w/acme/workspace/usage">Usage &amp; retention</Link>
      <a href="#runtime">Agent runtime</a>
    </section>
  );
}

function renderPage() {
  render(
    <OverlayProvider>
      <WorkspaceAreaNavigation>
        <Editor />
      </WorkspaceAreaNavigation>
    </OverlayProvider>,
  );
  return userEvent.setup();
}

function unloadIsBlocked() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("WorkspaceAreaNavigation leave guard", () => {
  it("lets every link through while the default factory's editors are clean", async () => {
    const user = renderPage();
    expect(unloadIsBlocked()).toBe(false);
    await user.click(screen.getByRole("link", { name: "Settings" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const navigate = vi.fn();
    runWorkspaceGuardedNavigation(navigate);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("asks before unsaved default-factory edits are dropped by any way off the page", async () => {
    const user = renderPage();
    await user.click(screen.getByRole("button", { name: "Edit runtime" }));
    expect(unloadIsBlocked()).toBe(true);

    // Settings (drawer or sidebar), another Workspace page, and in-page Settings links.
    for (const name of ["Settings", "Usage & retention", "Manage my provider access"]) {
      fireEvent.click(screen.getByRole("link", { name }));
      const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
      await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    }
    expect(router.push).not.toHaveBeenCalled();

    // Shell navigation that goes through the workspace guard (sidebar, factory switch).
    const shellNavigation = vi.fn();
    act(() => runWorkspaceGuardedNavigation(shellNavigation));
    let dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(shellNavigation).not.toHaveBeenCalled();

    // A same-page section link is not a way off the page.
    fireEvent.click(screen.getByRole("link", { name: "Agent runtime" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    expect(router.push).toHaveBeenCalledWith("/w/acme/settings");
  });

  it("keeps asking first after the factory management guard re-renders", async () => {
    const user = renderPage();
    await user.click(screen.getByRole("button", { name: "Start saving" }));
    // A factory row save starts and ends, re-rendering the management provider.
    await user.click(screen.getByRole("button", { name: "Toggle factory save" }));
    await user.click(screen.getByRole("button", { name: "Toggle factory save" }));

    const shellNavigation = vi.fn();
    act(() => runWorkspaceGuardedNavigation(shellNavigation));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    expect(shellNavigation).toHaveBeenCalledOnce();
  });

  it("stops asking once the edits are saved or reverted", async () => {
    const user = renderPage();
    await user.click(screen.getByRole("button", { name: "Edit runtime" }));
    await user.click(screen.getByRole("button", { name: "Revert edit" }));
    expect(unloadIsBlocked()).toBe(false);
    const navigate = vi.fn();
    runWorkspaceGuardedNavigation(navigate);
    expect(navigate).toHaveBeenCalledOnce();
  });
});

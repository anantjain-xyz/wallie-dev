// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  useOptionalWorkspaceShortcuts,
  useRegisterShortcuts,
  useWorkspaceShellShortcuts,
  WorkspaceShortcutsProvider,
} from "@/components/app-shell/workspace-shortcuts-context";
import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";

function Toggle() {
  const { enabled, setEnabled } = useOptionalWorkspaceShortcuts()!;
  return (
    <button onClick={() => setEnabled(!enabled)} type="button">
      {enabled ? "enabled" : "disabled"}
    </button>
  );
}

type HarnessCallbacks = { onInbox: () => void; onNewSession: () => void };

function Harness(props: HarnessCallbacks) {
  return (
    <WorkspaceShortcutsProvider>
      <HarnessShortcuts {...props} />
      <input aria-label="Prompt" data-testid="prompt" />
      <Toggle />
    </WorkspaceShortcutsProvider>
  );
}

function HarnessShortcuts({ onInbox, onNewSession }: HarnessCallbacks) {
  const shortcuts = useMemo<RegisteredShortcut[]>(
    () => [
      {
        id: "new-session",
        keys: ["C"],
        label: "New session",
        onTrigger: onNewSession,
        section: "actions",
        sequence: ["c"],
      },
      {
        id: "inbox",
        keys: ["G", "I"],
        label: "Inbox",
        onTrigger: onInbox,
        section: "navigation",
        sequence: ["g", "i"],
      },
    ],
    [onInbox, onNewSession],
  );

  useRegisterShortcuts("harness", shortcuts);
  return null;
}

function PageShortcutHarness({ onPage }: { onPage: () => void }) {
  const { setPageShortcutsSuspended } = useOptionalWorkspaceShortcuts()!;
  const shortcuts = useMemo<RegisteredShortcut[]>(
    () => [
      {
        id: "page-shortcut",
        keys: ["["],
        label: "Page action",
        onTrigger: onPage,
        section: "page",
        sequence: ["["],
      },
    ],
    [onPage],
  );
  useRegisterShortcuts("page-shortcut", shortcuts);
  return (
    <>
      <button onClick={() => setPageShortcutsSuspended(true)} type="button">
        suspend
      </button>
      <button onClick={() => setPageShortcutsSuspended(false)} type="button">
        restore
      </button>
    </>
  );
}

function ShellShortcutOwner({
  onNavigate,
  onNewSession,
}: {
  onNavigate: (href: string) => void;
  onNewSession: () => void;
}) {
  const source = useMemo(
    () => ({
      destinations: [{ href: "/w/acme/inbox", id: "inbox" as const, label: "Inbox" }],
      hrefs: {},
      onNavigate,
      onNewSession,
      tabs: [],
    }),
    [onNavigate, onNewSession],
  );
  useWorkspaceShellShortcuts(source);
  return null;
}

describe("WorkspaceShortcutsProvider", () => {
  beforeEach(() => {
    window.localStorage.clear();
    const root = document.createElement("div");
    root.id = OVERLAY_ROOT_ID;
    document.body.append(root);
  });

  afterEach(() => {
    cleanup();
    document.getElementById(OVERLAY_ROOT_ID)?.remove();
    vi.clearAllMocks();
  });

  async function waitForRuntime() {
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
  }

  it("triggers single-key and chord shortcuts", async () => {
    const onNewSession = vi.fn();
    const onInbox = vi.fn();
    render(<Harness onInbox={onInbox} onNewSession={onNewSession} />);
    await waitForRuntime();

    fireEvent.keyDown(document.body, { key: "c" });
    expect(onNewSession).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document.body, { key: "g" });
    expect(onInbox).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "i" });
    expect(onInbox).toHaveBeenCalledTimes(1);
  });

  it("ignores shortcuts while typing in an editable field", async () => {
    const onNewSession = vi.fn();
    render(<Harness onInbox={vi.fn()} onNewSession={onNewSession} />);
    await waitForRuntime();

    fireEvent.keyDown(screen.getByTestId("prompt"), { key: "c" });
    expect(onNewSession).not.toHaveBeenCalled();
  });

  it("ignores shortcuts while another overlay is open", async () => {
    const onNewSession = vi.fn();
    render(<Harness onInbox={vi.fn()} onNewSession={onNewSession} />);
    await waitForRuntime();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.getElementById(OVERLAY_ROOT_ID)?.append(dialog);

    fireEvent.keyDown(document.body, { key: "c" });
    expect(onNewSession).not.toHaveBeenCalled();
  });

  it("pauses dispatch when single-key shortcuts are disabled", async () => {
    const onNewSession = vi.fn();
    const onInbox = vi.fn();
    render(<Harness onInbox={onInbox} onNewSession={onNewSession} />);
    await waitForRuntime();

    fireEvent.click(screen.getByRole("button", { name: "enabled" }));
    fireEvent.keyDown(document.body, { key: "c" });
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "i" });

    expect(onNewSession).not.toHaveBeenCalled();
    expect(onInbox).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "disabled" }));
    fireEvent.keyDown(document.body, { key: "c" });
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it("dispatches the latest callback even when shortcut metadata is unchanged", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Harness onInbox={vi.fn()} onNewSession={first} />);
    await waitForRuntime();

    rerender(<Harness onInbox={vi.fn()} onNewSession={second} />);
    fireEvent.keyDown(document.body, { key: "c" });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("keeps the in-memory toggle and stops dispatch when storage writes fail", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const onNewSession = vi.fn();
    render(<Harness onInbox={vi.fn()} onNewSession={onNewSession} />);
    await waitForRuntime();

    fireEvent.click(screen.getByRole("button", { name: "enabled" }));
    expect(screen.getByRole("button", { name: "disabled" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "c" });
    expect(onNewSession).not.toHaveBeenCalled();

    setItem.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "disabled" }));
  });

  it("suspends and restores page-scoped shortcuts while the shell replaces its children", async () => {
    const onPage = vi.fn();
    render(
      <WorkspaceShortcutsProvider>
        <PageShortcutHarness onPage={onPage} />
      </WorkspaceShortcutsProvider>,
    );
    await waitForRuntime();

    fireEvent.keyDown(document.body, { key: "[" });
    expect(onPage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "suspend" }));
    fireEvent.keyDown(document.body, { key: "[" });
    expect(onPage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "restore" }));
    fireEvent.keyDown(document.body, { key: "[" });
    expect(onPage).toHaveBeenCalledTimes(2);
  });

  it("unregisters shell shortcuts when the shell unmounts on non-shell workspace routes", async () => {
    const onNavigate = vi.fn();
    const onNewSession = vi.fn();
    const { rerender } = render(
      <WorkspaceShortcutsProvider pathname="/w/acme/sessions">
        <ShellShortcutOwner onNavigate={onNavigate} onNewSession={onNewSession} />
      </WorkspaceShortcutsProvider>,
    );
    await waitForRuntime();

    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "i" });
    expect(onNavigate).toHaveBeenCalledWith("/w/acme/inbox");

    onNavigate.mockClear();
    rerender(
      <WorkspaceShortcutsProvider pathname="/w/acme/onboarding">{null}</WorkspaceShortcutsProvider>,
    );

    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "i" });
    fireEvent.keyDown(document.body, { key: "c" });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onNewSession).not.toHaveBeenCalled();
  });
});

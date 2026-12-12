// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useRef, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { ActionMenu } from "@/components/ui/action-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLiveRegion } from "@/components/ui/live-region";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  Select,
  SelectContent,
  SelectField,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { UiPrimitivesShowcase } from "@/components/ui/ui-primitives-showcase";

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: query.includes("reduce"),
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  document.body.removeAttribute("data-scroll-locked");
  document.body.removeAttribute("style");
  document.documentElement.dataset.theme = "light";
  delete document.documentElement.dataset.reducedMotion;
});

function renderWithOverlays(children: React.ReactNode) {
  return render(<OverlayProvider>{children}</OverlayProvider>);
}

describe("accessible overlay primitives", () => {
  it("traps dialog focus, inerts and locks the background, then restores focus", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div data-testid="application">
        <Dialog>
          <DialogTrigger asChild>
            <button type="button">Open profile</button>
          </DialogTrigger>
          <DialogContent description="Update the visible name." title="Edit profile">
            <label>
              Display name
              <input defaultValue="Wallie" />
            </label>
            <DialogClose asChild>
              <button type="button">Save profile</button>
            </DialogClose>
          </DialogContent>
        </Dialog>
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Open profile" });
    await user.click(trigger);

    expect(await screen.findByRole("dialog", { name: "Edit profile" })).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText("Display name")).toHaveFocus());
    await waitFor(() => expect(document.body.dataset.scrollLocked).toBe("1"));
    expect(screen.getByTestId("application").closest("[aria-hidden='true']")).toBeTruthy();

    await user.tab({ shift: true });
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("keeps an alert dialog open on outside interaction and restores focus on Escape", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <button type="button">Remove workspace</button>
          </AlertDialogTrigger>
          <AlertDialogContent description="This cannot be undone." title="Remove this workspace?">
            <AlertDialogCancel>Cancel removal</AlertDialogCancel>
            <AlertDialogAction>Remove permanently</AlertDialogAction>
          </AlertDialogContent>
        </AlertDialog>
        <button type="button">Outside</button>
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Remove workspace" });
    await user.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Remove this workspace?" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Cancel removal" })).toHaveFocus(),
    );

    fireEvent.pointerDown(screen.getByText("Outside"));
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("does not inert the application when an ActionMenu is open", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div data-testid="application">
        <p>Settings remain visible</p>
        <ActionMenu label="Row actions">
          <DropdownMenuItem>Disconnect</DropdownMenuItem>
        </ActionMenu>
      </div>,
    );

    await user.click(screen.getByRole("button", { name: "Row actions" }));
    expect(await screen.findByRole("menu", { name: "Row actions" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Disconnect" })).toHaveFocus();

    const application = screen.getByTestId("application");
    expect(application.closest("[aria-hidden='true']")).toBeNull();
    expect(application.closest("[inert]")).toBeNull();
    expect(application).not.toHaveAttribute("inert");
    expect(screen.getByText("Settings remain visible")).toBeVisible();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Row actions" })).toBeNull());
    expect(screen.getByRole("button", { name: "Row actions" })).toHaveFocus();
  });

  it("supports menu arrows, Home/End, typeahead, and Escape", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">Actions</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent label="Issue actions">
          <DropdownMenuItem disabled>Unavailable</DropdownMenuItem>
          <DropdownMenuItem>Archive</DropdownMenuItem>
          <DropdownMenuItem>Duplicate</DropdownMenuItem>
          <DropdownMenuItem>Move</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = screen.getByRole("button", { name: "Actions" });
    trigger.focus();
    await user.click(trigger);
    const menu = await screen.findByRole("menu", { hidden: true });
    expect(menu).toHaveAccessibleName("Issue actions");
    expect(menu).toHaveAttribute("aria-label", "Issue actions");
    expect(menu).not.toHaveAttribute("aria-labelledby");
    expect(menu?.closest("[aria-hidden='true']")).toBeNull();
    expect(screen.getByRole("menuitem", { hidden: true, name: "Archive" })).toHaveFocus();

    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { hidden: true, name: "Move" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("menuitem", { hidden: true, name: "Archive" })).toHaveFocus();
    await user.keyboard("d");
    expect(screen.getByRole("menuitem", { hidden: true, name: "Duplicate" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[role='menu']")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("restores a nested menu-to-dialog flow to the originating menu trigger", async () => {
    const user = userEvent.setup();

    function MenuDialogFlow() {
      const [dialogOpen, setDialogOpen] = useState(false);
      const menuTriggerRef = useRef<HTMLButtonElement>(null);

      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button ref={menuTriggerRef} type="button">
                Member actions
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent label="Member actions">
              <DropdownMenuItem onSelect={() => setDialogOpen(true)}>
                Change member role
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogContent
              description="Choose the member's workspace access."
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                menuTriggerRef.current?.focus();
              }}
              title="Change member role"
            >
              <button onClick={() => setDialogOpen(false)} type="button">
                Cancel role change
              </button>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    renderWithOverlays(<MenuDialogFlow />);
    const trigger = screen.getByRole("button", { name: "Member actions" });
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Change member role" }));
    expect(await screen.findByRole("dialog", { name: "Change member role" })).toBeVisible();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("does not inert the application when a Select is open", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div data-testid="application">
        <p>Settings remain visible</p>
        <Select defaultValue="codex">
          <SelectTrigger accessibleLabel="Agent provider" />
          <SelectContent>
            <SelectItem value="codex">Codex</SelectItem>
            <SelectItem value="claude_code">Claude Code</SelectItem>
          </SelectContent>
        </Select>
      </div>,
    );

    await user.click(screen.getByRole("combobox", { name: "Agent provider" }));
    expect(await screen.findByRole("listbox", { name: "Agent provider" })).toBeVisible();

    const application = screen.getByTestId("application");
    expect(application.closest("[aria-hidden='true']")).toBeNull();
    expect(application.closest("[inert]")).toBeNull();
    expect(application).not.toHaveAttribute("inert");
    expect(screen.getByText("Settings remain visible")).toBeVisible();
  });

  it("does not inert the application when a SelectField is open", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div data-testid="application">
        <p>Settings remain visible</p>
        <SelectField
          label="Agent provider"
          onValueChange={() => undefined}
          options={[
            { label: "Codex", value: "codex" },
            { label: "Claude Code", value: "claude_code" },
          ]}
          value="codex"
        />
      </div>,
    );

    await user.click(screen.getByRole("combobox", { name: "Agent provider" }));
    expect(await screen.findByRole("listbox", { name: "Agent provider" })).toBeVisible();

    const application = screen.getByTestId("application");
    expect(application.closest("[aria-hidden='true']")).toBeNull();
    expect(application.closest("[inert]")).toBeNull();
    expect(application).not.toHaveAttribute("inert");
    expect(screen.getByText("Settings remain visible")).toBeVisible();
  });

  it("does not inert the application when a DropdownMenu is open", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div data-testid="application">
        <p>Settings remain visible</p>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button">Account</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent label="Account">
            <DropdownMenuItem>Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>,
    );

    await user.click(screen.getByRole("button", { name: "Account" }));
    expect(await screen.findByRole("menu", { name: "Account" })).toBeVisible();

    const application = screen.getByTestId("application");
    expect(application.closest("[aria-hidden='true']")).toBeNull();
    expect(application.closest("[inert]")).toBeNull();
    expect(application).not.toHaveAttribute("inert");
    expect(screen.getByText("Settings remain visible")).toBeVisible();
  });

  it("supports Select arrows, Home/End, typeahead, selection, and Escape", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    renderWithOverlays(
      <Select defaultValue="plan" onValueChange={onValueChange}>
        <SelectTrigger accessibleLabel="Stage" />
        <SelectContent>
          <SelectItem value="plan">Plan</SelectItem>
          <SelectItem value="build">Build</SelectItem>
          <SelectItem value="land">Land</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole("combobox", { name: "Stage" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("listbox", { name: "Stage" })).toBeTruthy();
    await user.keyboard("{End}");
    expect(screen.getByRole("option", { name: "Land" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("option", { name: "Plan" })).toHaveFocus();
    await user.keyboard("b{Enter}");
    expect(onValueChange).toHaveBeenCalledWith("build");

    await user.keyboard("{ArrowDown}{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("preserves SelectField empty-string options", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    renderWithOverlays(
      <SelectField
        emptyOption={{ label: "No provider", value: "" }}
        label="Agent provider"
        onValueChange={onValueChange}
        options={[{ label: "Codex", value: "codex" }]}
        value="codex"
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Agent provider" });
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "No provider" }));
    expect(onValueChange).toHaveBeenCalledWith("");
  });

  it("keeps select content inside the dialog subtree without hiding dialog chrome", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <div data-testid="application">
        <Dialog defaultOpen>
          <DialogContent description="Choose the workspace access." title="Configure runtime">
            <SelectField
              label="Agent provider"
              onValueChange={() => undefined}
              options={[
                { label: "Codex", value: "codex" },
                { label: "Claude Code", value: "claude_code" },
              ]}
              value="codex"
            />
          </DialogContent>
        </Dialog>
      </div>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Configure runtime" });
    expect(dialog).toBeVisible();
    expect(screen.getByText("Choose the workspace access.")).toBeVisible();

    await user.click(await screen.findByRole("combobox", { name: "Agent provider" }));
    const listbox = await screen.findByRole("listbox", { name: "Agent provider" });
    const overlayRoot = document.querySelector("[data-wallie-overlay-root]");
    expect(document.querySelectorAll("[data-wallie-overlay-root]")).toHaveLength(1);
    expect(overlayRoot).toContainElement(dialog);
    expect(overlayRoot).toContainElement(listbox);
    expect(dialog).toContainElement(listbox);
    expect(dialog.closest("[aria-hidden='true']")).toBeNull();
    expect(dialog.closest("[inert]")).toBeNull();
    expect(dialog).toBeVisible();
    expect(screen.getByText("Choose the workspace access.")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Agent provider" })).toBeVisible();
  });

  it("positions a SelectField listbox in the dialog containing-block space", async () => {
    const user = userEvent.setup();

    function stubRect(
      element: Element,
      rect: { height: number; left: number; top: number; width: number },
    ) {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
        bottom: rect.top + rect.height,
        height: rect.height,
        left: rect.left,
        right: rect.left + rect.width,
        toJSON() {
          return this;
        },
        top: rect.top,
        width: rect.width,
        x: rect.left,
        y: rect.top,
      } as DOMRect);
    }

    renderWithOverlays(
      <Dialog defaultOpen>
        <DialogContent description="Choose a role." title="Invite member">
          <SelectField
            label="Role"
            onValueChange={() => undefined}
            options={[
              { label: "Admin", value: "admin" },
              { label: "Member", value: "member" },
            ]}
            value="member"
          />
        </DialogContent>
      </Dialog>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Invite member" });
    const trigger = screen.getByRole("combobox", { name: "Role" });
    dialog.style.transform = "translateX(-50%)";
    stubRect(dialog, { height: 360, left: 200, top: 80, width: 400 });
    stubRect(trigger, { height: 40, left: 220, top: 200, width: 360 });
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(600);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(800);

    await user.click(trigger);
    const listbox = await screen.findByRole("listbox", { name: "Role" });
    expect(dialog).toContainElement(listbox);
    expect(listbox.style.left).toBe("20px");
    expect(listbox.style.top).toBe("166px");
    expect(listbox.style.position).toBe("fixed");
  });

  it("closes the listbox when keyboard focus tabs away", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <>
        <button type="button">Previous field</button>
        <Select defaultValue="plan">
          <SelectTrigger accessibleLabel="Stage" />
          <SelectContent>
            <SelectItem value="plan">Plan</SelectItem>
            <SelectItem value="build">Build</SelectItem>
          </SelectContent>
        </Select>
        <button type="button">Next field</button>
      </>,
    );

    await user.click(screen.getByRole("combobox", { name: "Stage" }));
    expect(await screen.findByRole("listbox", { name: "Stage" })).toBeVisible();

    await user.tab();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(screen.getByRole("button", { name: "Next field" })).toHaveFocus();
  });

  it("selects a matching option by typeahead while the Select is closed", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    renderWithOverlays(
      <Select defaultValue="plan" onValueChange={onValueChange}>
        <SelectTrigger accessibleLabel="Stage" />
        <SelectContent>
          <SelectItem value="plan">Plan</SelectItem>
          <SelectItem value="build">Build</SelectItem>
          <SelectItem value="land">Land</SelectItem>
        </SelectContent>
      </Select>,
    );

    screen.getByRole("combobox", { name: "Stage" }).focus();
    await user.keyboard("b");
    expect(onValueChange).toHaveBeenCalledWith("build");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps SelectField option icons on the same row as their labels", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <SelectField
        label="Agent provider"
        onValueChange={() => undefined}
        options={[
          { icon: <span data-testid="codex-icon">C</span>, label: "Codex", value: "codex" },
          {
            icon: <span data-testid="claude-icon">A</span>,
            label: "Claude Code",
            value: "claude_code",
          },
        ]}
        value="codex"
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Agent provider" }));
    const option = await screen.findByRole("option", { name: "Codex" });
    const icon = option.querySelector('[data-testid="codex-icon"]');
    const label = option.querySelector(".truncate");
    expect(icon).not.toBeNull();
    expect(option).toContainElement(icon as HTMLElement);
    expect(label).toHaveTextContent("Codex");
    expect(label?.contains(icon)).toBe(false);
  });

  it("reveals supplementary tooltip content on keyboard focus without title attributes", async () => {
    const user = userEvent.setup();

    renderWithOverlays(
      <Tooltip content="Supplementary help" delayDuration={0}>
        <button aria-label="Help" type="button">
          ?
        </button>
      </Tooltip>,
    );

    const trigger = screen.getByRole("button", { name: "Help" });
    expect(trigger.hasAttribute("title")).toBe(false);
    await user.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Supplementary help");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });

  it("routes routine and urgent async status through polite and assertive strategies", async () => {
    const user = userEvent.setup();

    function Notices() {
      const { announce } = useLiveRegion();
      const { pushToast } = useToast();

      return (
        <>
          <button onClick={() => announce("Sync complete", "polite")} type="button">
            Announce sync
          </button>
          <button
            onClick={() =>
              pushToast({ priority: "assertive", title: "Connection failed", tone: "danger" })
            }
            type="button"
          >
            Announce failure
          </button>
        </>
      );
    }

    renderWithOverlays(<Notices />);
    await user.click(screen.getByRole("button", { name: "Announce sync" }));
    await waitFor(() =>
      expect(document.querySelector("[data-live-region='polite']")).toHaveTextContent(
        "Sync complete",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Announce failure" }));
    expect(await screen.findByText("Connection failed")).toBeTruthy();
  });

  it("offers an accessible toast action without duplicating the visible message", async () => {
    const user = userEvent.setup();
    const undo = vi.fn();

    function ArchiveNotice() {
      const { pushToast } = useToast();
      return (
        <button
          onClick={() =>
            pushToast({
              action: { altText: "Undo session archive", label: "Undo", onClick: undo },
              duration: 7000,
              priority: "polite",
              title: "Session archived.",
              tone: "success",
            })
          }
          type="button"
        >
          Archive
        </button>
      );
    }

    renderWithOverlays(<ArchiveNotice />);
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect(screen.getAllByText("Session archived.")).toHaveLength(1);
    const undoArchive = await screen.findByRole("button", { name: "Undo" });
    expect(undoArchive).toHaveAttribute("data-radix-toast-announce-alt", "Undo session archive");
    const wallie = document.querySelector("[data-toast-wallie='success'] svg[data-wallie]");
    expect(wallie).toHaveAttribute("aria-hidden", "true");
    expect(wallie).toHaveAttribute("data-wallie-mood", "happy");
    await user.click(undoArchive);
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("calls onDismiss when a toast is closed", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();

    function BackgroundNotice() {
      const { pushToast } = useToast();
      return (
        <button onClick={() => pushToast({ onDismiss, title: "Background result" })} type="button">
          Show result
        </button>
      );
    }

    renderWithOverlays(<BackgroundNotice />);
    await user.click(screen.getByRole("button", { name: "Show result" }));
    await screen.findByText("Background result");
    expect(document.querySelector("[data-toast-wallie]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("Background result")).toBeNull());
  });

  it("announces the actual toast action when no alternate text is supplied", async () => {
    function SessionNotice() {
      const { pushToast } = useToast();
      return (
        <button
          onClick={() =>
            pushToast({
              action: { label: "Open session", onClick: vi.fn() },
              title: "Session started.",
            })
          }
          type="button"
        >
          Show notice
        </button>
      );
    }

    renderWithOverlays(<SessionNotice />);
    await userEvent.click(screen.getByRole("button", { name: "Show notice" }));
    expect(await screen.findByRole("button", { name: "Open session" })).toHaveAttribute(
      "data-radix-toast-announce-alt",
      "Open session",
    );
  });

  it("exercises light, dark, and reduced-motion display states", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<UiPrimitivesShowcase />);

    await user.click(screen.getByRole("button", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    await user.click(screen.getByRole("button", { name: "Reduced motion" }));
    await waitFor(() => expect(document.documentElement.dataset.reducedMotion).toBe("reduce"));
  });

  it("moves the selected view-tab pill without navigating away", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<UiPrimitivesShowcase />);

    const nav = screen.getByRole("navigation", { name: "Item type" });
    const all = within(nav).getByRole("link", { name: "All items 4" });
    const reviews = within(nav).getByRole("link", { name: "Reviews 3" });
    expect(all).toHaveAttribute("aria-current", "page");
    await user.click(reviews);
    expect(reviews).toHaveAttribute("aria-current", "page");
    expect(all).not.toHaveAttribute("aria-current");
  });

  it("has no detectable axe violations across the primitive showcase and open dialog", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<UiPrimitivesShowcase />);

    const axeOptions = { rules: { "color-contrast": { enabled: false } } };
    let results = await axe.run(document.body, axeOptions);
    expect(results.violations).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Edit workspace" }));
    await screen.findByRole("dialog", { name: "Edit workspace" });
    results = await axe.run(document.body, axeOptions);
    expect(results.violations).toEqual([]);
  });

  it("omits aria-describedby when a dialog has no description", async () => {
    const user = userEvent.setup();
    renderWithOverlays(
      <Dialog>
        <DialogTrigger asChild>
          <button type="button">Open title-only dialog</button>
        </DialogTrigger>
        <DialogContent title="Title only">No supplementary description.</DialogContent>
      </Dialog>,
    );

    await user.click(screen.getByRole("button", { name: "Open title-only dialog" }));
    expect(await screen.findByRole("dialog", { name: "Title only" })).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  it("keeps live-region announcements audible while a modal dialog is open", async () => {
    const user = userEvent.setup();

    function Notices() {
      const { announce } = useLiveRegion();
      const { pushToast } = useToast();
      return (
        <>
          <Dialog>
            <DialogTrigger asChild>
              <button type="button">Open modal</button>
            </DialogTrigger>
            <DialogContent description="Modal is open." title="Modal">
              <button onClick={() => announce("Saved while modal open", "polite")} type="button">
                Announce
              </button>
              <button
                onClick={() =>
                  pushToast({
                    priority: "assertive",
                    title: "Failed while modal open",
                    tone: "danger",
                  })
                }
                type="button"
              >
                Toast
              </button>
              <DialogClose asChild>
                <button type="button">Close</button>
              </DialogClose>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    renderWithOverlays(<Notices />);
    await user.click(screen.getByRole("button", { name: "Open modal" }));
    const modal = await screen.findByRole("dialog", { name: "Modal" });
    const announcementRoot = document.querySelector("[data-wallie-announcement-root]");
    const overlayRoot = document.querySelector("[data-wallie-overlay-root]");
    expect(announcementRoot).toContainElement(overlayRoot as HTMLElement);
    expect(overlayRoot).toContainElement(modal);
    expect(announcementRoot).not.toHaveAttribute("aria-hidden");

    await user.click(screen.getByRole("button", { name: "Announce" }));
    const politeRegion = await waitFor(() => document.querySelector("[data-live-region='polite']"));
    expect(politeRegion?.closest("[aria-hidden='true']")).toBeNull();
    await waitFor(() => expect(politeRegion).toHaveTextContent("Saved while modal open"));

    const assertiveRegion = document.querySelector("[data-live-region='assertive']");
    expect(assertiveRegion?.closest("[aria-hidden='true']")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Toast" }));
    const toastAnnouncement = await waitFor(() => {
      const region = document.querySelector("[role='status'][aria-live='assertive']");
      expect(region).toHaveTextContent("Failed while modal open");
      return region;
    });
    const toast = screen.getByText("Failed while modal open").closest(".ui-toast");
    expect(overlayRoot).toContainElement(toast as HTMLElement);
    expect(announcementRoot).toContainElement(toastAnnouncement as HTMLElement);
    expect(toastAnnouncement?.closest("[aria-hidden='true']")).toBeNull();
  });

  it("constrains long SelectField values and options so they do not overflow", async () => {
    const user = userEvent.setup();
    const longLabel =
      "anantjain-xyz/wallie-dev-very-long-repository-full-name-that-exceeds-the-trigger";
    renderWithOverlays(
      <SelectField
        label="Repository"
        onValueChange={() => {}}
        options={[{ label: longLabel, value: "repo" }]}
        value="repo"
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Repository" });
    const valueText = trigger.querySelector(".min-w-0.truncate");
    expect(valueText).not.toBeNull();
    expect(valueText).toHaveClass("truncate");
    expect(valueText).toHaveClass("min-w-0");

    await user.click(trigger);
    const option = await screen.findByRole("option", { name: longLabel });
    expect(option.querySelector(".truncate")).toHaveClass("min-w-0", "truncate");
    expect(screen.getByRole("listbox")).toHaveClass("ui-select-content");
  });

  it("keeps SelectField content inside a custom modal subtree", async () => {
    const user = userEvent.setup();
    renderWithOverlays(
      <div aria-label="Legacy modal" aria-modal="true" role="dialog">
        <SelectField
          label="Repository"
          onValueChange={() => {}}
          options={[{ label: "wallie-dev", value: "repo" }]}
          value="repo"
        />
      </div>,
    );

    await user.click(screen.getByRole("combobox", { name: "Repository" }));
    const listbox = await screen.findByRole("listbox");
    const modal = document.querySelector("[role='dialog'][aria-label='Legacy modal']");
    expect(modal).toContainElement(listbox);
  });

  it("keeps SelectField content within a modal that clips its overflow", async () => {
    const user = userEvent.setup();
    renderWithOverlays(
      <div
        aria-label="Scrolling modal"
        aria-modal="true"
        role="dialog"
        style={{ overflowY: "auto", transform: "translateX(-50%)" }}
      >
        <SelectField
          label="Start from"
          onValueChange={() => {}}
          options={[{ label: "Product delivery", value: "product-delivery" }]}
          value="product-delivery"
        />
      </div>,
    );
    const modal = screen.getByRole("dialog", { name: "Scrolling modal" });
    const trigger = screen.getByRole("combobox", { name: "Start from" });
    vi.spyOn(modal, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 36, 510, 331));
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 237, 470, 40));

    await user.click(trigger);
    const listbox = await screen.findByRole("listbox");

    // 76px remain below the trigger inside the modal, so the list opens above it,
    // bounded by the modal's top edge instead of running past its clipped bottom.
    expect(listbox.style.getPropertyValue("--radix-select-content-available-height")).toBe("187px");
    expect(listbox.style.top).toBe("");
    expect(listbox.style.bottom).not.toBe("");
  });

  it("aligns end-aligned SelectContent to the trigger right edge and flips on narrow left edges", async () => {
    const user = userEvent.setup();

    function stubRect(
      element: Element,
      rect: { height: number; left: number; top: number; width: number },
    ) {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
        bottom: rect.top + rect.height,
        height: rect.height,
        left: rect.left,
        right: rect.left + rect.width,
        toJSON() {
          return this;
        },
        top: rect.top,
        width: rect.width,
        x: rect.left,
        y: rect.top,
      } as DOMRect);
    }

    renderWithOverlays(
      <Select defaultValue="default">
        <SelectTrigger accessibleLabel="Factory" />
        <SelectContent align="end">
          <SelectItem value="all">All factories</SelectItem>
          <SelectItem value="default">Default factory</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole("combobox", { name: "Factory" });

    // Top-right desktop placement: aligns right edge to trigger right edge (1440 - 1420 = 20px).
    stubRect(trigger, { height: 36, left: 1280, top: 6, width: 140 });
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1440);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);

    await user.click(trigger);
    const desktopListbox = await screen.findByRole("listbox", { name: "Factory" });
    expect(desktopListbox.style.right).toBe("20px");
    expect(desktopListbox.style.left).toBe("");
    expect(desktopListbox.style.getPropertyValue("--radix-select-content-transform-origin")).toBe(
      "top right",
    );
    expect(screen.getByRole("option", { name: "Default factory" })).toHaveAttribute(
      "data-value",
      "default",
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

    // Mobile wrapped left-edge placement: flips to start-aligned so it stays in the viewport.
    stubRect(trigger, { height: 44, left: 8, top: 52, width: 140 });
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(844);

    await user.click(trigger);
    const mobileListbox = await screen.findByRole("listbox", { name: "Factory" });
    expect(mobileListbox.style.left).toBe("8px");
    expect(mobileListbox.style.right).toBe("");
    expect(mobileListbox.style.getPropertyValue("--radix-select-content-transform-origin")).toBe(
      "top left",
    );
  });

  it("submits FormData, resets on form reset, and supports grouped options in SelectField", async () => {
    const user = userEvent.setup();
    const submitted: string[] = [];

    renderWithOverlays(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitted.push(String(new FormData(event.currentTarget).get("dimension")));
        }}
      >
        <SelectField
          defaultValue="source"
          groups={[
            {
              label: "Dimensions",
              options: [
                { label: "Request source", value: "source" },
                { label: "Model", value: "model" },
                { disabled: true, label: "Unavailable", value: "disabled" },
              ],
            },
          ]}
          label="Break down throughput by"
          name="dimension"
        />
        <button type="submit">Apply</button>
        <button type="reset">Reset</button>
      </form>,
    );

    const trigger = screen.getByLabelText("Break down throughput by");
    expect(trigger).toHaveAttribute("role", "combobox");
    expect(trigger).toHaveAttribute("data-value", "source");
    expect(trigger).toHaveTextContent("Request source");

    await user.click(trigger);
    const group = await screen.findByRole("group", { name: "Dimensions" });
    expect(group).toBeVisible();
    await user.click(screen.getByRole("option", { name: "Model" }));
    expect(trigger).toHaveAttribute("data-value", "model");
    expect(trigger).toHaveTextContent("Model");

    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(submitted).toEqual(["model"]);

    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(trigger).toHaveAttribute("data-value", "source");
    expect(trigger).toHaveTextContent("Request source");

    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(submitted).toEqual(["model", "source"]);
  });

  it("distinguishes an unset field from a saved value with no matching option", () => {
    const { rerender } = render(<SelectField label="Repository" value="" />);
    const select = screen.getByRole("combobox", { name: "Repository" });
    expect(select).toHaveTextContent("None");

    rerender(<SelectField label="Repository" required value="" />);
    expect(select).toHaveTextContent("Choose an option");

    rerender(<SelectField label="Repository" required value="stale-id" />);
    expect(select).toHaveTextContent("Saved option unavailable");
    expect(select).not.toHaveTextContent("stale-id");

    rerender(
      <SelectField
        label="Repository"
        required
        value="stale-id"
        options={[{ label: "Mosslight", value: "stale-id" }]}
      />,
    );
    expect(select).toHaveTextContent("Mosslight");
  });

  it("enforces required form validation on SelectField without axe violations", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithOverlays(
      <main>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(new FormData(event.currentTarget).get("repository"));
          }}
        >
          <SelectField
            defaultValue=""
            emptyOption={{ disabled: true, label: "Choose a repository", value: "" }}
            label="Repository"
            name="repository"
            options={[{ label: "wallie/app", value: "repo-1" }]}
            required
          />
          <button type="submit">Register</button>
        </form>
      </main>,
    );

    const trigger = screen.getByRole("combobox", { name: "Repository" });
    expect(trigger).toHaveAttribute("aria-required", "true");
    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Register" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-invalid", "true");
    expect(trigger).toHaveAccessibleDescription("Please select an option.");
    expect(screen.getByText("Please select an option.")).toHaveAttribute("role", "alert");

    const invalidResults = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(invalidResults.violations).toEqual([]);

    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "wallie/app" }));
    expect(trigger).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText("Please select an option.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Register" }));
    expect(onSubmit).toHaveBeenCalledWith("repo-1");
  });

  it("resets an externally form-associated SelectField and ignores commits when a fieldset disables", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    function Harness() {
      const [fieldsetDisabled, setFieldsetDisabled] = useState(false);
      return (
        <>
          <form id="external-select-form">
            <button type="reset">Reset external form</button>
          </form>
          <SelectField
            defaultValue="source"
            form="external-select-form"
            label="External dimension"
            name="dimension"
            options={[
              { label: "Request source", value: "source" },
              { label: "Model", value: "model" },
            ]}
          />
          <button onClick={() => setFieldsetDisabled(true)} type="button">
            Disable fieldset
          </button>
          <fieldset disabled={fieldsetDisabled}>
            <SelectField
              label="Guarded field"
              onValueChange={onValueChange}
              options={[
                { label: "One", value: "one" },
                { label: "Two", value: "two" },
              ]}
              value="one"
            />
          </fieldset>
        </>
      );
    }

    renderWithOverlays(<Harness />);

    const external = screen.getByRole("combobox", { name: "External dimension" });
    await user.click(external);
    await user.click(await screen.findByRole("option", { name: "Model" }));
    expect(external).toHaveAttribute("data-value", "model");

    await user.click(screen.getByRole("button", { name: "Reset external form" }));
    expect(external).toHaveAttribute("data-value", "source");
    expect(external).toHaveTextContent("Request source");

    const guarded = screen.getByRole("combobox", { name: "Guarded field" });
    await user.click(guarded);
    const twoOption = await screen.findByRole("option", { name: "Two" });
    fireEvent.click(screen.getByRole("button", { name: "Disable fieldset" }));
    fireEvent.click(twoOption);
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  FactoryManagementNavigation,
  useFactoryManagementGuard,
} from "@/features/settings/islands/factory-management-navigation";

import { AccessFactorySelector } from "./access-factory-selector";

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/features/factories/factory-selector", () => ({
  FactorySelector: ({ onSwitch }: { onSwitch: (go: () => void, label: string) => void }) => (
    <button onClick={() => onSwitch(navigate, "Support")} type="button">
      Switch to Support
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  navigate.mockReset();
});

/** Stands in for the factory details name field: a draft registered with the page guard. */
function DraftEditor() {
  const [draft, setDraft] = useState("Payments");
  useFactoryManagementGuard(draft !== "Payments", false);
  return (
    <input
      aria-label="Display name"
      onChange={(event) => setDraft(event.target.value)}
      value={draft}
    />
  );
}

function renderAccess() {
  return render(
    <OverlayProvider>
      <FactoryManagementNavigation>
        <AccessFactorySelector factories={[]} selectedValue="factory-1" />
        <DraftEditor />
      </FactoryManagementNavigation>
    </OverlayProvider>,
  );
}

it("switches factory without asking when nothing is unsaved", async () => {
  const user = userEvent.setup();
  renderAccess();

  await user.click(screen.getByRole("button", { name: "Switch to Support" }));

  expect(navigate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("asks before discarding an unsaved edit, and keeps the draft when the person stays", async () => {
  const user = userEvent.setup();
  renderAccess();
  const name = screen.getByRole("textbox", { name: "Display name" });
  await user.clear(name);
  await user.type(name, "Billing");

  await user.click(screen.getByRole("button", { name: "Switch to Support" }));
  const dialog = await screen.findByRole("alertdialog", {
    name: "Discard unsaved edits to this factory and leave?",
  });
  expect(navigate).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(dialog).not.toBeInTheDocument();
  expect(navigate).not.toHaveBeenCalled();
  expect(name).toHaveValue("Billing");
});

it("switches factory once the person discards the unsaved edit", async () => {
  const user = userEvent.setup();
  renderAccess();
  const name = screen.getByRole("textbox", { name: "Display name" });
  await user.clear(name);
  await user.type(name, "Billing");

  await user.click(screen.getByRole("button", { name: "Switch to Support" }));
  await screen.findByRole("alertdialog");
  await user.click(screen.getByRole("button", { name: "Discard and leave" }));

  expect(navigate).toHaveBeenCalledOnce();
});

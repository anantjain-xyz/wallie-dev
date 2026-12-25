// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import Link from "next/link";
import { useState, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/policies",
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// The App Router's Link, whose `onNavigate` the pages-router build used outside Next.js omits.
vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({ href, onNavigate, ...props }: ComponentProps<typeof Link>) => (
    <a
      {...props}
      href={String(href)}
      onClick={(event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        onNavigate?.({ preventDefault: () => undefined });
      }}
    />
  ),
}));

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceDrawerNavigation } from "@/components/app-shell/workspace-drawer-navigation";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AgentPromptForm } from "@/features/factory-agents/agent-prompt-form";
import {
  AutomationDraftNavigation,
  useAutomationDraftNavigation,
} from "@/features/factory-automations/automation-draft-navigation";
import { SuiteCurationForm } from "@/features/factory-benchmarks/suite-curation-form";
import {
  ScorerDraftGuard,
  ScorerDraftLink,
  useScorerDraftGuard,
} from "@/features/factory-scorers/scorer-draft-guard";
import { useFactoryManagementGuard } from "@/features/settings/islands/factory-management-navigation";
import { WorkspaceAreaNavigation } from "@/features/settings/workspace-area-navigation";
import { useFactoryPageLeaveGuard } from "./use-factory-page-leave-guard";

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const scope = { factoryId: id(1), workspaceId: id(2), workspaceSlug: "acme" };

function EditButton({ onEdit }: { onEdit: () => void }) {
  return (
    <button onClick={onEdit} type="button">
      Edit
    </button>
  );
}

function PageGuard() {
  const [dirty, setDirty] = useState(false);
  const { dialog } = useFactoryPageLeaveGuard(dirty, "", { description: "Unsaved." });
  return (
    <>
      <EditButton onEdit={() => setDirty(true)} />
      <Link href="/w/acme/inbox">Leave</Link>
      {dialog}
    </>
  );
}

function AutomationEditor() {
  const { setDirty } = useAutomationDraftNavigation();
  return (
    <>
      <EditButton onEdit={() => setDirty(true)} />
      <Link href="/w/acme/inbox">Leave</Link>
    </>
  );
}

function ScorerEditor() {
  const guard = useScorerDraftGuard();
  return (
    <>
      <EditButton onEdit={() => guard?.markDirty(true)} />
      <ScorerDraftLink href="/w/acme/scorers">Leave</ScorerDraftLink>
    </>
  );
}

function FactoryRowEditor() {
  const [dirty, setDirty] = useState(false);
  useFactoryManagementGuard(dirty, false);
  return <EditButton onEdit={() => setDirty(true)} />;
}

function DrawerPage() {
  const { drawer, sidebar } = getGroupedWorkspaceNavigation({
    canManageDefinition: false,
    factories: [],
    pathname: "/w/acme/workspace/factories",
    scope: { kind: "global" },
    workspaceSlug: "acme",
  });
  return (
    <>
      <WorkspaceDrawerNavigation
        getLinkProps={({ href }) => ({ href })}
        items={sidebar}
        sections={drawer}
        workspaceName="Acme"
      />
      <WorkspaceAreaNavigation>
        <FactoryRowEditor />
      </WorkspaceAreaNavigation>
    </>
  );
}

const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit" }));
const type = (name: string) => () =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value: "Edited" } });

const guards: { edit: () => void; link: string; name: string; page: ReactNode }[] = [
  { name: "the Factory page guard", edit, link: "Leave", page: <PageGuard /> },
  {
    name: "the automation guard",
    edit,
    link: "Leave",
    page: (
      <AutomationDraftNavigation>
        <AutomationEditor />
      </AutomationDraftNavigation>
    ),
  },
  {
    name: "the agent prompt guard",
    edit: type("Implementation prompt"),
    link: "Leave",
    page: (
      <>
        <Link href="/w/acme/agents">Leave</Link>
        <AgentPromptForm
          {...scope}
          form={{ kind: "revise", agentId: id(3), revision: 1, prompt: "Saved" }}
        />
      </>
    ),
  },
  {
    name: "the scorer link guard",
    edit,
    link: "Leave",
    page: (
      <ScorerDraftGuard>
        <ScorerEditor />
      </ScorerDraftGuard>
    ),
  },
  {
    name: "the suite form guard",
    edit: type("Suite name"),
    link: "Cancel",
    page: <SuiteCurationForm {...scope} taskChoices={[]} />,
  },
  { name: "the drawer's Workspace page guard", edit, link: "Members", page: <DrawerPage /> },
  { name: "the drawer's Settings guard", edit, link: "Settings", page: <DrawerPage /> },
];

const loading = () => document.querySelector("[data-route-progress]") !== null;
const slow = () => document.body.textContent!.includes("This page is taking longer than usual.");
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/w/acme/policies");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  push.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(guards)(
  "$name shows page loading only after the reader chooses to leave",
  async ({ edit: makeEdit, link, page }) => {
    render(<OverlayProvider>{page}</OverlayProvider>);
    makeEdit();

    fireEvent.click(screen.getByRole("link", { name: link }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await advance(1_000);
    expect(loading()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await advance(20_000);
    expect({ loading: loading(), slow: slow() }).toEqual({ loading: false, slow: false });
    expect(push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: link }));
    fireEvent.click(screen.getByRole("button", { name: /^Discard/u }));
    expect(push).toHaveBeenCalledOnce();
    await advance(1_000);
    expect(loading()).toBe(true);
  },
);

it("shows page loading for a link click that no guard holds", async () => {
  render(
    <OverlayProvider>
      <PageGuard />
    </OverlayProvider>,
  );
  fireEvent.click(screen.getByRole("link", { name: "Leave" }));
  await advance(1_000);
  expect(loading()).toBe(true);
});

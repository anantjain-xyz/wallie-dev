// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CreateSessionDialogLoading,
  CreateSessionDialogRequest,
  type CreateSessionDialogPreloadState,
  preloadCreateSessionDialog,
} from "@/components/app-shell/new-session-action";
import {
  prefetchShellNavHrefOnIntent,
  ShellHeader,
  shellNavFullPrefetch,
  shellNavLinkPrefetch,
} from "@/components/app-shell/shell-header";
import { SESSIONS_VIEW_STORAGE_KEY } from "@/components/app-shell/sessions-view-preference";
import {
  matchWorkspaceLocation,
  readFactoryRequest,
  resolveWorkspaceScope,
  workspaceScopeLocationKey,
  workspaceScopePreferenceKey,
} from "@/components/app-shell/workspace-location";
import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { WorkspaceScopeHandoff } from "@/components/app-shell/workspace-scope-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mocked = vi.hoisted(() => ({
  pathname: "/w/acme-corp",
  prefetch: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocked.pathname,
  useRouter: () => ({ prefetch: mocked.prefetch, push: mocked.push, replace: mocked.replace }),
  useSearchParams: () => mocked.searchParams,
}));

const clientMocks = vi.hoisted(() => ({
  createSessionFromClient: vi.fn(),
  deletePendingSessionAttachmentFromClient: vi.fn().mockResolvedValue(undefined),
  loadSessionCreationFactoriesFromClient: vi.fn().mockResolvedValue([]),
  loadSessionRepositoryOptionsFromClient: vi.fn(),
  uploadSessionAttachmentFromClient: vi.fn(),
}));

vi.mock("@/features/sessions/client", () => clientMocks);

const workspace = { id: "workspace-1", name: "Acme Corp", slug: "acme-corp" };
const creationFactory = { id: "factory-1", name: "Default Factory" };
const defaultOptions = [
  { ...creationFactory, isDefault: true, status: "active", canManage: true },
  { id: "other-factory", name: "Mobile", isDefault: false, status: "active" },
] satisfies FactorySelectionOption[];
const releaseWorkflow = {
  workflowId: "00000000-0000-4000-8000-000000000011",
  activationId: "00000000-0000-4000-8000-000000000012",
  label: "Release workflow",
};
const workflowOrigin = "/w/acme-corp/workflows?factory=factory-1&q=release#workflow-release";

type HeaderProps = Omit<Parameters<typeof ShellHeader>[0], "children">;

function createShellProps(props: Partial<HeaderProps>): HeaderProps {
  return {
    canManageFactoryDefinition: true,
    factories: defaultOptions,
    onboarding: { currentStep: "verify", status: "completed" },
    viewerAvatarUrl: null,
    viewerEmail: "owner@example.com",
    viewerId: "user-1",
    workspace,
    workspaceAvatarUrl: null,
    ...props,
  };
}

function renderShell(props: Partial<HeaderProps> = {}) {
  return renderToStaticMarkup(createElement(ShellHeader, createShellProps(props), "Page body"));
}

function shellElement(
  props: Partial<HeaderProps> = {},
  children: ReactNode = "Page body",
  {
    resourceFactoryId = null,
    receiptPath = mocked.pathname,
  }: {
    resourceFactoryId?: string | null;
    receiptPath?: string;
  } = {},
) {
  const header = createShellProps(props);
  const location = matchWorkspaceLocation(receiptPath, header.workspace.slug);
  const factories = header.factories ?? [];
  const query = readFactoryRequest(mocked.searchParams);
  return createElement(
    OverlayProvider,
    null,
    createElement(
      WorkspaceShortcutsProvider,
      null,
      createElement(
        ShellHeader,
        header,
        createElement(WorkspaceScopeHandoff, {
          snapshot: {
            factories: factories.filter(({ status }) => status === "active"),
            locationKey: workspaceScopeLocationKey(
              receiptPath,
              location?.detail ? undefined : query,
            ),
            picker: location?.detail ? "locked" : "header",
            scope: resolveWorkspaceScope(
              location,
              factories,
              query,
              location?.detail ? resourceFactoryId : undefined,
            ),
            viewerId: header.viewerId,
            workspaceId: header.workspace.id,
          },
        }),
        children,
      ),
    ),
  );
}

function mountShell(props: Partial<Omit<Parameters<typeof ShellHeader>[0], "children">> = {}) {
  return render(shellElement(props));
}

function mockScopedSessionOptions(definitionDigest?: string) {
  clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(({ factoryId }) =>
    Promise.resolve({
      defaultGithubRepositoryId: "repo",
      ...(definitionDigest ? { factoryDefinitionDigest: definitionDigest } : {}),
      factoryId,
      pipelineId: "pipeline",
      repositoryOptions: [{ id: "repo", fullName: "examples/product" }],
      stageOptions: [{ id: "plan", name: "Plan", position: 0, description: "" }],
    }),
  );
}

function mockWorkflowSessionOptions(options = [releaseWorkflow]) {
  const definitionDigest = "d".repeat(64);
  mockScopedSessionOptions(definitionDigest);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ definitionDigest, options }),
  );
}

describe("ShellHeader", () => {
  let originalMatchMediaDescriptor: PropertyDescriptor | undefined;
  let originalResizeObserverDescriptor: PropertyDescriptor | undefined;

  beforeAll(() => {
    originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(window, "matchMedia");
    originalResizeObserverDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "ResizeObserver",
    );

    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        addEventListener: vi.fn(),
        matches: false,
        media: query,
        removeEventListener: vi.fn(),
      })),
    });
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
  });

  afterEach(async () => {
    cleanup();
    // Radix FocusScope schedules onCloseAutoFocus in a 0ms timeout on unmount.
    await new Promise((resolve) => setTimeout(resolve, 0));
    mocked.pathname = "/w/acme-corp";
    mocked.prefetch.mockClear();
    mocked.push.mockClear();
    mocked.replace.mockClear();
    mocked.searchParams = new URLSearchParams();
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themePreference;
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    if (originalMatchMediaDescriptor) {
      Object.defineProperty(window, "matchMedia", originalMatchMediaDescriptor);
    } else {
      Reflect.deleteProperty(window, "matchMedia");
    }
    if (originalResizeObserverDescriptor) {
      Object.defineProperty(globalThis, "ResizeObserver", originalResizeObserverDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });

  beforeEach(() => {
    clientMocks.loadSessionCreationFactoriesFromClient
      .mockReset()
      .mockResolvedValue(defaultOptions);
  });

  it("puts a quiet Resume setup link in New session's place while onboarding is incomplete", () => {
    const html = renderShell({
      onboarding: { currentStep: "repository", status: "in_progress" },
    });

    expect(html).toContain('href="/w/acme-corp/onboarding"');
    expect(html).toContain('aria-label="Resume setup"');
    expect(html).not.toContain('aria-label="New session"');
    expect(html).not.toContain("data-dialog-state");
  });

  it("warms the only factory's session options after mount on All factories", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockClear();
    mockScopedSessionOptions();
    mocked.searchParams = new URLSearchParams("factory=all");
    const factory = {
      ...creationFactory,
      id: "Factory-Only",
      isDefault: true,
      status: "active",
    } satisfies FactorySelectionOption;

    // Warming starts once the dialog's code has loaded, which can outlast waitFor on a busy machine.
    await import("@/features/sessions/create-session-dialog");
    mountShell({ factories: [factory], viewerId: "preload-viewer-all" });

    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    await waitFor(() =>
      expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledWith({
        factoryId: "factory-only",
        workspaceId: workspace.id,
      }),
    );
  });

  it("does not warm session options when creation is unavailable or the factory is unchosen", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockClear();
    mockScopedSessionOptions();
    // With the dialog's code already loaded, an unwanted warm-up would show within the wait below.
    await import("@/features/sessions/create-session-dialog");
    mountShell({
      onboarding: { currentStep: "repository", status: "in_progress" },
      viewerId: "preload-viewer-setup",
    });
    cleanup();
    mocked.searchParams = new URLSearchParams("factory=all");
    mountShell({ viewerId: "preload-viewer-many" });

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).not.toHaveBeenCalled();
  });

  it("says Resume setup before setup starts and gives read-only viewers the admin handoff", () => {
    const onboarding = { currentStep: "github", status: "not_started" } as const;
    const { rerender } = mountShell({ onboarding });
    expect(screen.getByRole("link", { name: "Resume setup" })).toHaveAccessibleDescription(
      "Finish workspace setup to start a session.",
    );
    expect(screen.queryByText("Start setup")).toBeNull();
    rerender(shellElement({ canManageFactoryDefinition: false, onboarding }));
    expect(screen.getByRole("link", { name: "View setup" })).toHaveAccessibleDescription(
      "Ask a workspace owner or admin to finish setup.",
    );
    expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
  });

  it("names only the authorized, locked archived scope without offering a picker", () => {
    mocked.pathname = "/w/acme-corp/sessions/42";
    const archived = {
      ...creationFactory,
      name: "Amber Atelier",
      isDefault: false,
      status: "archived",
    } as const;
    render(
      shellElement({ factories: [archived] }, "Historical fixture", {
        resourceFactoryId: archived.id,
      }),
    );
    expect(screen.getByText("Amber Atelier (archived)")).toBeVisible();
    expect(screen.getByText("This factory is archived.")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Factory" })).toBeNull();
  });

  it("keeps the phone header on one row with an icon-only New session and no theme button", () => {
    mountShell();
    const header = document.querySelector<HTMLElement>("[data-shell-header]")!;
    const row = header.querySelector(".ui-shell-header-inset > div")!;
    expect(row).toHaveClass("flex-nowrap");
    expect(row).not.toHaveClass("flex-wrap");

    const launch = within(header).getByRole("button", { name: "New session" });
    expect(launch).toHaveClass("max-sm:size-11", "max-sm:px-0");
    expect(within(launch).getByText("New session")).toHaveClass("max-sm:hidden");

    expect(
      within(header).getByRole("button", {
        name: /^Theme: (System|Dark|Light)$/,
      }),
    ).toHaveClass("max-sm:hidden");
  });

  it("keeps the phone header on one row with a short visible Setup label", () => {
    mountShell({ onboarding: { currentStep: "repository", status: "in_progress" } });
    const header = document.querySelector<HTMLElement>("[data-shell-header]")!;
    const row = header.querySelector(".ui-shell-header-inset > div")!;
    expect(row).toHaveClass("flex-nowrap");

    const resume = within(header).getByRole("link", { name: "Resume setup" });
    expect(row).toContainElement(resume);
    expect(resume).toHaveClass("min-h-11");
    expect(resume).not.toHaveClass("max-sm:size-11");
    expect(within(resume).getByText("Resume setup")).toHaveClass("max-sm:hidden");
    expect(within(resume).getByText("Setup")).toHaveClass("sm:hidden");
  });

  it("keeps New session available after onboarding is complete", () => {
    mountShell();
    expect(screen.getByRole("button", { name: "New session" })).toBeVisible();
    expect(screen.queryByText("Resume setup")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("blocks creation on the eligible Board while workspace onboarding is incomplete", () => {
    mocked.searchParams = new URLSearchParams({ factory: creationFactory.id, create: "1" });
    mountShell({ onboarding: { currentStep: "repository", status: "in_progress" } });

    expect(screen.getByRole("link", { name: "Resume setup" })).toHaveAttribute(
      "href",
      "/w/acme-corp/onboarding",
    );
    expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
    expect(mocked.replace).toHaveBeenCalledWith("/w/acme-corp/onboarding");
  });

  it.each(["", "runs", "sessions/42", "settings"])(
    "offers one quiet Resume setup link and no setup banner on /w/acme-corp/%s",
    (path) => {
      mocked.pathname = path ? `/w/acme-corp/${path}` : "/w/acme-corp";
      mountShell({ onboarding: { currentStep: "repository", status: "in_progress" } });

      const header = document.querySelector<HTMLElement>("[data-shell-header]")!;
      const resume = within(header).getByRole("link", { name: "Resume setup" });
      expect(screen.getAllByRole("link", { name: "Resume setup" })).toHaveLength(1);
      expect(resume).toHaveAttribute("href", "/w/acme-corp/onboarding");
      expect(resume).toHaveClass("ui-button");
      expect(resume).not.toHaveClass("ui-button-primary");
      expect(resume).toHaveAccessibleDescription("Finish workspace setup to start a session.");
      // The reason is the link's description and tooltip, not a second header row.
      expect(screen.getByText("Finish workspace setup to start a session.")).not.toBeVisible();
      expect(header.querySelector(".border-t")).toBeNull();
      expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
    },
  );

  it("blocks the default-factory creation deep link for an unauthorized viewer", () => {
    mocked.searchParams = new URLSearchParams("create=1&factory=factory-1");
    mountShell({ factories: [] });
    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["the workspace home", "/w/acme-corp", ""],
    ["the explicit default factory scope", "/w/acme-corp", "factory=factory-1"],
    ["a case-insensitive default factory id", "/w/acme-corp", "factory=FACTORY-1"],
    ["a runs list page", "/w/acme-corp/runs", ""],
    ["an unscoped session detail page", "/w/acme-corp/sessions/42", ""],
    ["an unscoped run detail page", "/w/acme-corp/runs/run-1", ""],
    ["a workflow editor", "/w/acme-corp/workflows/workflow-1", ""],
    ["global Settings", "/w/acme-corp/settings", ""],
  ])("places one New session launcher at %s", (_label, pathname, query) => {
    mocked.pathname = pathname;
    mocked.searchParams = new URLSearchParams(query);
    mountShell();
    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: /New session in/ })).toBeNull();
  });

  it.each([
    ["another factory", "factory=other-factory"],
    ["the all-factories aggregate", "factory=all"],
    ["a repeated malformed scope", "factory=factory-1&factory=other-factory"],
    ["an unknown factory id", "factory=missing-factory"],
  ])("never rewrites New session to the default factory from %s", (_label, query) => {
    mocked.searchParams = new URLSearchParams(query);
    mountShell();
    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: /New session in/ })).toBeNull();
    expect(mocked.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["Inbox", "/w/acme-corp/inbox"],
    ["Governance", "/w/acme-corp/governance"],
    ["Context", "/w/acme-corp/context"],
    ["Memory", "/w/acme-corp/memory"],
  ])("does not route an implicit %s scope to a default-factory launch", (_label, pathname) => {
    mocked.pathname = pathname;
    mountShell();
    expect(screen.queryByRole("link", { name: /New session in/ })).toBeNull();
    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
  });

  it("blocks a create deep link in an unknown scope without offering a different factory", () => {
    mocked.searchParams = new URLSearchParams("create=1&factory=missing-factory");
    mountShell();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: /New session in/ })).toBeNull();
  });

  it("uses the committed detail factory and waits for a new route’s receipt", async () => {
    const detailPath = "/w/acme-corp/sessions/42";
    const [defaultFactory, otherFactory] = defaultOptions;
    const header = { viewerId: "detail-composer-receipt" };
    mockScopedSessionOptions();
    mocked.pathname = detailPath;
    mocked.searchParams = new URLSearchParams(`factory=${defaultFactory.id}`);
    const oldReceipt = { resourceFactoryId: otherFactory.id, receiptPath: detailPath };
    const view = render(shellElement(header, "Detail", oldReceipt));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await screen.findByLabelText("Prompt");
    const dialog = await screen.findByRole("dialog", { name: "New session" });
    const picker = await within(dialog).findByRole("combobox", { name: "Factory" });
    expect(picker).toHaveTextContent(otherFactory.name);
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: defaultFactory.name }));
    expect(picker).toHaveTextContent(defaultFactory.name);
    expect(screen.getByText(otherFactory.name, { selector: "header span" })).toBeInTheDocument();
    expect(mocked.push).not.toHaveBeenCalled();
    expect(mocked.replace).not.toHaveBeenCalled();

    mocked.pathname = "/w/acme-corp/runs/run-1";
    view.rerender(shellElement(header, "Run detail", oldReceipt));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "New session" })).toBeDisabled();
    view.rerender(shellElement(header, "Run detail", { resourceFactoryId: otherFactory.id }));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    const nextDialog = await screen.findByRole("dialog", { name: "New session" });
    expect(await within(nextDialog).findByRole("combobox", { name: "Factory" })).toHaveTextContent(
      otherFactory.name,
    );
  });

  it("opens global Settings without preselecting a URL filter or remembered factory", async () => {
    const viewerId = "global-composer";
    mocked.pathname = "/w/acme-corp/settings";
    mocked.searchParams = new URLSearchParams(
      `category=integrations&factory=${creationFactory.id}`,
    );
    window.localStorage.setItem(
      workspaceScopePreferenceKey(viewerId, workspace.id),
      creationFactory.id,
    );
    mountShell({ viewerId });
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    const dialog = await screen.findByRole("dialog", { name: "New session" });
    expect(await within(dialog).findByRole("combobox", { name: "Factory" })).toHaveTextContent(
      "Choose a factory",
    );
    expect(mocked.replace).not.toHaveBeenCalled();
  });

  it("seeds the New session dialog with sorted active factories while revalidating", async () => {
    const pending = Promise.withResolvers<FactorySelectionOption[]>();
    clientMocks.loadSessionCreationFactoriesFromClient.mockReturnValue(pending.promise);
    const reversed = [
      { id: "other-factory", name: "Mobile", isDefault: false, status: "active" },
      { ...creationFactory, isDefault: true, status: "active", canManage: true },
      { id: "archived-factory", name: "Archived", isDefault: false, status: "archived" },
    ] satisfies FactorySelectionOption[];
    mocked.pathname = "/w/acme-corp/sessions";
    mocked.searchParams = new URLSearchParams("factory=all");
    mountShell({ factories: reversed, viewerId: "optimistic-shell" });

    const trigger = screen.getByRole("button", { name: "New session" });
    fireEvent.focus(trigger);
    fireEvent.click(trigger);
    await screen.findByLabelText("Prompt");
    const dialog = screen.getByRole("dialog", { name: "New session" });
    const picker = within(dialog).getByRole("combobox", { name: "Factory" });
    expect(within(dialog).queryByText("Loading factories…")).not.toBeInTheDocument();
    expect(picker).toHaveTextContent("Choose a factory");

    fireEvent.click(picker);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      creationFactory.name,
      "Mobile",
    ]);
    await act(async () => pending.resolve(reversed));
  });

  it("keeps Runtime & Releases current on the page and both existing setup bookmarks", async () => {
    mocked.pathname = "/w/acme-corp/definition";
    mocked.searchParams = new URLSearchParams("factory=factory-1");
    const initialUrl = window.location.href;
    try {
      mountShell({ canManageFactoryDefinition: true });
      const row = await screen.findByRole("navigation", { name: "Factory views" });
      const runtime = within(row).getByRole("link", { name: "Runtime & Releases" });
      expect(runtime).toHaveAttribute("href", "/w/acme-corp/definition?factory=factory-1");
      for (const hash of ["", "#factory-setup", "#definition-field-stages"]) {
        window.history.replaceState(null, "", hash || initialUrl);
        fireEvent(window, new Event("hashchange"));
        expect(Array.from(row.querySelectorAll('[aria-current="page"]'))).toEqual([runtime]);
      }
    } finally {
      window.history.replaceState(null, "", initialUrl);
    }
  });

  it("uses the locked detail receipt, once it arrives, over the query for Factory tabs", async () => {
    mocked.pathname = "/w/acme-corp/agents/agent-1";
    mocked.searchParams = new URLSearchParams("factory=factory-1&q=unrelated");
    const factory = { ...defaultOptions[1], canManage: true };
    const factories = [defaultOptions[0], factory];
    const props = createShellProps({ canManageFactoryDefinition: true, factories });
    const receipt = {
      factories,
      locationKey: workspaceScopeLocationKey(mocked.pathname),
      picker: "locked" as const,
      scope: { kind: "factory" as const, factory },
      viewerId: props.viewerId,
      workspaceId: workspace.id,
    };
    const header = (viewerId: string) =>
      createElement(
        ShellHeader,
        props,
        createElement(WorkspaceScopeHandoff, { snapshot: { ...receipt, viewerId } }),
      );
    const view = render(header("different-user"));
    const row = await screen.findByRole("navigation", { name: "Factory views" });
    const context = within(row).getByRole("link", { name: "Context" });
    // Another viewer's receipt is ignored, so the URL's factory stands in until this one arrives.
    expect(context).toHaveAttribute("href", "/w/acme-corp/context?factory=factory-1");

    view.rerender(header(props.viewerId));
    expect(context).toHaveAttribute("href", "/w/acme-corp/context?factory=other-factory");
    expect(row.querySelector('[aria-current="page"]')).toHaveTextContent("Agents");
    expect(screen.queryByRole("combobox", { name: "Factory" })).toBeNull();
  });

  it("restores the launch page, query, anchor and launcher focus on cancel", async () => {
    const origin = "/w/acme-corp/runs?status=error&factory=all#main-content";
    mocked.pathname = "/w/acme-corp/sessions";
    mocked.searchParams = new URLSearchParams({
      factory: "factory-1",
      create: "1",
      returnTo: origin,
    });
    const { rerender } = mountShell();

    const dialog = await screen.findByRole("dialog", { name: "New session" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(mocked.replace).toHaveBeenCalledWith(origin, { scroll: true }));

    mocked.pathname = "/w/acme-corp/runs";
    mocked.searchParams = new URLSearchParams("status=error&factory=all");
    rerender(shellElement());
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
  });

  it("uses Sessions rather than a different workspace as the direct URL fallback", async () => {
    mocked.pathname = "/w/acme-corp";
    mocked.searchParams = new URLSearchParams({
      create: "1",
      returnTo: "/w/another-workspace",
    });
    mountShell();

    const dialog = await screen.findByRole("dialog", { name: "New session" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(mocked.replace).toHaveBeenCalledWith("/w/acme-corp/sessions?factory=factory-1", {
        scroll: true,
      }),
    );
  });

  it("keeps an unsent draft mounted while the factory scope changes", async () => {
    await import("@/features/sessions/create-session-dialog");
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      defaultGithubRepositoryId: null,
      pipelineId: null,
      repositoryOptions: [],
      stageOptions: [],
    });
    const view = mountShell();

    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    const prompt = await screen.findByLabelText("Prompt");
    fireEvent.change(prompt, { target: { value: "Keep this draft" } });
    expect(prompt).toHaveValue("Keep this draft");

    mocked.searchParams = new URLSearchParams("factory=other-factory");
    view.rerender(shellElement());
    await waitFor(() => expect(screen.queryByLabelText("Prompt")).toBeNull());
    expect(screen.getByRole("button", { name: "New session" })).toBeVisible();

    mocked.searchParams = new URLSearchParams();
    view.rerender(shellElement());
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Keep this draft");
  });

  it.each([
    ["success before the switch commits", "success"],
    ["a rejected request after the switch commits", "rejected"],
    ["an unconfirmed request started from All factories", "unconfirmed"],
    ["a rejected workflow launch after its URL is cleaned", "workflow"],
    ["loss of eligibility without a picker interaction", "ineligible"],
  ] as const)("releases the creation preview for %s", async (_label, outcome) => {
    const fromAll = outcome === "unconfirmed";
    const launch = outcome === "workflow";
    const target = fromAll ? defaultOptions[1] : creationFactory;
    const archiveTarget: FactorySelectionOption = {
      id: "archive",
      name: "Archive",
      isDefault: false,
      status: "active",
    };
    const header = {
      factories: [...defaultOptions, archiveTarget],
      viewerId: `creation-${outcome}`,
    };
    const archiveHref = "/w/acme-corp/sessions?factory=archive";
    const canonicalUrl = "/w/acme-corp/sessions/42";
    const draftPrompt = "Document the new approval flow";
    const pending = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    clientMocks.createSessionFromClient.mockReset().mockReturnValueOnce(pending.promise);
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue(defaultOptions);
    if (launch) mockWorkflowSessionOptions();
    else mockScopedSessionOptions();

    mocked.pathname = "/w/acme-corp/sessions";
    mocked.searchParams = new URLSearchParams({
      factory: fromAll ? "all" : target.id,
      ...(launch
        ? {
            create: "1",
            returnTo: workflowOrigin,
            workflowActivation: releaseWorkflow.activationId,
          }
        : {}),
    });
    const view = render(shellElement(header, createElement("h1", null, "Sessions")));
    if (!launch) fireEvent.click(screen.getByRole("button", { name: "New session" }));
    const prompt = await screen.findByLabelText("Prompt");
    const dialog = screen.getByRole("dialog", { name: "New session" });
    if (fromAll) {
      fireEvent.click(await within(dialog).findByRole("combobox", { name: "Factory" }));
      fireEvent.click(screen.getByRole("option", { name: target.name }));
    }
    fireEvent.change(prompt, {
      target: { value: draftPrompt },
    });
    const submit = within(dialog).getByRole("button", { name: "Start session" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByRole("region", { name: "Creating session" })).toBeVisible();
    const [original] = clientMocks.createSessionFromClient.mock.calls[0];
    expect(original.factoryId).toBe(target.id);
    if (launch) {
      const cleanUrl = `${mocked.pathname}?factory=${target.id}`;
      expect(mocked.replace).toHaveBeenCalledExactlyOnceWith(cleanUrl, { scroll: false });
      expect(original.workflowSelection).toEqual({
        workflowId: releaseWorkflow.workflowId,
        activationId: releaseWorkflow.activationId,
      });
      mocked.searchParams = new URLSearchParams({ factory: target.id });
      view.rerender(shellElement(header, createElement("h1", null, "Sessions")));
      expect(screen.getByRole("region", { name: "Creating session" })).toBeVisible();
    }

    if (outcome !== "ineligible") {
      fireEvent.click(screen.getByRole("combobox", { name: "Factory" }));
      fireEvent.click(screen.getByRole("option", { name: "Archive" }));
      expect(mocked.push).toHaveBeenCalledExactlyOnceWith(archiveHref, { scroll: false });
      expect(screen.getByRole("heading", { name: "Sessions" })).toBeVisible();
    }

    const settle = () =>
      act(async () => {
        if (outcome === "unconfirmed") pending.reject(new TypeError("Failed to fetch"));
        else if (outcome === "rejected" || launch)
          pending.reject(
            Object.assign(new Error("Repository unavailable"), { creationRejected: true }),
          );
        else pending.resolve({ canonicalUrl, number: 42 });
      });
    if (outcome === "success") await settle();
    if (outcome === "ineligible") {
      view.rerender(
        shellElement(
          {
            ...header,
            factories: header.factories.map((factory) =>
              factory.id === target.id ? { ...factory, status: "archived" } : factory,
            ),
          },
          createElement("h1", null, "Archived sessions"),
        ),
      );
    } else {
      mocked.searchParams = new URLSearchParams("factory=archive");
      archiveTarget.status = "archived";
      view.rerender(shellElement(header, createElement("h1", null, "Archived sessions")));
    }
    expect(screen.getByRole("heading", { name: "Archived sessions" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Creating session" })).toBeNull();
    if (outcome !== "success") await settle();
    expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
    expect(mocked.push).toHaveBeenCalledTimes(outcome === "ineligible" ? 0 : 1);

    if (outcome === "success" || outcome === "ineligible") {
      expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
      expect(screen.queryByText("Session #42 created.")).toBeNull();
      return;
    }

    fireEvent.click(await screen.findByRole("button", { name: "Open draft" }));
    const recoveryQuery = new URLSearchParams({
      factory: target.id,
      create: "1",
      ...(launch
        ? { returnTo: workflowOrigin, workflowActivation: releaseWorkflow.activationId }
        : {}),
    });
    expect(mocked.push.mock.lastCall?.[0]).toBe(`${mocked.pathname}?${recoveryQuery}`);
    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
    mocked.searchParams = recoveryQuery;
    if (outcome === "rejected") {
      view.rerender(
        shellElement({
          ...header,
          factories: header.factories.filter(({ id }) => id !== target.id),
        }),
      );
      expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
      expect(screen.getByRole("button", { name: "New session" })).toBeEnabled();
    }
    view.rerender(shellElement(header));
    const recovered = await screen.findByRole("dialog", { name: "New session" });
    expect(within(recovered).getByLabelText("Prompt")).toHaveValue(draftPrompt);
    if (launch) {
      expect(await within(recovered).findByText(releaseWorkflow.label)).toBeVisible();
      fireEvent.keyDown(recovered, { key: "Escape" });
      expect(mocked.replace).toHaveBeenLastCalledWith(workflowOrigin, { scroll: true });
      return;
    }
    const unconfirmed = outcome === "unconfirmed";
    const retry = within(recovered).getByRole("button", {
      name: unconfirmed ? "Retry original request" : "Start session",
    });
    clientMocks.createSessionFromClient.mockResolvedValueOnce({ canonicalUrl, number: 42 });
    await waitFor(() => expect(retry).toBeEnabled());
    await act(async () => fireEvent.click(retry));
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2);
    const [replayed] = clientMocks.createSessionFromClient.mock.calls[1];
    if (unconfirmed) expect(replayed).toEqual(original);
    else {
      expect(replayed).toEqual({ ...original, requestId: expect.any(String) });
      expect(replayed.requestId).not.toBe(original.requestId);
    }
  });

  it.each(["canonical detail", "an archived switch"] as const)(
    "honors the next workflow launch's exact return after confirming creation and opening %s",
    async (destination) => {
      const sessions = "/w/acme-corp/sessions";
      const canonicalUrl = `${sessions}/42`;
      const archiveTarget: FactorySelectionOption = {
        id: "archive",
        name: "Archive",
        isDefault: false,
        status: "active",
      };
      const header = {
        factories: [...defaultOptions, archiveTarget],
        viewerId: `confirmed-${destination}`,
      };
      mocked.pathname = sessions;
      mocked.searchParams = new URLSearchParams({ factory: creationFactory.id });
      clientMocks.createSessionFromClient
        .mockReset()
        .mockResolvedValueOnce({ canonicalUrl, number: 42 });
      mockScopedSessionOptions();
      const view = mountShell(header);
      fireEvent.click(screen.getByRole("button", { name: "New session" }));
      fireEvent.change(await screen.findByLabelText("Prompt"), {
        target: { value: "Document the completed request" },
      });
      const submit = screen.getByRole("button", { name: "Start session" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      await waitFor(() => expect(mocked.push).toHaveBeenCalledExactlyOnceWith(canonicalUrl));
      expect(screen.getByRole("region", { name: "Creating session" })).toBeVisible();

      if (destination === "canonical detail") {
        mocked.pathname = canonicalUrl;
        mocked.searchParams = new URLSearchParams();
      } else {
        fireEvent.click(screen.getByRole("combobox", { name: "Factory" }));
        fireEvent.click(screen.getByRole("option", { name: "Archive" }));
        expect(mocked.push).toHaveBeenLastCalledWith(`${sessions}?factory=archive`, {
          scroll: false,
        });
        mocked.searchParams = new URLSearchParams({ factory: archiveTarget.id });
        archiveTarget.status = "archived";
      }
      view.rerender(shellElement(header));
      expect(screen.queryByRole("region", { name: "Creating session" })).toBeNull();

      mocked.pathname = sessions;
      mocked.searchParams = new URLSearchParams({
        factory: creationFactory.id,
        create: "1",
        returnTo: workflowOrigin,
        workflowActivation: releaseWorkflow.activationId,
      });
      view.rerender(shellElement(header));
      const dialog = await screen.findByRole("dialog", { name: "New session" });
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(mocked.replace).toHaveBeenLastCalledWith(workflowOrigin, { scroll: true });
    },
  );

  it.each(["resume the preview", "resume after Back"] as const)(
    "opens a fresh composer while a launch request stays in flight (%s)",
    async (action) => {
      const header = { viewerId: `launch-${action}` };
      const rejected = Object.assign(new Error("Repository unavailable"), {
        creationRejected: true,
      });
      const draft = "Prepare the release checklist";
      let pendingReject!: (error: Error) => void;
      clientMocks.createSessionFromClient.mockReset().mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            pendingReject = reject;
          }),
      );
      mockWorkflowSessionOptions();
      mocked.pathname = "/w/acme-corp/sessions";
      mocked.searchParams = new URLSearchParams({
        factory: creationFactory.id,
        create: "1",
        returnTo: workflowOrigin,
        workflowActivation: releaseWorkflow.activationId,
      });
      const view = mountShell(header);
      fireEvent.change(await screen.findByLabelText("Prompt"), { target: { value: draft } });
      const submit = screen.getByRole("button", { name: "Start session" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      const [original] = clientMocks.createSessionFromClient.mock.calls[0];
      expect(original.workflowSelection).toEqual({
        workflowId: releaseWorkflow.workflowId,
        activationId: releaseWorkflow.activationId,
      });
      mocked.searchParams = new URLSearchParams({ factory: creationFactory.id });
      view.rerender(shellElement(header));
      const back = screen.getByRole("button", { name: /Back to workspace/ });
      if (action !== "resume the preview") fireEvent.click(back);

      // New session stays usable: it opens a clean composer rather than forcing
      // the user back onto the earlier request's preview.
      fireEvent.click(screen.getByRole("button", { name: "New session" }));
      const dialog = await screen.findByRole("dialog", { name: "New session" });
      expect(within(dialog).getByLabelText("Prompt")).toHaveValue("");
      expect(screen.queryByRole("region", { name: "Creating session" })).toBeNull();

      // Closing the fresh dialog leaves the earlier request running in the background.
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
      await act(async () => pendingReject(rejected));
      fireEvent.click(await screen.findByRole("button", { name: "Open draft" }));
      const recoveryQuery = new URLSearchParams({
        factory: creationFactory.id,
        create: "1",
        returnTo: workflowOrigin,
        workflowActivation: releaseWorkflow.activationId,
      });
      expect(mocked.push.mock.lastCall?.[0]).toBe(`${mocked.pathname}?${recoveryQuery}`);
      mocked.searchParams = recoveryQuery;
      view.rerender(shellElement(header));
      const recovered = await screen.findByRole("dialog", { name: "New session" });
      expect(await within(recovered).findByText(releaseWorkflow.label)).toBeVisible();
      expect(within(recovered).getByLabelText("Prompt")).toHaveValue(draft);
      const retry = within(recovered).getByRole("button", { name: "Start session" });
      await waitFor(() => expect(retry).toBeEnabled());
      clientMocks.createSessionFromClient.mockResolvedValueOnce({
        canonicalUrl: "/w/acme-corp/sessions/42",
        number: 42,
      });
      await act(async () => fireEvent.click(retry));
      const [resubmitted] = clientMocks.createSessionFromClient.mock.calls[1];
      expect(resubmitted.workflowSelection).toEqual(original.workflowSelection);
      expect(mocked.push).toHaveBeenLastCalledWith("/w/acme-corp/sessions/42");
    },
  );

  it("opens a fresh composer after the earlier launch completes in the background", async () => {
    const header = { viewerId: "launch-start-after-completion" };
    const canonicalUrl = "/w/acme-corp/sessions/42";
    const pending = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    clientMocks.createSessionFromClient.mockReset().mockReturnValueOnce(pending.promise);
    mockWorkflowSessionOptions();
    mocked.pathname = "/w/acme-corp/sessions";
    mocked.searchParams = new URLSearchParams({
      factory: creationFactory.id,
      create: "1",
      returnTo: workflowOrigin,
      workflowActivation: releaseWorkflow.activationId,
    });
    const view = mountShell(header);
    fireEvent.change(await screen.findByLabelText("Prompt"), {
      target: { value: "Prepare the release checklist" },
    });
    const submit = screen.getByRole("button", { name: "Start session" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    mocked.searchParams = new URLSearchParams({ factory: creationFactory.id });
    view.rerender(shellElement(header));
    fireEvent.click(screen.getByRole("button", { name: /Back to workspace/ }));
    await act(async () => pending.resolve({ canonicalUrl, number: 42 }));
    expect(mocked.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("");
    expect(screen.queryByText("Session #42 created.")).toBeNull();
    expect(await screen.findByRole("combobox", { name: "Workflow" })).toHaveTextContent(
      "Default pipeline",
    );
  });

  it.each(["viewer", "workspace"] as const)(
    "does not carry a saved workflow launch across a change of %s at the same URL",
    async (identity) => {
      const owner = { viewerId: `workflow-owner-${identity}` };
      const next =
        identity === "viewer"
          ? { viewerId: "another-viewer" }
          : { ...owner, workspace: { ...workspace, id: "another-workspace" } };
      const canonicalUrl = "/w/acme-corp/sessions/42";
      const pending = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
      clientMocks.createSessionFromClient.mockReset().mockReturnValueOnce(pending.promise);
      mockWorkflowSessionOptions();
      mocked.pathname = "/w/acme-corp/sessions";
      mocked.searchParams = new URLSearchParams({
        factory: creationFactory.id,
        create: "1",
        returnTo: workflowOrigin,
        workflowActivation: releaseWorkflow.activationId,
      });
      const view = mountShell(owner);
      fireEvent.change(await screen.findByLabelText("Prompt"), {
        target: { value: "Prepare the original release" },
      });
      const submit = screen.getByRole("button", { name: "Start session" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      mocked.searchParams = new URLSearchParams({ factory: creationFactory.id });
      view.rerender(shellElement(owner));
      fireEvent.click(screen.getByRole("button", { name: /Back to workspace/ }));
      mocked.replace.mockClear();
      view.rerender(shellElement(next));
      fireEvent.click(screen.getByRole("button", { name: "New session" }));
      const dialog = await screen.findByRole("dialog", { name: "New session" });
      expect(within(dialog).getByLabelText("Prompt")).toHaveValue("");
      expect(await within(dialog).findByRole("combobox", { name: "Workflow" })).toHaveTextContent(
        "Default pipeline",
      );
      expect(within(dialog).queryByText(releaseWorkflow.label)).toBeNull();
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(mocked.replace).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "New session" }));
      expect(screen.getByRole("dialog", { name: "New session" })).toBeVisible();
      view.rerender(shellElement(owner));
      expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
      await act(async () => pending.resolve({ canonicalUrl, number: 42 }));
      expect(mocked.push).not.toHaveBeenCalled();
      expect(screen.queryByText("Session #42 created.")).toBeNull();
    },
  );

  it("restores the exact failed launch draft from its recovery toast", async () => {
    const header = { viewerId: "same-publication-different-return" };
    const sessions = "/w/acme-corp/sessions";
    const canonicalUrl = `${sessions}/42`;
    const pending = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    const nextOrigin = "/w/acme-corp/workflows?factory=factory-1&q=other#workflow-other";
    const originalQuery = new URLSearchParams({
      factory: creationFactory.id,
      create: "1",
      returnTo: workflowOrigin,
      workflowActivation: releaseWorkflow.activationId,
    });
    clientMocks.createSessionFromClient.mockReset().mockReturnValueOnce(pending.promise);
    mockWorkflowSessionOptions();
    mocked.pathname = sessions;
    mocked.searchParams = originalQuery;
    const view = mountShell(header);
    fireEvent.change(await screen.findByLabelText("Prompt"), {
      target: { value: "Prepare the original release" },
    });
    const submit = screen.getByRole("button", { name: "Start session" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    const [original] = clientMocks.createSessionFromClient.mock.calls[0];
    expect(original.requestId).toEqual(expect.any(String));

    mocked.searchParams = new URLSearchParams({ factory: creationFactory.id });
    view.rerender(shellElement(header));
    fireEvent.click(screen.getByRole("button", { name: /Back to workspace/ }));
    await act(async () => pending.reject(new TypeError("Failed to fetch")));
    expect(await screen.findByRole("button", { name: "Open draft" })).toBeVisible();

    // A newer launch for the same publication opens a clean composer instead of
    // blocking behind the earlier uncertain request.
    mocked.searchParams = new URLSearchParams(originalQuery);
    mocked.searchParams.set("returnTo", nextOrigin);
    view.rerender(shellElement(header));
    const next = await screen.findByRole("dialog", { name: "New session" });
    expect(within(next).getByLabelText("Prompt")).toHaveValue("");
    expect(
      within(next).queryByText(/An earlier request may already have created a session/),
    ).toBeNull();
    fireEvent.keyDown(next, { key: "Escape" });

    // Recovering restores the original draft, launch, and exact request.
    fireEvent.click(await screen.findByRole("button", { name: "Open draft" }));
    expect(mocked.push.mock.lastCall?.[0]).toBe(`${sessions}?${originalQuery}`);
    mocked.searchParams = originalQuery;
    view.rerender(shellElement(header));
    const retry = screen.getByRole("button", { name: "Retry original request" });
    await waitFor(() => expect(retry).toBeEnabled());
    clientMocks.createSessionFromClient.mockResolvedValueOnce({ canonicalUrl, number: 42 });
    await act(async () => fireEvent.click(retry));
    expect(clientMocks.createSessionFromClient).toHaveBeenNthCalledWith(2, original);
  });

  it.each(["success", "rejected", "unconfirmed"] as const)(
    "keeps an earlier request running behind a newer workflow launch as %s",
    async (outcome) => {
      const header = { viewerId: `overlapping-launches-${outcome}` };
      const sessions = "/w/acme-corp/sessions";
      const canonicalUrl = "/w/acme-corp/sessions/42";
      const pending = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
      const nextWorkflow = {
        ...releaseWorkflow,
        activationId: "00000000-0000-4000-8000-000000000013",
        label: "Next release workflow",
      };
      const nextOrigin = "/w/acme-corp/workflows?factory=factory-1&q=next#workflow-next";
      const originalQuery = new URLSearchParams({
        factory: creationFactory.id,
        create: "1",
        returnTo: workflowOrigin,
        workflowActivation: releaseWorkflow.activationId,
      });
      clientMocks.createSessionFromClient.mockReset().mockReturnValueOnce(pending.promise);
      mockWorkflowSessionOptions([releaseWorkflow, nextWorkflow]);
      mocked.pathname = sessions;
      mocked.searchParams = originalQuery;
      const view = mountShell(header);
      fireEvent.change(await screen.findByLabelText("Prompt"), {
        target: { value: "Publish the earlier release" },
      });
      const submit = screen.getByRole("button", { name: "Start session" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      expect(screen.getByRole("region", { name: "Creating session" })).toBeVisible();
      const [original] = clientMocks.createSessionFromClient.mock.calls[0];
      expect(mocked.replace).toHaveBeenCalledExactlyOnceWith(
        `${sessions}?factory=${creationFactory.id}`,
        { scroll: false },
      );

      mocked.searchParams = new URLSearchParams({
        factory: creationFactory.id,
        create: "1",
        returnTo: nextOrigin,
        workflowActivation: nextWorkflow.activationId,
      });
      view.rerender(shellElement(header));
      const nextDialog = await screen.findByRole("dialog", { name: "New session" });
      expect(screen.queryByRole("region", { name: "Creating session" })).toBeNull();
      expect(within(nextDialog).getByRole("button", { name: "Close" })).toBeEnabled();
      expect(mocked.replace).toHaveBeenCalledTimes(1);
      expect(await within(nextDialog).findByText(nextWorkflow.label)).toBeVisible();

      // The newer launch is immediately usable while the earlier request settles.
      const newerSubmit = within(nextDialog).getByRole("button", { name: "Start session" });
      fireEvent.change(within(nextDialog).getByLabelText("Prompt"), {
        target: { value: "Open the newer release" },
      });
      await waitFor(() => expect(newerSubmit).toBeEnabled());

      await act(async () => {
        if (outcome === "success") pending.resolve({ canonicalUrl, number: 42 });
        else if (outcome === "rejected")
          pending.reject(
            Object.assign(new Error("Repository unavailable"), { creationRejected: true }),
          );
        else pending.reject(new TypeError("Failed to fetch"));
      });
      expect(nextDialog).toBeVisible();
      expect(newerSubmit).toBeEnabled();
      expect(mocked.push).not.toHaveBeenCalled();
      expect(mocked.replace).toHaveBeenCalledTimes(1);
      const resultTitle = "Check your session request";
      // The earlier result is queued until the dialog closes.
      expect(screen.queryByText(resultTitle)).toBeNull();

      fireEvent.keyDown(nextDialog, { key: "Escape" });
      expect(mocked.replace).toHaveBeenLastCalledWith(nextOrigin, { scroll: true });
      expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
      if (outcome === "success") {
        expect(screen.queryByText("Session #42 created.")).toBeNull();
        expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
        expect(mocked.push).not.toHaveBeenCalled();
        return;
      }
      expect(await screen.findByText(resultTitle)).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: "Open draft" }));
      expect(mocked.push).toHaveBeenCalledExactlyOnceWith(`${sessions}?${originalQuery}`);
      mocked.searchParams = originalQuery;
      view.rerender(shellElement(header));
      const recovered = await screen.findByRole("dialog", { name: "New session" });
      expect(await within(recovered).findByText(releaseWorkflow.label)).toBeVisible();
      expect(within(recovered).getByLabelText("Prompt")).toHaveValue(original.promptMd);
      if (outcome === "unconfirmed") {
        const retry = within(recovered).getByRole("button", { name: "Retry original request" });
        await waitFor(() => expect(retry).toBeEnabled());
        clientMocks.createSessionFromClient.mockResolvedValueOnce({ canonicalUrl, number: 42 });
        await act(async () => fireEvent.click(retry));
        expect(clientMocks.createSessionFromClient).toHaveBeenNthCalledWith(2, original);
      }
    },
  );

  it("renders the theme toggle with a hydration-safe accessible label", () => {
    const html = renderShell();

    expect(html).toContain('aria-label="Toggle color theme"');
    expect(html).not.toContain('title="Theme: System"');
  });

  it("names the current theme setting without a contradictory pressed state", () => {
    document.documentElement.dataset.theme = "light";
    mountShell();
    const button = screen.getByRole("button", { name: "Theme: System" });
    expect(button).not.toHaveAttribute("aria-pressed");
    fireEvent.click(button);
    expect(button).toHaveAccessibleName("Theme: Dark");
    expect(button).not.toHaveAttribute("aria-pressed");
    expect(window.localStorage.getItem("wallie-theme")).toBe("dark");

    fireEvent.click(button);
    expect(button).toHaveAccessibleName("Theme: Light");
    expect(button).not.toHaveAttribute("aria-pressed");
    expect(window.localStorage.getItem("wallie-theme")).toBe("light");

    fireEvent.click(button);
    expect(button).toHaveAccessibleName("Theme: System");
    expect(window.localStorage.getItem("wallie-theme")).toBe("system");
  });

  it("keeps workspace identity in the top bar", () => {
    const html = renderShell();

    // The bar names the workspace, not the product; "Wallie" appears only as the bot's nav entry.
    expect(html.slice(0, html.indexOf("</header>"))).not.toContain("Wallie");
    expect(html).toContain("Acme Corp");
    expect(html).toContain("data-shell-rail");
    expect(html).toContain(">A<");
    expect(html).not.toContain('title="Acme Corp"');
  });

  it("renders an account menu exposing the signed-in email and sign-out", () => {
    const html = renderShell();

    expect(html).toContain('aria-label="Account: owner@example.com"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("renders the signed-in user's profile photo in the account trigger", () => {
    const html = renderShell({
      viewerAvatarUrl: "https://cdn.example.com/owner.png",
    });

    expect(html).toContain('src="https://cdn.example.com/owner.png"');
    expect(html).toContain('aria-label="Account: owner@example.com"');
  });

  it("exposes a named workspace drawer alongside desktop navigation", () => {
    const html = renderShell();

    expect(html).toContain('aria-label="Workspace navigation"');
    expect(html).toContain('aria-label="Workspace navigation: Sessions"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("data-shell-header");
    expect(html).toContain(">Sessions</");
    expect(html).not.toContain(">Pipeline</");
    expect(html).not.toContain(">Overview</");
    expect(html).toContain('href="/w/acme-corp?factory=factory-1"');
    expect(html).not.toContain('href="/w/acme-corp/runs"');
    expect(html).toContain('href="/w/acme-corp/settings"');
    expect(html).not.toContain("Factory definition");
  });

  it.each([
    ["/w/acme-corp", "Sessions"],
    ["/w/acme-corp/sessions", "Sessions"],
    ["/w/acme-corp/inbox", "Inbox"],
    ["/w/acme-corp/wallie", "Wallie"],
    ["/w/acme-corp/analytics", "Analytics"],
    ["/w/acme-corp/settings/profile", "Settings"],
    ["/w/acme-corp/runs", "Analytics"],
    ["/w/acme-corp/runs/run-id", "Analytics"],
  ])("names the drawer trigger after the current destination at %s", (pathname, label) => {
    mocked.pathname = pathname;

    const html = renderShell();

    expect(html).toContain(`aria-label="Workspace navigation: ${label}"`);
    expect(html).toContain('aria-current="page"');
  });

  it("keeps the main content in the document scroll", () => {
    const html = renderShell();

    expect(html).toContain('id="main-content"');
    expect(html).toContain("Page body");
    expect(html.match(/<main[^>]*>/u)?.[0]).not.toContain("overflow-y-auto");
  });

  it.each([true, false])(
    "addresses the selected factory on Workflows without falling back (%s)",
    async (manageable) => {
      const selectedFactory = manageable ? creationFactory.id : "other-factory";
      mocked.pathname = "/w/acme-corp/agents";
      mocked.searchParams = new URLSearchParams({ factory: selectedFactory });
      mountShell();
      const row = within(await screen.findByRole("navigation", { name: "Factory views" }));
      expect(row.getByRole("link", { name: "Workflows" })).toHaveAttribute(
        "href",
        `/w/acme-corp/workflows?factory=${selectedFactory}`,
      );
    },
  );

  it("shows the Runtime & Releases entry within Factory only when authorized and keeps API docs in the sidebar footer", async () => {
    mocked.pathname = "/w/acme-corp/agents";
    mocked.searchParams = new URLSearchParams("factory=factory-1");
    const view = mountShell({ canManageFactoryDefinition: true });
    const nav = within(screen.getByRole("navigation", { name: "Workspace navigation" }));
    const row = within(await screen.findByRole("navigation", { name: "Factory views" }));
    expect(nav.getByRole("link", { name: "Factory" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Settings" })).not.toHaveAttribute("aria-current");
    expect(row.getByRole("link", { name: "Runtime & Releases" })).toHaveAttribute(
      "href",
      "/w/acme-corp/definition?factory=factory-1",
    );
    expect(row.queryByRole("link", { name: /API docs/ })).toBeNull();
    const apiDocsLink = screen.getByRole("link", { name: "API docs (opens in a new tab)" });
    expect(apiDocsLink).toHaveAttribute("href", "/docs");
    expect(apiDocsLink).not.toHaveTextContent("↗");
    expect(apiDocsLink.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2);
    view.rerender(shellElement({ canManageFactoryDefinition: false }));
    expect(row.queryByRole("link", { name: "Runtime & Releases" })).toBeNull();
  });

  it("lists Factory pages in the rail's Factory group instead of a second column", async () => {
    mocked.pathname = "/w/acme-corp/agents";
    mocked.searchParams = new URLSearchParams("factory=factory-1");
    mountShell({ canManageFactoryDefinition: true });
    const rail = document.querySelector<HTMLElement>("[data-shell-rail]");
    const views = screen.getByRole("navigation", { name: "Factory views" });
    expect(rail).toContainElement(views);
    // Its width comes from the stylesheet's resizable variable, not a fixed class.
    expect(rail).not.toHaveClass("w-66");
    // Loaded after hydration, outside the shell's first-load JavaScript.
    expect(
      await within(rail!).findByRole("separator", { name: "Resize sidebar" }),
    ).toBeInTheDocument();
    // The pages show because Factory is open: the rail has no disclosure buttons.
    expect(within(rail!).queryByRole("button", { name: "Factory pages" })).toBeNull();
    expect(within(rail!).queryByRole("navigation", { name: "Analytics views" })).toBeNull();
    expect(within(views).getByRole("link", { name: "Agents" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // Below the rail's breakpoint the same pages are a picker above the page.
    const picker = await waitFor(() => {
      const element = document.querySelector("[data-workspace-subnav]");
      expect(element).not.toBeNull();
      return element;
    });
    expect(picker).toHaveClass("lg:hidden");
    expect(picker).not.toHaveClass("md:w-46");
    expect(screen.getByRole("main")).toContainElement(picker as HTMLElement);
  });

  it("keeps scope on aggregate links and preserves workspace Settings URLs", () => {
    mocked.searchParams = new URLSearchParams("factory=all");
    mountShell();
    const nav = within(screen.getByRole("navigation", { name: "Workspace navigation" }));
    for (const [name, href] of [
      ["Sessions", "/w/acme-corp?factory=all"],
      ["Inbox", "/w/acme-corp/inbox?factory=all"],
      ["Wallie", "/w/acme-corp/wallie"],
      ["Settings", "/w/acme-corp/settings"],
      ["Analytics", "/w/acme-corp/analytics?factory=all"],
    ])
      expect(nav.getByRole("link", { name })).toHaveAttribute("href", href);
  });

  it.each([
    ["inbox", "Inbox", "", "analytics"],
    ["inbox", "Inbox", "factory=all", "analytics"],
    ["runs", "Analytics", "factory=all", "runs"],
  ])(
    "keeps the effective aggregate scope from %s in rail and drawer",
    async (path, label, search, insights) => {
      mocked.pathname = `/w/acme-corp/${path}`;
      mocked.searchParams = new URLSearchParams(search);
      mountShell();

      expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
        "href",
        "/w/acme-corp/sessions?factory=all",
      );
      fireEvent.click(screen.getByRole("button", { name: `Workspace navigation: ${label}` }));
      const drawer = await screen.findByRole("dialog", { name: "Workspace pages" });
      expect(await within(drawer).findByRole("link", { name: "Sessions" })).toHaveAttribute(
        "href",
        "/w/acme-corp/sessions?factory=all",
      );
      // The retired workspace Overview page is never linked; the only
      // "Overview" left in the drawer is the Analytics overview tab.
      for (const overview of within(drawer).queryAllByRole("link", { name: "Overview" }))
        expect(overview).toHaveAttribute("href", `/w/acme-corp/analytics?factory=all`);
      expect(within(drawer).getByRole("link", { name: "Analytics" })).toHaveAttribute(
        "href",
        `/w/acme-corp/${insights}?factory=all`,
      );
    },
  );

  it("sticks the Sessions nav to Board after visiting Board, across destinations", async () => {
    mocked.pathname = "/w/acme-corp";
    mocked.searchParams = new URLSearchParams("factory=all");
    const view = mountShell();
    await waitFor(() =>
      expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("board"),
    );

    mocked.pathname = "/w/acme-corp/inbox";
    view.rerender(shellElement());
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp?factory=all",
    );

    mocked.pathname = "/w/acme-corp/analytics";
    view.rerender(shellElement());
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp?factory=all",
    );

    mocked.pathname = "/w/acme-corp/factory";
    view.rerender(shellElement());
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp?factory=all",
    );

    mocked.pathname = "/w/acme-corp/settings";
    mocked.searchParams = new URLSearchParams();
    view.rerender(shellElement());
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp?factory=all",
    );
  });

  it("sticks the Sessions nav to List after visiting List", async () => {
    mocked.pathname = "/w/acme-corp/sessions";
    mocked.searchParams = new URLSearchParams("factory=all");
    const view = mountShell();
    await waitFor(() =>
      expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("list"),
    );

    mocked.pathname = "/w/acme-corp/inbox";
    view.rerender(shellElement());
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp/sessions?factory=all",
    );
  });

  it("does not overwrite a stored Board preference from a detail or create launch URL", async () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
    mocked.pathname = "/w/acme-corp/sessions/42";
    mocked.searchParams = new URLSearchParams();
    const view = render(shellElement({}, "Detail", { resourceFactoryId: creationFactory.id }));
    await waitFor(() =>
      expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("board"),
    );
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp?factory=factory-1",
    );

    mocked.pathname = "/w/acme-corp/sessions";
    mocked.searchParams = new URLSearchParams({ factory: creationFactory.id, create: "1" });
    view.rerender(shellElement());
    await waitFor(() =>
      expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("board"),
    );
  });

  it("lists the current destination's pages in the drawer under their headings, with no expand buttons", async () => {
    mocked.pathname = "/w/acme-corp/agents";
    mocked.searchParams = new URLSearchParams("factory=factory-1");
    mountShell({ canManageFactoryDefinition: true });
    fireEvent.click(screen.getByRole("button", { name: "Workspace navigation: Factory" }));
    const drawer = within(await screen.findByRole("dialog", { name: "Workspace pages" }));

    expect(await drawer.findByText("Acme Corp")).toBeInTheDocument();
    const navigation = within(drawer.getByRole("navigation", { name: "Workspace navigation" }));
    // Only the dialog's own close control is a button: destinations and headings are not toggles.
    expect(navigation.queryAllByRole("button")).toEqual([]);
    const views = within(navigation.getByRole("list", { name: "Factory views" }));
    expect(views.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Overview",
      "Workflows",
      "Automations",
      "Connectors",
      "Agents",
      "Context",
      "Memory",
      "Scorers",
      "Runtime & Releases",
      "Policies",
      "Access",
    ]);
    expect(views.getByRole("group", { name: "Building blocks" })).toContainElement(
      views.getByRole("link", { name: "Agents" }),
    );
    expect(views.getByRole("link", { name: "Agents" })).toHaveAttribute("aria-current", "page");
    expect(views.getByRole("link", { name: "Agents" })).toHaveAttribute(
      "href",
      "/w/acme-corp/agents?factory=factory-1",
    );
    expect(views.getByRole("link", { name: "Access" })).toHaveAttribute(
      "href",
      "/w/acme-corp/governance?factory=factory-1",
    );

    // Other destinations are one row: their pages are reached from inside them.
    expect(navigation.queryByRole("list", { name: "Analytics views" })).toBeNull();
    expect(drawer.queryByRole("link", { name: "Runs" })).toBeNull();
    expect(drawer.getByRole("link", { name: "Analytics" })).toHaveAttribute(
      "href",
      "/w/acme-corp/analytics?factory=factory-1",
    );

    // Settings is one personal page, so the drawer links to it directly.
    expect(drawer.queryByRole("button", { name: "Settings pages" })).toBeNull();
    expect(drawer.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/w/acme-corp/settings",
    );
    fireEvent.click(drawer.getByRole("link", { name: "Settings" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Workspace pages" })).toBeNull(),
    );
  });

  it("marks Settings current in the drawer without listing Settings pages", async () => {
    mocked.pathname = "/w/acme-corp/settings";
    mocked.searchParams = new URLSearchParams("category=advanced");
    mountShell();
    fireEvent.click(screen.getByRole("button", { name: "Workspace navigation: Settings" }));
    const drawer = within(await screen.findByRole("dialog", { name: "Workspace pages" }));
    expect(await drawer.findByRole("link", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(drawer.queryByRole("button", { name: "Settings pages" })).toBeNull();
    expect(drawer.queryByRole("link", { name: "Usage & retention" })).toBeNull();
  });

  it("uses the remembered Board target in the mobile drawer", async () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
    mocked.pathname = "/w/acme-corp/inbox";
    mocked.searchParams = new URLSearchParams("factory=all");
    mountShell();
    fireEvent.click(screen.getByRole("button", { name: "Workspace navigation: Inbox" }));
    const drawer = await screen.findByRole("dialog", { name: "Workspace pages" });
    expect(await within(drawer).findByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp?factory=all",
    );
  });

  it("updates the Sessions link in place on a cross-tab storage event", async () => {
    mocked.pathname = "/w/acme-corp/inbox";
    mocked.searchParams = new URLSearchParams("factory=all");
    mountShell();
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme-corp/sessions?factory=all",
    );

    act(() => {
      window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SESSIONS_VIEW_STORAGE_KEY,
          newValue: "board",
        }),
      );
    });

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
        "href",
        "/w/acme-corp?factory=all",
      ),
    );
  });

  it("lists Analytics views under Analytics in the rail, with no tab row, on detail pages", async () => {
    mocked.pathname = "/w/acme-corp/failure-groups/cohort-1";
    mocked.searchParams = new URLSearchParams();
    render(shellElement({}, "Page body", { resourceFactoryId: creationFactory.id }));
    const main = screen.getByRole("main");
    const rail = document.querySelector<HTMLElement>("[data-shell-rail]");
    const views = within(rail!).getByRole("navigation", { name: "Analytics views" });
    expect(within(main).queryByRole("navigation", { name: "Analytics views" })).toBeNull();
    expect(within(rail!).queryByRole("button", { name: "Analytics pages" })).toBeNull();
    expect(within(rail!).queryByRole("navigation", { name: "Factory views" })).toBeNull();
    // Below the rail's breakpoint the same views are a picker above the page.
    const picker = await waitFor(() => {
      const element = main.querySelector("[data-workspace-subnav]");
      expect(element).not.toBeNull();
      return element;
    });
    expect(picker).toHaveClass("lg:hidden");
    expect(
      within(views)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Overview", `/w/acme-corp/analytics?factory=${creationFactory.id}`],
      ["Failure groups", `/w/acme-corp/failure-groups?factory=${creationFactory.id}`],
      ["Improvements", `/w/acme-corp/improvements?factory=${creationFactory.id}`],
      ["Benchmarks", `/w/acme-corp/benchmarks?factory=${creationFactory.id}`],
      ["Runs", `/w/acme-corp/runs?factory=${creationFactory.id}`],
    ]);
    expect(Array.from(views.querySelectorAll('[aria-current="page"]'))).toEqual([
      within(views).getByRole("link", { name: "Failure groups" }),
    ]);
    // Failure groups and Improvements are views of their own: no second level of navigation.
    expect(screen.queryByRole("navigation", { name: "Analytics sections" })).toBeNull();
    expect(main).toHaveTextContent("Page body");
  });

  it.each([
    ["analytics", "Overview"],
    ["improvements", "Improvements"],
    ["benchmarks", "Benchmarks"],
    ["runs", "Runs"],
  ])("marks /%s as the one current Analytics view", async (path, label) => {
    mocked.pathname = `/w/acme-corp/${path}`;
    mocked.searchParams = new URLSearchParams("factory=factory-1");
    mountShell();
    const views = await screen.findByRole("navigation", { name: "Analytics views" });
    expect(Array.from(views.querySelectorAll('[aria-current="page"]'))).toEqual([
      within(views).getByRole("link", { name: label }),
    ]);
  });

  it("keeps the desktop sidebar always expanded without a collapse control", () => {
    window.localStorage.setItem("wallie-sidebar:v1", "collapsed");
    mountShell();

    expect(screen.queryByRole("button", { name: "Collapse sidebar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand sidebar" })).toBeNull();
    expect(document.querySelector("[data-shell-rail]")).not.toHaveAttribute("data-collapsed");
    expect(screen.getByRole("link", { name: "Analytics" })).toBeVisible();
  });

  it("prefetches desktop navigation links on mouse/pen hover or focus and skips touch pointers", () => {
    mocked.pathname = "/w/acme-corp/analytics";
    mountShell();

    const sessionsLink = screen.getByRole("link", { name: "Sessions" });
    expect(sessionsLink.getAttribute("href")).toBe("/w/acme-corp/sessions?factory=all");

    fireEvent.pointerEnter(sessionsLink, { pointerType: "touch" });
    expect(mocked.prefetch).not.toHaveBeenCalled();

    fireEvent.pointerEnter(sessionsLink, { pointerType: "mouse" });
    expect(mocked.prefetch).toHaveBeenCalledTimes(1);
    expect(mocked.prefetch).toHaveBeenCalledWith("/w/acme-corp/sessions?factory=all", {
      kind: PrefetchKind.FULL,
    });

    fireEvent.focus(sessionsLink);
    expect(mocked.prefetch).toHaveBeenCalledTimes(1);

    const settingsLink = screen.getByRole("link", { name: "Settings" });
    expect(settingsLink.getAttribute("href")).toBe("/w/acme-corp/settings");

    fireEvent.focus(settingsLink);
    expect(mocked.prefetch).toHaveBeenCalledTimes(2);
    expect(mocked.prefetch).toHaveBeenNthCalledWith(2, "/w/acme-corp/settings", {
      kind: PrefetchKind.FULL,
    });

    fireEvent.pointerEnter(settingsLink, { pointerType: "pen" });
    expect(mocked.prefetch).toHaveBeenCalledTimes(2);
  });

  it("prefetches drawer links on mouse hover or focus and skips touch pointers", async () => {
    mocked.pathname = "/w/acme-corp/analytics";
    mountShell();

    const drawerTrigger = screen.getByRole("button", { name: "Workspace navigation: Analytics" });
    fireEvent.click(drawerTrigger);

    const drawer = await screen.findByRole("dialog", { name: "Workspace pages" });
    const compactSessionsLink = await within(drawer).findByRole("link", { name: "Sessions" });
    expect(compactSessionsLink.getAttribute("href")).toBe("/w/acme-corp/sessions?factory=all");

    fireEvent.pointerEnter(compactSessionsLink, { pointerType: "touch" });
    expect(mocked.prefetch).not.toHaveBeenCalled();

    fireEvent.pointerEnter(compactSessionsLink, { pointerType: "mouse" });
    expect(mocked.prefetch).toHaveBeenCalledTimes(1);
    expect(mocked.prefetch).toHaveBeenCalledWith("/w/acme-corp/sessions?factory=all", {
      kind: PrefetchKind.FULL,
    });

    fireEvent.focus(compactSessionsLink);
    expect(mocked.prefetch).toHaveBeenCalledTimes(1);
  });

  it("switches by name without carrying the old scope, while the current Pipeline link keeps it", async () => {
    mocked.pathname = "/w/acme-corp/runs";
    mocked.searchParams = new URLSearchParams("factory=all");
    mountShell({
      workspaceOptions: [
        { name: "Acme Corp", slug: "acme-corp" },
        { name: "Acme Corp", slug: "another-acme" },
        { name: "Tailspin Toys", slug: "tailspin" },
      ],
    });
    const trigger = screen.getByRole("button", { name: "Switch workspace: Acme Corp" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "Switch workspace" });
    expect(within(menu).getByText("Workspaces")).toHaveClass("max-sm:hidden");
    // Below `sm` the switcher docks as a bottom sheet titled by its label.
    expect(menu).toHaveClass("ui-menu-sheet");
    expect(menu.querySelector(".ui-popup-sheet-title")).toHaveTextContent("Switch workspace");
    const current = within(menu).getByRole("menuitem", {
      name: "Acme Corp acme-corp · Current workspace",
    });
    expect(current).toHaveAttribute("href", "/w/acme-corp?factory=all");
    expect(current).toHaveAttribute("aria-current", "true");
    expect(within(current).getByText("acme-corp")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Acme Corp another-acme" })).toHaveAttribute(
      "href",
      "/w/another-acme",
    );
    const tailspin = within(menu).getByRole("menuitem", { name: "Tailspin Toys" });
    expect(tailspin).toHaveAttribute("href", "/w/tailspin");
    fireEvent.keyDown(menu, { key: "t" });
    fireEvent.keyDown(menu, { key: "a" });
    await waitFor(() => expect(tailspin).toHaveFocus());
    fireEvent.keyDown(tailspin, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("focuses Try again after a failed load and retries without closing", async () => {
    const firstLoad = Promise.withResolvers();
    const load = vi
      .fn()
      .mockReturnValueOnce(firstLoad.promise)
      .mockImplementationOnce(() => new Promise(() => undefined));
    const onClose = vi.fn();
    render(
      createElement(
        OverlayProvider,
        null,
        createElement(CreateSessionDialogRequest, { load, onClose }),
      ),
    );
    const dialog = screen.getByRole("dialog", { name: /^New session$/ });
    expect(within(dialog).getByRole("status")).toHaveTextContent("Loading session form");
    await act(async () => firstLoad.reject(new Error("chunk unavailable")));
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    expect(dialog).toHaveAccessibleName("New session");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Couldn’t load the session form");
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Loading session form");
    expect(dialog).toHaveAccessibleName("New session");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("shell page title helpers", () => {
  it("marks the board root, list, and detail under one Sessions item", () => {
    for (const suffix of ["", "/sessions", "/sessions/42"]) {
      expect(matchWorkspaceLocation(`/w/acme-corp${suffix}`, "acme-corp")?.destination).toBe(
        "sessions",
      );
    }
    for (const suffix of ["/analytics", "/runs/run-id"]) {
      expect(matchWorkspaceLocation(`/w/acme-corp${suffix}`, "acme-corp")?.destination).not.toBe(
        "sessions",
      );
    }
  });
});

describe("shellNavLinkPrefetch", () => {
  it("prefetches every destination's loading state and only light pages in full", () => {
    // `undefined` is the default prefetch, which loads the route down to its
    // loading.tsx; `false` would make Inbox and Insights wait on the server.
    for (const id of ["bots", "inbox", "sessions", "insights", "factory", "settings"] as const) {
      expect(shellNavLinkPrefetch(id, false)).toBeUndefined();
    }
    expect(shellNavLinkPrefetch("sessions", true)).toBe(true);
    expect(shellNavLinkPrefetch("inbox", true)).toBeUndefined();
    expect(shellNavLinkPrefetch("insights", true)).toBeUndefined();
    expect(shellNavFullPrefetch("inbox")).toBe(false);
    expect(shellNavFullPrefetch("insights")).toBe(false);
    // Opening Wallie provisions the viewer's bot, so it waits for a click.
    expect(shellNavLinkPrefetch("bots", true)).toBeUndefined();
    expect(shellNavFullPrefetch("bots")).toBe(false);
    expect(shellNavFullPrefetch("factory")).toBe(true);
  });
});

describe("prefetchShellNavHrefOnIntent", () => {
  it("prefetches a different workspace route with PrefetchKind.FULL on first intent", () => {
    const prefetch = vi.fn();
    const prefetchedKeys = new Set<string>();

    const triggered = prefetchShellNavHrefOnIntent(
      { prefetch },
      prefetchedKeys,
      "/w/acme-corp",
      "/w/acme-corp/sessions",
    );

    expect(triggered).toBe(true);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith("/w/acme-corp/sessions", {
      kind: PrefetchKind.FULL,
    });
    expect(prefetchedKeys.has("/w/acme-corp->/w/acme-corp/sessions")).toBe(true);
  });

  it("deduplicates repeated hover or focus intent for the same pathname and targetHref", () => {
    const prefetch = vi.fn();
    const prefetchedKeys = new Set<string>();

    expect(
      prefetchShellNavHrefOnIntent(
        { prefetch },
        prefetchedKeys,
        "/w/acme-corp",
        "/w/acme-corp/settings",
      ),
    ).toBe(true);
    expect(
      prefetchShellNavHrefOnIntent(
        { prefetch },
        prefetchedKeys,
        "/w/acme-corp",
        "/w/acme-corp/settings",
      ),
    ).toBe(false);

    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("skips prefetching when targetHref matches currentPathname", () => {
    const prefetch = vi.fn();
    const prefetchedKeys = new Set<string>();

    const triggered = prefetchShellNavHrefOnIntent(
      { prefetch },
      prefetchedKeys,
      "/w/acme-corp",
      "/w/acme-corp",
    );

    expect(triggered).toBe(false);
    expect(prefetch).not.toHaveBeenCalled();
    expect(prefetchedKeys.size).toBe(0);
  });

  it("re-prefetches the target route after currentPathname changes", () => {
    const prefetch = vi.fn();
    const prefetchedKeys = new Set<string>();

    expect(
      prefetchShellNavHrefOnIntent(
        { prefetch },
        prefetchedKeys,
        "/w/acme-corp",
        "/w/acme-corp/sessions",
      ),
    ).toBe(true);
    expect(
      prefetchShellNavHrefOnIntent(
        { prefetch },
        prefetchedKeys,
        "/w/acme-corp/settings",
        "/w/acme-corp/sessions",
      ),
    ).toBe(true);

    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(prefetch).toHaveBeenNthCalledWith(1, "/w/acme-corp/sessions", {
      kind: PrefetchKind.FULL,
    });
    expect(prefetch).toHaveBeenNthCalledWith(2, "/w/acme-corp/sessions", {
      kind: PrefetchKind.FULL,
    });
  });
});

describe("create-session dialog loading", () => {
  it("waits for the client overlay root before rendering portal content", () => {
    const html = renderToStaticMarkup(createElement(CreateSessionDialogLoading));

    expect(html).toBe("");
  });

  it("loads the chunk once but asks for session options on every intent", async () => {
    const state: CreateSessionDialogPreloadState = { module: null };
    const preloadSessionRepositories = vi.fn(async ({ factoryId }: { factoryId: string }) => ({
      defaultGithubRepositoryId: null,
      factoryId,
      linearIssueLinking: true,
      pipelineId: null,
      repositoryOptions: [],
      stageOptions: [],
    }));
    const load = vi.fn(async () => ({ preloadSessionRepositories }));
    const input = { userId: "user-1", workspaceId: "workspace-1", factoryId: "factory-1" };

    preloadCreateSessionDialog(input, { load, state });
    preloadCreateSessionDialog(input, { load, state });

    expect(load).toHaveBeenCalledTimes(1);
    // The repository cache dedupes in-flight reads and skips fresh data, so each
    // intent may ask again; that is what revalidates options after the TTL.
    await vi.waitFor(() => expect(preloadSessionRepositories).toHaveBeenCalledTimes(2));
    expect(preloadSessionRepositories).toHaveBeenCalledWith(input);
  });

  it("retries the chunk after a failed import and ignores failed option reads", async () => {
    const state: CreateSessionDialogPreloadState = { module: null };
    const preloadSessionRepositories = vi.fn(async () => {
      throw new Error("repositories failed");
    });
    const load = vi
      .fn<() => Promise<{ preloadSessionRepositories: typeof preloadSessionRepositories }>>()
      .mockRejectedValueOnce(new Error("chunk failed"))
      .mockResolvedValue({ preloadSessionRepositories });
    const input = { userId: "user-1", workspaceId: "workspace-1", factoryId: "factory-1" };

    preloadCreateSessionDialog(input, { load, state });
    await vi.waitFor(() => expect(state.module).toBeNull());

    preloadCreateSessionDialog(input, { load, state });

    expect(load).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(preloadSessionRepositories).toHaveBeenCalledOnce());
  });

  it("passes account, workspace and factory through and only loads the chunk without a factory", async () => {
    const state: CreateSessionDialogPreloadState = { module: null };
    const preloadSessionRepositories = vi.fn(async ({ factoryId }: { factoryId: string }) => ({
      defaultGithubRepositoryId: null,
      factoryId,
      linearIssueLinking: true,
      pipelineId: null,
      repositoryOptions: [],
      stageOptions: [],
    }));
    const load = vi.fn(async () => ({ preloadSessionRepositories }));

    const input = { userId: "user-1", workspaceId: "workspace-1", factoryId: "factory-1" };
    preloadCreateSessionDialog({ ...input, factoryId: undefined }, { load, state });
    preloadCreateSessionDialog(input, { load, state });
    preloadCreateSessionDialog({ ...input, workspaceId: "workspace-2" }, { load, state });
    preloadCreateSessionDialog({ ...input, userId: "user-2" }, { load, state });

    expect(load).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(preloadSessionRepositories).toHaveBeenCalledTimes(3));
    expect(preloadSessionRepositories.mock.calls.map(([call]) => call)).toEqual([
      input,
      { ...input, workspaceId: "workspace-2" },
      { ...input, userId: "user-2" },
    ]);
  });
});

describe("ShellHeader keyboard shortcuts", () => {
  beforeAll(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        addEventListener: vi.fn(),
        matches: false,
        media: query,
        removeEventListener: vi.fn(),
      })),
    });

    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    mocked.pathname = "/w/acme-corp";
    mocked.prefetch.mockClear();
    mocked.push.mockClear();
    mocked.replace.mockClear();
    mocked.searchParams = new URLSearchParams();
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themePreference;
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("navigates with G chords and opens New session on C", async () => {
    mountShell();
    await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "i" });
    expect(mocked.push).toHaveBeenCalledWith("/w/acme-corp/inbox?factory=factory-1");

    // G W opens the first bot in the sidebar, the default Wallie; G B stays the Sessions Board.
    mocked.push.mockClear();
    fireEvent.keyDown(document.body, { key: "g" });
    const chord = await waitFor(() => {
      const indicator = document.querySelector<HTMLElement>("[data-shortcut-chord-indicator]");
      expect(indicator).not.toBeNull();
      return indicator!;
    });
    expect(within(chord).getByText("Wallie")).toBeVisible();
    const wallieHint = within(chord).getByText("Wallie").parentElement!;
    expect(within(wallieHint).getByText("Shortcut: G then W")).toBeInTheDocument();
    const workspaceHint = within(chord).getByText("Workspace").parentElement!;
    expect(within(workspaceHint).getByText("Shortcut: G then O")).toBeInTheDocument();
    expect(within(chord).getByText("Shortcut: G then B")).toBeInTheDocument();
    // The matcher runs the first match, so a repeated chord would make the later one unreachable.
    const chords = within(chord)
      .getAllByText(/^Shortcut: /)
      .map((hint) => hint.textContent);
    expect(new Set(chords).size).toBe(chords.length);
    fireEvent.keyDown(document.body, { key: "w" });
    expect(mocked.push).toHaveBeenCalledWith("/w/acme-corp/wallie");

    mocked.push.mockClear();
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "o" });
    expect(mocked.push).toHaveBeenCalledWith("/w/acme-corp/workspace");

    mocked.push.mockClear();
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "t" });
    expect(mocked.push).not.toHaveBeenCalled();

    mocked.push.mockClear();
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "b" });
    expect(mocked.push).toHaveBeenCalledWith("/w/acme-corp?factory=factory-1");

    mocked.push.mockClear();
    fireEvent.keyDown(document.body, { key: "c" });
    expect(await screen.findByRole("dialog", { name: "New session" })).toBeVisible();
  });

  it("keeps C from opening New session while workspace setup is incomplete", async () => {
    mountShell({ onboarding: { currentStep: "repository", status: "in_progress" } });
    await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    fireEvent.keyDown(document.body, { key: "c" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
  });

  it("opens the Keyboard shortcuts dialog with ?", async () => {
    mountShell();
    await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    fireEvent.keyDown(document.body, { key: "?" });
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("New session")).toBeVisible();
    expect(within(dialog).getByText("Inbox")).toBeVisible();
    // The first bot's chord is listed with the other destinations.
    const wallie = within(dialog).getByText("Wallie").closest("div")!;
    expect(within(wallie).getByText("G then W")).toBeInTheDocument();
    const workspace = within(dialog).getByText("Workspace").closest("div")!;
    expect(within(workspace).getByText("G then O")).toBeInTheDocument();
    const toggle = within(dialog).getByRole("checkbox");
    await waitFor(() => expect(toggle).toHaveFocus());

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "?" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull(),
    );
  });

  it("restores focus to the element that opened the shortcuts dialog", async () => {
    mountShell();
    await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    const trigger = screen.getByRole("button", { name: "Shortcuts" });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).getByRole("button", {
        name: "Close",
      }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull(),
    );
    expect(trigger).toHaveFocus();
  });

  it("does not fire shortcuts while typing", async () => {
    mountShell();
    await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();

    fireEvent.keyDown(input, { key: "g" });
    fireEvent.keyDown(input, { key: "i" });

    expect(mocked.push).not.toHaveBeenCalled();
    input.remove();
  });

  it("routes shortcut navigation through the registered unsaved-edit guard", async () => {
    mountShell();
    await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    const pending: { run: (() => void) | null } = { run: null };
    const unregister = registerWorkspaceNavigationGuard((navigate) => {
      pending.run = navigate;
    });
    try {
      fireEvent.keyDown(document.body, { key: "g" });
      fireEvent.keyDown(document.body, { key: "i" });

      expect(mocked.push).not.toHaveBeenCalled();
      expect(pending.run).not.toBeNull();
      act(() => {
        pending.run?.();
      });
      expect(mocked.push).toHaveBeenCalledWith("/w/acme-corp/inbox?factory=factory-1");
    } finally {
      unregister();
    }
  });

  it("hides single-key shortcut hints when single-key shortcuts are disabled", async () => {
    mountShell();
    const inbox = await screen.findByRole("link", { name: "Inbox" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    const newSession = screen.getByRole("button", { name: "New session" });
    expect(newSession).toHaveAttribute("aria-keyshortcuts", "c");
    expect(inbox).toHaveAttribute("aria-description", "Shortcut: G then I");

    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull(),
    );

    expect(newSession).not.toHaveAttribute("aria-keyshortcuts");
    expect(within(newSession).queryByText("C")).toBeNull();
    expect(inbox).not.toHaveAttribute("aria-description");
  });
});

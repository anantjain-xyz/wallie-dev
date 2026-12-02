// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { workspaceContextPath } from "@/lib/routes";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { ContextRegistration } from "./content-actions";
import { ContextPageView } from "./context-page-view";
import { ContextSourcesSection } from "./context-sources-section";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const id = (n: number) => `57800000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [workspaceId, factoryId, sourceId, currentRevisionId, historicalId, grantId, repositoryId] = [
  1, 2, 3, 4, 5, 6, 7,
].map(id);
const instant = "2032-01-02T12:00:00.000Z";
const scope = {
  workspaceId,
  workspaceSlug: "atlas",
  isOperator: true,
  factory: { id: factoryId, name: "Design", isDefault: true, status: "active" as const },
};
const source = {
  id: sourceId,
  file_path: "docs/design.md",
  repository_id: repositoryId,
  github_installation_id: id(8),
  upstream_repository_id: 21,
  grant_id: grantId,
  grant_version: 3,
  current_revision_id: currentRevisionId as string | null,
  status: "synced",
  last_successful_sync_at: instant as string | null,
  last_sync_attempt_at: instant,
};
const revision = {
  id: historicalId,
  source_id: sourceId,
  upstream_revision: "a".repeat(40),
  upstream_updated_at: instant,
  media_type: "text/markdown",
  content_bytes: 128,
  content_sha256: "b".repeat(64),
  created_at: instant,
  content_purged_at: null as string | null,
};
const grant = { principalName: "Docs reader", expiresAt: instant, published: true };
const registrationOption = {
  grant_id: grantId,
  grant_version: 3,
  repository_id: repositoryId,
  repository_full_name: "atlas/design",
  grant,
};
const detail = {
  source,
  revision,
  sourceGrant: grant,
  repositoryNames: { [sourceId]: "atlas/design" },
  history: [revision],
  access: { [sourceId]: "available" },
  publishedDocuments: [{ sourceId, revisionId: currentRevisionId }],
  releaseNumber: 4 as number | null,
  pinnedRevision: null as typeof revision | null,
  items: [],
  options: [],
  optionsUnavailable: false,
  nextSource: undefined,
  nextRevision: undefined,
  nextOption: undefined,
};
const query = { source: sourceId, revision: historicalId };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Context source workflow", () => {
  it("proposes the selected historical revision with the exact editor contract, without requesting a write", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<ContextPageView scope={scope} data={detail} query={query} />);
    expect(screen.getByText(/open Frozen inputs on that run/i)).toBeInTheDocument();
    expect(
      screen.getByText("Release #4 pins a different revision of this source."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Docs reader · Grant v3/ })).toHaveAttribute(
      "href",
      `/w/atlas/governance?factory=${factoryId}&grant=${grantId}#execution-grants`,
    );
    expect(screen.getByRole("link", { name: "View pinned revision" })).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", {
        factory: factoryId,
        source: sourceId,
        revision: currentRevisionId,
      }),
    );
    const pin = screen.getByRole("link", { name: "Pin this revision in Runtime & Releases" });
    expect(pin).toHaveClass("ui-button-primary");
    expect(pin).toHaveAttribute(
      "href",
      `/w/atlas/settings/factory-definition?factory=${factoryId}&contextSource=${sourceId}&contextRevision=${historicalId}#definition-context-documents`,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives a factory-only manager an exact share link without exposing the editor", () => {
    render(<ContextPageView scope={{ ...scope, isOperator: false }} data={detail} query={query} />);
    expect(screen.queryByRole("link", { name: /Pin this revision/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pin this revision/i })).not.toBeInTheDocument();
    expect(
      screen.getByText(/Ask a workspace owner or admin to pin this revision/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "exact revision link" })).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", { factory: factoryId, ...query }),
    );
    expect(screen.getByRole("button", { name: "Sync source" })).toBeEnabled();
  });

  it("keeps source and repository paging when returning from an exact revision", () => {
    const cursors = { after: id(16), grantAfter: id(17), repoAfter: id(18) };
    render(<ContextPageView scope={scope} data={detail} query={{ ...query, ...cursors }} />);
    expect(screen.getByRole("link", { name: "Back to context" })).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", { factory: factoryId, ...cursors }),
    );
    expect(screen.getByRole("link", { name: "View pinned revision" })).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", {
        factory: factoryId,
        ...cursors,
        source: sourceId,
        revision: currentRevisionId,
      }),
    );
  });

  it.each([
    ["revoked", { ...detail, access: { [sourceId]: "access_revoked" } }],
    ["unverified", { ...detail, access: {} }],
    ["purged", { ...detail, revision: { ...revision, content_purged_at: instant } }],
    ["missing exact revision", { ...detail, revision: null }],
  ])("offers no proposal for %s inputs", (_label, data) => {
    render(<ContextPageView scope={scope} data={data} query={query} />);
    expect(screen.queryByRole("link", { name: /Pin this revision/i })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pin this revision in Runtime & Releases" }),
    ).toBeDisabled();
  });

  it("shows archived sources without offering a proposal, sync, or removal", () => {
    render(
      <ContextPageView
        scope={{ ...scope, factory: { ...scope.factory, status: "archived" } }}
        data={detail}
        query={query}
      />,
    );
    expect(screen.getByText(/Archived factory · read-only/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Pin this revision/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pin this revision/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync source" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove source" })).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "distinguishes identical paths and gates setup guidance (operator: %s)",
    (isOperator) => {
      render(
        <ContextPageView
          scope={{ ...scope, isOperator }}
          data={{
            ...detail,
            source: null,
            items: [source, { ...source, id: id(9) }],
            publishedDocuments: undefined,
            repositoryNames: { [sourceId]: "atlas/design", [id(9)]: "atlas/engineering" },
          }}
          query={{}}
        />,
      );
      expect(screen.getByRole("link", { name: "docs/design.md — atlas/design" })).toHaveAttribute(
        "href",
        workspaceContextPath("atlas", { factory: factoryId, source: sourceId }),
      );
      expect(
        screen.getByRole("link", { name: "docs/design.md — atlas/engineering" }),
      ).toHaveAttribute(
        "href",
        workspaceContextPath("atlas", { factory: factoryId, source: id(9) }),
      );
      expect(screen.getAllByText("Pin status unavailable")).toHaveLength(2);
      // No repository can be added: the sheet says what unblocks it and links to Execution grants.
      expect(screen.getByText(/an execution grant must list its repository as read-only/));
      expect(screen.getByRole("link", { name: "Open Access" })).toHaveAttribute(
        "href",
        `/w/atlas/governance?factory=${factoryId}#execution-grants`,
      );
      expect(screen.queryByRole("button", { name: "Add source" })).not.toBeInTheDocument();
      // The pin status is unknown, so the synced row offers its pin to an operator. The second
      // source's access could not be verified, so its next step is its own page.
      expect(screen.queryAllByRole("link", { name: "Pin current revision" })).toHaveLength(
        isOperator ? 1 : 0,
      );
      expect(screen.queryAllByRole("link", { name: "Open source" })).toHaveLength(
        isOperator ? 1 : 2,
      );
      expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(0);
    },
  );

  it("distinguishes grants by name and keeps the entered path after a registration conflict", async () => {
    const fetch = vi.fn(async () =>
      Response.json(
        {
          error: "This path is already registered under a different connection or grant.",
          code: "registration_conflict",
          existingSourceId: sourceId,
        },
        { status: 409 },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    render(
      <ContextPageView
        scope={scope}
        data={{
          ...detail,
          source: null,
          options: [
            registrationOption,
            {
              ...registrationOption,
              grant_id: id(10),
              grant: { ...grant, principalName: "Review reader", published: false },
            },
          ],
        }}
        query={{}}
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Repository and grant" }));
    expect(screen.getByRole("option", { name: /Review reader.*Grant v3/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: /Docs reader.*Used by release/ }));
    const input = screen.getByRole("textbox", { name: "File path in repository" });
    fireEvent.change(input, { target: { value: source.file_path } });
    fireEvent.click(screen.getByRole("button", { name: "Add source" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already registered");
    expect(input).toHaveValue(source.file_path);
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/factories/${factoryId}/context-sources`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          action: "register",
          repositoryId,
          grantId,
          grantVersion: 3,
          filePath: source.file_path,
        }),
      }),
    );
    expect(screen.getByRole("link", { name: "Open existing source" })).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", { factory: factoryId, source: sourceId }),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each(["path", "repository"])(
    "clears registration conflict recovery when the %s changes without resetting form values",
    async (field) => {
      const fetch = vi.fn().mockResolvedValueOnce(
        Response.json(
          {
            error: "This path is already registered under a different connection or grant.",
            code: "registration_conflict",
            existingSourceId: sourceId,
          },
          { status: 409 },
        ),
      );
      vi.stubGlobal("fetch", fetch);
      render(
        <ContextRegistration
          scope={{ workspaceId, workspaceSlug: "atlas", factoryId }}
          options={[
            registrationOption,
            {
              ...registrationOption,
              grant_id: id(10),
              repository_id: id(11),
              repository_full_name: "atlas/engineering",
            },
          ]}
        />,
      );
      const repository = screen.getByRole("combobox", { name: "Repository and grant" });
      const input = screen.getByRole("textbox", { name: "File path in repository" });
      fireEvent.click(repository);
      fireEvent.click(screen.getByRole("option", { name: /^atlas\/design/ }));
      fireEvent.change(input, { target: { value: source.file_path } });
      fireEvent.click(screen.getByRole("button", { name: "Add source" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("already registered");
      const recoveryLink = "Open existing source";
      expect(screen.getByRole("link", { name: recoveryLink })).toHaveAttribute(
        "href",
        workspaceContextPath("atlas", { factory: factoryId, source: sourceId }),
      );

      if (field === "path") {
        fireEvent.change(input, { target: { value: "docs/updated.md" } });
        expect(input).toHaveValue("docs/updated.md");
        expect(repository).toHaveTextContent("atlas/design");
      } else {
        fireEvent.click(repository);
        fireEvent.click(screen.getByRole("option", { name: /^atlas\/design/ }));
        expect(screen.getByRole("link", { name: recoveryLink })).toBeInTheDocument();
        fireEvent.click(repository);
        fireEvent.click(screen.getByRole("option", { name: /^atlas\/engineering/ }));
        expect(input).toHaveValue(source.file_path);
        expect(repository).toHaveTextContent("atlas/engineering");
      }
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: recoveryLink })).not.toBeInTheDocument();
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("announces a busy sync, offers refresh, and reports a later success without claiming a new pin", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { code: "sync_in_progress", error: "A sync is already running." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ source: { id: sourceId, status: "synced" } }));
    vi.stubGlobal("fetch", fetch);
    render(<ContextPageView scope={scope} data={detail} query={query} />);
    fireEvent.click(screen.getByRole("button", { name: "Sync source" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A sync is already running");
    expect(screen.getByRole("button", { name: "Sync source" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh source" }));
    expect(router.refresh).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Sync source" }));
    // The current revision is already the release's pin, so there is nothing to pin next.
    expect(await screen.findByText("Source synced.")).toBeInTheDocument();
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it.each([detail.publishedDocuments, [], undefined].map((documents) => [documents] as const))(
    "names the source and discloses only a known published pin (%j)",
    async (publishedDocuments) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(Response.json({ source: { id: sourceId, status: "deleted" } }));
      vi.stubGlobal("fetch", fetch);
      const user = userEvent.setup();
      render(
        <OverlayProvider>
          <ContextPageView scope={scope} data={{ ...detail, publishedDocuments }} query={query} />
        </OverlayProvider>,
      );
      const trigger = screen.getByRole("button", { name: "Remove source" });
      await user.click(trigger);
      const dialog = screen.getByRole("alertdialog", { name: `Remove ${source.file_path}?` });
      expect(dialog).toHaveAccessibleDescription(/atlas\/design.*not the repository file/);
      expect(dialog).toHaveAccessibleDescription(/past run records stay/i);
      expect(dialog.textContent?.includes("The release’s pin")).toBe(
        Boolean(publishedDocuments?.length),
      );
      expect(within(dialog).getByRole("button", { name: "Keep source" })).toHaveFocus();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(fetch).not.toHaveBeenCalled();
      await user.click(trigger);
      await user.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove source" }),
      );
      await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
      expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
        action: "remove",
        sourceId,
      });
    },
  );
});

describe("Context list", () => {
  const list = { ...detail, source: null, revision: null, history: [] };
  const row = (n: number, overrides: Partial<typeof source>) => ({
    ...source,
    id: id(n),
    current_revision_id: id(n + 100),
    ...overrides,
  });
  const pinned = row(20, { file_path: "docs/pinned.md" });
  const behind = row(21, { file_path: "docs/behind.md" });
  const pending = row(22, {
    file_path: "docs/pending.md",
    status: "pending",
    current_revision_id: null,
    last_successful_sync_at: null,
  });
  const revoked = row(23, { file_path: "docs/revoked.md", status: "access_revoked" });
  const missing = row(24, { file_path: "docs/missing.md", status: "upstream_deleted" });
  const items = [pinned, behind, pending, revoked, missing];
  const populated = {
    ...list,
    items,
    options: [registrationOption],
    repositoryNames: Object.fromEntries(items.map(({ id }) => [id, "atlas/design"])),
    access: {
      ...Object.fromEntries(items.map(({ id }) => [id, "available"])),
      [revoked.id]: "access_revoked",
    },
    publishedDocuments: [
      { sourceId: pinned.id, revisionId: pinned.current_revision_id! },
      { sourceId: behind.id, revisionId: id(99) },
    ],
  };
  const rowOf = (file: string) =>
    screen.getByRole("link", { name: `${file} — atlas/design` }).closest("li")!;

  it("gives each source one next step and names its pin state", () => {
    render(<ContextPageView scope={scope} data={populated} query={{}} />);
    expect(screen.getByRole("heading", { name: "Sources", level: 2 })).toBeInTheDocument();
    expect(within(rowOf("docs/pinned.md")).getByText("Pinned in release #4")).toBeInTheDocument();
    expect(within(rowOf("docs/pinned.md")).queryByRole("button")).not.toBeInTheDocument();
    expect(
      within(rowOf("docs/pinned.md")).queryByRole("link", { name: /Pin|Open|Review/ }),
    ).not.toBeInTheDocument();
    const behindRow = within(rowOf("docs/behind.md"));
    expect(behindRow.getByText("Release #4 pins a different revision")).toBeInTheDocument();
    expect(behindRow.getByRole("link", { name: "Pin current revision" })).toHaveAttribute(
      "href",
      `/w/atlas/settings/factory-definition?factory=${factoryId}&contextSource=${behind.id}&contextRevision=${behind.current_revision_id}#definition-context-documents`,
    );
    const pendingRow = within(rowOf("docs/pending.md"));
    expect(pendingRow.getByText(/Never synced/)).toBeInTheDocument();
    expect(pendingRow.getByRole("button", { name: "Sync source" })).toBeEnabled();
    expect(
      within(rowOf("docs/revoked.md")).getByRole("link", { name: "Review execution grant" }),
    ).toHaveAttribute(
      "href",
      `/w/atlas/governance?factory=${factoryId}&grant=${grantId}#execution-grants`,
    );
    expect(
      within(rowOf("docs/missing.md")).getByRole("link", { name: "Open source" }),
    ).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", { factory: factoryId, source: missing.id }),
    );
    expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(0);
  });

  it("syncs a row in place and points at the pin as the next step", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ source: { id: pending.id, status: "synced" } }),
    );
    vi.stubGlobal("fetch", fetch);
    render(<ContextPageView scope={scope} data={populated} query={{}} />);
    fireEvent.click(within(rowOf("docs/pending.md")).getByRole("button", { name: "Sync source" }));
    expect(
      await screen.findByText("Source synced. Pin the current revision to use it in new sessions."),
    ).toBeInTheDocument();
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      action: "sync",
      sourceId: pending.id,
    });
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("opens the add form from the section action and folds it away again", () => {
    render(<ContextPageView scope={scope} data={populated} query={{}} />);
    expect(screen.queryByRole("textbox", { name: "File path in repository" })).toBeNull();
    const add = screen.getByRole("button", { name: "Add source" });
    expect(add).not.toHaveClass("ui-button-primary");
    fireEvent.click(add);
    expect(screen.getByRole("combobox", { name: "Repository and grant" })).toHaveFocus();
    expect(document.getElementById("add-context-source")).toContainElement(
      screen.getByRole("button", { name: "Add source" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "File path in repository" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add source" })).toHaveFocus();
  });

  it("opens the add form when the page is opened at #add-context-source", () => {
    window.location.hash = "#add-context-source";
    try {
      render(<ContextPageView scope={scope} data={populated} query={{}} />);
      expect(screen.getByRole("textbox", { name: "File path in repository" })).toBeInTheDocument();
    } finally {
      window.location.hash = "";
    }
  });

  it("shows the open form as the first source's empty state", () => {
    render(
      <ContextPageView
        scope={scope}
        data={{ ...list, options: [registrationOption] }}
        query={{}}
      />,
    );
    expect(screen.getByText("No context sources yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add source" })).toHaveClass("ui-button-primary");
    expect(screen.getByRole("button", { name: "Add source" })).toHaveAccessibleDescription(
      "Opens the source so you can sync its first revision.",
    );
    expect(
      screen.getByRole("combobox", { name: "Repository and grant" }),
    ).toHaveAccessibleDescription(/A pin works only when the release runs with the same grant/);
    expect(screen.getByRole("link", { name: "Manage grants in Access" })).toHaveAttribute(
      "href",
      `/w/atlas/governance?factory=${factoryId}#execution-grants`,
    );
    expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  });

  it.each([true, false])(
    "names the missing execution grant when no repository is readable (operator: %s)",
    (isOperator) => {
      render(<ContextPageView scope={{ ...scope, isOperator }} data={list} query={{}} />);
      expect(screen.getByText(/lists the repository under Read-only repositories/)).toBeVisible();
      const access = screen.getByRole("link", { name: "Open Access" });
      expect(access).toHaveClass("ui-button-primary");
      expect(access).toHaveAttribute(
        "href",
        `/w/atlas/governance?factory=${factoryId}#execution-grants`,
      );
      if (isOperator)
        expect(screen.getByRole("link", { name: "GitHub settings" })).toBeInTheDocument();
      else expect(screen.queryByRole("link", { name: "GitHub settings" })).not.toBeInTheDocument();
      expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
    },
  );
});

describe("Context source steps", () => {
  const headings = () =>
    screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent);

  it("orders the page as sync, revisions, pin, then removal", () => {
    render(<ContextPageView scope={scope} data={detail} query={query} />);
    expect(headings()).toEqual(["1Sync", "2Revisions", "3Pin in a release", "Remove source"]);
    const selected = screen
      .getByRole("list", { name: "Saved revisions" })
      .querySelector('[aria-current="true"]');
    expect(selected).toHaveTextContent("Selected");
  });

  it("highlights Sync for a source that was never synced and blocks the pin step", () => {
    render(
      <ContextPageView
        scope={scope}
        data={{
          ...detail,
          source: { ...source, status: "pending", current_revision_id: null },
          revision: null,
          history: [],
          publishedDocuments: [],
        }}
        query={{ source: sourceId }}
      />,
    );
    expect(screen.getByRole("button", { name: "Sync source" })).toHaveClass("ui-button-primary");
    expect(screen.getByText("No saved revisions")).toBeInTheDocument();
    expect(screen.getByText(/Needs a saved revision/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sync the source in step 1" })).toHaveAttribute(
      "href",
      "#context-sync",
    );
    expect(
      screen.getByRole("button", { name: "Pin this revision in Runtime & Releases" }),
    ).toBeDisabled();
    expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  });

  it("tells the operator to pin after a sync that saved an unpinned revision", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ source: { id: sourceId, status: "synced" } })),
    );
    render(
      <ContextPageView
        scope={scope}
        data={{
          ...detail,
          revision: { ...revision, id: currentRevisionId },
          publishedDocuments: [],
        }}
        query={{ source: sourceId }}
      />,
    );
    const pin = screen.getByRole("link", { name: "Pin this revision in Runtime & Releases" });
    expect(pin).toHaveClass("ui-button-primary");
    expect(screen.getByRole("button", { name: "Sync source" })).not.toHaveClass(
      "ui-button-primary",
    );
    fireEvent.click(screen.getByRole("button", { name: "Sync source" }));
    expect(
      await screen.findByText(
        "Source synced. Pin the current revision in step 3 to use it in new sessions.",
      ),
    ).toBeInTheDocument();
  });

  it("makes reviewing the grant the one highlighted step when access is lost", () => {
    render(
      <ContextPageView
        scope={scope}
        data={{ ...detail, access: { [sourceId]: "access_revoked" }, sourceGrant: null }}
        query={query}
      />,
    );
    expect(screen.getByRole("link", { name: "Review execution grant" })).toHaveClass(
      "ui-button-primary",
    );
    expect(screen.getByRole("button", { name: "Sync source" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Fix the grant in step 1" })).toBeInTheDocument();
    expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  });

  it("shows the pinned revision's commit and a linked revision older than the first page", () => {
    const pinnedRevision = {
      ...revision,
      id: currentRevisionId,
      upstream_revision: "c".repeat(40),
    };
    render(
      <ContextPageView
        scope={scope}
        data={{
          ...detail,
          revision: { ...revision, created_at: "2031-12-01T00:00:00.000Z" },
          history: [pinnedRevision],
          pinnedRevision,
        }}
        query={query}
      />,
    );
    expect(
      screen.getByRole("link", { name: "View pinned revision" }).parentElement,
    ).toHaveTextContent("c".repeat(12));
    const rows = within(screen.getByRole("list", { name: "Saved revisions" })).getAllByRole(
      "listitem",
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    expect(rows[1]).toHaveTextContent("a".repeat(12));
    expect(rows[0]).toHaveTextContent("In release #4");
    expect(within(rows[0]).getByText("Current")).toBeInTheDocument();
  });

  it("warns only when the release is known to run with another grant", () => {
    const otherGrant = { ...detail, sourceGrant: { ...grant, published: false } };
    const { unmount } = render(<ContextPageView scope={scope} data={otherGrant} query={query} />);
    expect(screen.getByText(/Release #4 runs with a different execution grant/)).toBeVisible();
    unmount();
    render(
      <ContextPageView
        scope={scope}
        data={{ ...otherGrant, publishedDocuments: undefined }}
        query={query}
      />,
    );
    expect(screen.queryByText(/runs with a different execution grant/)).not.toBeInTheDocument();
  });

  it("keeps the current revision in newest-first order on an older page of history", () => {
    const older = { ...revision, id: id(30), created_at: "2031-06-01T00:00:00.000Z" };
    const current = { ...revision, id: currentRevisionId, created_at: instant };
    render(
      <ContextPageView
        scope={scope}
        data={{ ...detail, revision: current, history: [older] }}
        query={{ source: sourceId, before: id(31) }}
      />,
    );
    const rows = within(screen.getByRole("list", { name: "Saved revisions" })).getAllByRole(
      "listitem",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    expect(within(rows[0]).getByText("Current")).toBeInTheDocument();
  });

  it("still links the release's pin when the requested revision is missing", () => {
    render(
      <ContextPageView
        scope={scope}
        data={{ ...detail, revision: null }}
        query={{ source: sourceId, revision: id(32) }}
      />,
    );
    expect(screen.getByText("The requested source revision is unavailable.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View pinned revision" })).toHaveAttribute(
      "href",
      workspaceContextPath("atlas", {
        factory: factoryId,
        source: sourceId,
        revision: currentRevisionId,
      }),
    );
  });

  it("does not report lost access when only the grant's details are missing", () => {
    render(
      <ContextPageView
        scope={scope}
        data={{ ...detail, sourceGrant: null }}
        query={{ source: sourceId }}
      />,
    );
    expect(screen.getByText(/Couldn’t load this source’s execution grant/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Check it in Access" })).toHaveAttribute(
      "href",
      `/w/atlas/governance?factory=${factoryId}&grant=${grantId}#execution-grants`,
    );
    expect(screen.queryByText(/Sync needs repository access/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Review execution grant" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync source" })).toBeEnabled();
  });

  it("asks for the current revision in step 2 after a sync while an older one is selected", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ source: { id: sourceId, status: "synced" } })),
    );
    render(
      <ContextPageView scope={scope} data={{ ...detail, publishedDocuments: [] }} query={query} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sync source" }));
    expect(
      await screen.findByText(
        "Source synced. Select the current revision in step 2, then pin it in step 3.",
      ),
    ).toBeInTheDocument();
  });
});

describe("Context list server boundary", () => {
  function hasFunction(value: unknown, seen = new Set<unknown>()): boolean {
    if (typeof value === "function") return true;
    if (!value || typeof value !== "object" || seen.has(value)) return false;
    seen.add(value);
    // React elements are serialized through their props, not their type.
    if ("$$typeof" in value && "props" in value)
      return hasFunction((value as { props: unknown }).props, seen);
    return Object.values(value).some((item) => hasFunction(item, seen));
  }

  it("passes only serializable props to the client Sources section", () => {
    const data = {
      ...detail,
      source: null,
      revision: null,
      items: [source],
      options: [registrationOption],
    };
    // Render the server view one level at a time down to the client component.
    const page = ContextPageView({ scope, data, query: {} });
    const body = (page.props.children as ReactElement[])[1] as ReactElement<{
      children: ReactNode[];
    }>;
    const list = [body.props.children]
      .flat(3)
      .find(
        (child): child is ReactElement =>
          isValidElement(child) &&
          typeof child.type === "function" &&
          "sourcePage" in (child.props as object),
      )!;
    const section = (list.type as (props: unknown) => ReactElement)(list.props);
    expect(section.type).toBe(ContextSourcesSection);
    expect(hasFunction(section.props)).toBe(false);
    expect(section.props).toHaveProperty("registration.options", [registrationOption]);
  });
});

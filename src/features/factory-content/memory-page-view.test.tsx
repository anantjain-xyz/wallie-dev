// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import type { loadMemoryPage } from "./content-data";
import { MemoryPageView } from "./memory-page-view";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const id = (suffix: string) => `58200000-0000-4000-8000-0000000000${suffix}`;
const scope = {
  workspaceId: id("01"),
  workspaceSlug: "atlas",
  factory: { id: id("02"), status: "active" as const, name: "Atlas", isDefault: true },
};
const history = {
  id: id("04"),
  revision_number: 1,
  content_sha256: "a".repeat(64),
  expires_at: "2025-01-01T00:00:00Z",
  supersedes_revision_id: null,
  created_at: "2024-01-01T00:00:00Z",
};
const live = { ...history, id: id("05"), revision_number: 2, expires_at: null };
const event = {
  id: id("06"),
  revision_id: history.id,
  action: "approved",
  actor_member_id: id("07"),
  created_at: history.created_at,
};
type ViewData = Awaited<ReturnType<typeof loadMemoryPage>>;
const detail: NonNullable<ViewData["detail"]> = {
  memory: {
    id: id("03"),
    title: "Release checklist",
    source_session_id: id("08"),
    source_artifact_id: id("09"),
    source_artifact_version: 3,
    source_run_id: id("10"),
    source_attempt_count: 2,
    source_commit_sha: "a".repeat(40),
    source_content_sha256: history.content_sha256,
    current_revision_id: live.id,
    current_approval_id: id("11"),
    pending_revision_id: null,
    forgotten_at: null,
    created_at: history.created_at,
  },
  revision: history,
  eligibility: "eligible",
  history: [live, history],
  nextRevision: 1,
  decisions: [event],
  requestedDecision: event,
  imported: null,
  actorNames: { [event.actor_member_id]: "Maya Chen" },
  body: "Historical checklist",
  sourceSessionNumber: 12,
  sourceArtifactStage: "build",
  readPlaces: { count: 3, limit: 8, isRead: true, ahead: 2 },
};
const asOf = "2026-11-25T00:00:00Z";
const listQuery = { q: "checklist", after: id("13") };
const activeQuery = { memory: detail.memory.id, ...listQuery };

function showDetail(
  values: Partial<typeof detail>,
  query: Parameters<typeof loadMemoryPage>[1] = activeQuery,
) {
  return render(
    <MemoryPageView
      data={{ asOf, detail: { ...detail, ...values }, list: null }}
      query={query}
      scope={scope}
    />,
  );
}

function expectOnlyPrimary(name: string) {
  const primaries = document.querySelectorAll(".ui-button-primary");
  expect(primaries).toHaveLength(1);
  expect(primaries[0]).toHaveAccessibleName(name);
}

afterEach(() => {
  cleanup();
  router.refresh.mockClear();
});

it("keeps an exact historical receipt read-only and returns to the filtered list or live revision", () => {
  showDetail({}, { ...activeQuery, revision: history.id, decision: event.id });
  expect(screen.queryByRole("heading", { name: "Manage memory" })).toBeNull();
  expect(screen.queryByRole("button", { name: /forget memory/i })).toBeNull();
  const note = screen.getByRole("region", { name: "Stored memory note" });
  expect(note.tabIndex).toBe(0);
  expect(note.textContent).toBe("Historical checklist");
  expect(screen.getByRole("link", { name: "Revision 1" }).getAttribute("aria-current")).toBe(
    "true",
  );
  const receipt = within(screen.getByRole("heading", { name: "Selected decision" }).parentElement!);
  expect(receipt.getByText("Recorded by").nextElementSibling?.textContent).toBe("Maya Chen");
  expect(screen.queryByText(event.actor_member_id)).toBeNull();
  expect(screen.getByRole("link", { name: "Session #12 · Attempt 2" })).toBeTruthy();
  const readLink = (name: string) =>
    new URL(screen.getByRole("link", { name }).getAttribute("href")!, "https://wallie.example.test")
      .searchParams;
  expect(Object.fromEntries(readLink("Back to memory"))).toEqual({
    factory: scope.factory.id,
    ...listQuery,
  });
  expect(Object.fromEntries(readLink("Open current revision"))).toEqual({
    factory: scope.factory.id,
    ...activeQuery,
  });
  expect(readLink("Older revisions").get("decision")).toBe(event.id);
});

it("does not render management for a missing revision or a receipt for the live revision", () => {
  const missing = showDetail(
    { revision: null, body: null },
    { ...activeQuery, revision: id("99") },
  );
  expect(screen.getByText(/requested memory revision is unavailable/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open current revision" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save for review" })).toBeNull();
  missing.unmount();
  showDetail({ revision: live }, { ...activeQuery, revision: live.id, decision: event.id });
  expect(screen.queryByRole("heading", { name: "Manage memory" })).toBeNull();
});

it("shows the live correction consequence and never copies historical text into a fresh correction", () => {
  const selected = showDetail(
    { revision: live, body: "Live checklist" },
    { ...activeQuery, revision: live.id },
  );
  expect(screen.queryByRole("textbox", { name: "Memory note" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
  expect(screen.getByRole("textbox", { name: "Memory note" })).toHaveFocus();
  expect(screen.queryByRole("region", { name: "Stored memory note" })).toBeNull();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Memory note").value).toBe("Live checklist");
  expect(
    screen.getByText(/Saving withdraws the current approval, even if you only change the expiry/),
  ).toBeTruthy();
  selected.unmount();
  showDetail({
    memory: { ...detail.memory, current_revision_id: null, current_approval_id: null },
    eligibility: "no-approval",
  });
  fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Memory note").value).toBe("");
  expect(screen.getByText(/without copying the historical note/)).toBeTruthy();
});

it.each([
  [history, null, "expired", /future expiry or leave it blank/],
  [live, null, "note-unavailable", /Add it and save the revision for review/],
] as const)(
  "exposes the review state but disables invalid approval (%j)",
  (revision, body, eligibility, reason) => {
    showDetail({
      revision,
      body,
      eligibility,
      memory: {
        ...detail.memory,
        current_revision_id: null,
        current_approval_id: null,
        pending_revision_id: revision.id,
      },
    });
    expect(screen.getByText(reason)).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Approve revision" }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Reject revision" }).disabled,
    ).toBe(false);
    // Edit note is the way forward, so it carries the view's one primary button.
    expect(screen.getByRole("button", { name: "Edit note" }).className).toContain(
      "ui-button-primary",
    );
    expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  },
);

type ListData = NonNullable<ViewData["list"]>;
type ListItem = ListData["items"][number];
const row = (n: string, title: string | null, values: Partial<ListItem> = {}): ListItem => ({
  id: id(n),
  title,
  created_at: history.created_at,
  source_session_id: id("08"),
  source_artifact_id: id("09"),
  source_artifact_version: 3,
  current_revision_id: live.id,
  current_approval_id: id("11"),
  pending_revision_id: null,
  forgotten_at: null,
  eligibility: "eligible",
  expiresAt: null,
  read: true,
  sourceSessionNumber: 12,
  sourceStage: "build",
  decision: { action: "approved", actorName: "Maya Chen", createdAt: "2026-11-19T10:00:00Z" },
  ...values,
});
const pendingRow = (n: string, title: string, values: Partial<ListItem> = {}) =>
  row(n, title, {
    current_revision_id: null,
    current_approval_id: null,
    pending_revision_id: live.id,
    eligibility: "awaiting-review",
    read: false,
    decision: { action: "proposed", actorName: "Jordan Lee", createdAt: "2026-11-18T10:00:00Z" },
    ...values,
  });
function listData(values: Partial<ListData>): ViewData {
  return {
    asOf,
    detail: null,
    list: {
      queue: [],
      queueTotal: 0,
      items: [],
      nextMemory: undefined,
      proposalAvailability: "unavailable",
      readCount: 1,
      readLimit: 8,
      ...values,
    },
  };
}
function showList(values: Partial<ListData>, query: Parameters<typeof loadMemoryPage>[1] = {}) {
  return render(<MemoryPageView data={listData(values)} query={query} scope={scope} />);
}

it("puts the whole review queue first with its exact total and one primary Review", () => {
  showList({
    queue: [
      pendingRow("20", "Oldest pending"),
      pendingRow("21", "Expired pending", {
        eligibility: "expired",
        expiresAt: "2026-11-24T00:00:00Z",
      }),
    ],
    queueTotal: 23,
    items: [row("22", "Approved checklist")],
  });
  const queue = screen.getByRole("region", { name: "Awaiting review 23" });
  const reviews = within(queue).getAllByRole("link", { name: /^Review / });
  expect(reviews.map((link) => link.getAttribute("aria-label"))).toEqual([
    "Review Oldest pending",
    "Review Expired pending",
  ]);
  expect(reviews[0].className).toContain("ui-button-primary");
  expect(reviews[1].className).not.toContain("ui-button-primary");
  expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  expect(within(queue).getByText("Showing the 2 oldest of 23.")).toBeTruthy();
  expect(within(queue).getByText(/imported by Jordan Lee on/)).toBeTruthy();
  expect(within(queue).getByText(/Set a new expiry before approving/)).toBeTruthy();
  expect(within(queue).getByRole("link", { name: "Browse runs" })).toBeTruthy();
  const library = screen.getByRole("region", { name: "Library" });
  expect(queue.compareDocumentPosition(library) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(library).getByRole("searchbox", { name: "Search memory titles" })).toBeTruthy();
  expect(within(library).queryByRole("link", { name: /^Review/ })).toBeNull();
});

it("groups the library by what new sessions read, with one status per row", () => {
  showList({
    readCount: 8,
    items: [
      row("30", "Read note"),
      row("31", "Over the limit", { read: false }),
      row("32", "Expired note", {
        read: false,
        eligibility: "expired",
        expiresAt: "2026-11-20T00:00:00Z",
      }),
      row("33", "Rejected note", {
        read: false,
        current_revision_id: null,
        current_approval_id: null,
        eligibility: "no-approval",
        decision: { action: "rejected", actorName: "Jordan Lee", createdAt: history.created_at },
      }),
      row("34", null, {
        read: false,
        title: null,
        current_revision_id: null,
        current_approval_id: null,
        forgotten_at: "2026-11-20T09:00:00Z",
        eligibility: "forgotten",
        decision: null,
      }),
    ],
  });
  expect(screen.getByRole("heading", { name: "Awaiting review 0" })).toBeTruthy();
  expect(screen.getByText("Nothing to review.")).toBeTruthy();
  expect(screen.getByText("New sessions read up to 8 approved notes, newest first.")).toBeTruthy();
  const readGroup = screen.getByRole("region", { name: "Read by new sessions · 8 of 8" });
  expect(within(readGroup).getByRole("link", { name: "Read note" })).toBeTruthy();
  const notRead = screen.getByRole("region", { name: "Not read · 3" });
  expect(within(notRead).getByText(/not read: 8 newer approved notes are read first/)).toBeTruthy();
  expect(within(notRead).getByText("Expired")).toBeTruthy();
  expect(within(notRead).getByText("Rejected")).toBeTruthy();
  expect(
    within(notRead).getByText(/Rejected by Jordan Lee on .*send it for review again/),
  ).toBeTruthy();
  expect(screen.queryByText("No approved revision")).toBeNull();
  expect(screen.queryByText("Eligible for future runs")).toBeNull();
  const forgotten = screen.getByText("Forgotten · 1").closest("details")!;
  expect(forgotten.open).toBe(false);
  expect(within(forgotten).getByRole("link", { name: "Forgotten note" })).toBeTruthy();
  for (const status of screen
    .getAllByRole("listitem")
    .filter((item) => item.querySelector("a") && !item.querySelector("li"))) {
    expect(status.querySelectorAll(".ui-status").length).toBeLessThanOrEqual(1);
  }
});

it("does not claim group sizes when the library spans pages", () => {
  showList({
    items: [row("30", "Read note"), row("31", "Old", { read: false })],
    nextMemory: id("31"),
  });
  expect(screen.getByRole("region", { name: "Not read" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Older notes" })).toBeTruthy();
});

it("keeps the exact filtered return on queue and library links", () => {
  const pendingMemory = pendingRow("14", "Pending checklist");
  showList(
    { queue: [pendingMemory], queueTotal: 1, items: [row("03", "Approved checklist")] },
    listQuery,
  );
  const list = screen.getByRole("region", { name: "Factory memory" });
  const pending = within(list).getByRole("link", { name: "Pending checklist" });
  const approved = within(list).getByRole("link", { name: "Approved checklist" });
  expect(pending.compareDocumentPosition(approved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const link of [
    pending,
    within(list).getByRole("link", { name: "Review Pending checklist" }),
  ]) {
    const href = new URL(link.getAttribute("href")!, "https://wallie.example.test");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      factory: scope.factory.id,
      ...listQuery,
      memory: pendingMemory.id,
    });
  }
});

it("shows a first-run sheet with one primary Browse runs and no empty sections", () => {
  showList({ readCount: 0 });
  expect(screen.getByRole("heading", { name: "No notes yet" })).toBeTruthy();
  expect(
    screen.getByText("Approve it here. New sessions read up to 8 approved notes."),
  ).toBeTruthy();
  const browse = screen.getByRole("link", { name: "Browse runs" });
  expect(browse.className).toContain("ui-button-primary");
  expect(browse.getAttribute("href")).toContain(`factory=${scope.factory.id}`);
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("heading", { name: /Awaiting review/ })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Library" })).toBeNull();
});

it("keeps search results honest when nothing matches", () => {
  showList({ queue: [pendingRow("20", "Pending")], queueTotal: 1 }, { q: "deploy" });
  expect(screen.getByText("No matching notes")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Clear search" })).toBeTruthy();
});

it("makes Import for review the only primary while importing a proposal", () => {
  showList(
    { queue: [pendingRow("20", "Pending")], queueTotal: 1, proposalAvailability: "available" },
    { proposal: id("09"), version: 3 },
  );
  expect(screen.getByText("The title can’t be changed later.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Memory title" })).toHaveAccessibleDescription(
    "The title can’t be changed later.",
  );
  expect(
    screen
      .getByRole("heading", { name: "Import memory proposal" })
      .compareDocumentPosition(screen.getByRole("heading", { name: "Awaiting review 1" })) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expectOnlyPrimary("Import for review");
});

describe("decision", () => {
  const pending = {
    memory: {
      ...detail.memory,
      current_revision_id: null,
      current_approval_id: null,
      pending_revision_id: live.id,
    },
    revision: { ...live, supersedes_revision_id: history.id },
    eligibility: "awaiting-review" as const,
    body: "Pending checklist",
    decisions: [event],
  };

  it.each([
    [
      { count: 3, limit: 8, isRead: false, ahead: 1 },
      /would read it from their next run. Right now 3 of 8 places are in use/,
    ],
    [
      { count: 8, limit: 8, isRead: false, ahead: 4 },
      /Right now all 8 places are in use, so the oldest note read now would stop being read/,
    ],
    [
      { count: 8, limit: 8, isRead: false, ahead: 8 },
      /wouldn’t read it yet. Right now 8 newer approved notes fill all 8 places/,
    ],
  ])("states what approving changes for %j", (readPlaces, effect) => {
    showDetail({ ...pending, readPlaces }, { memory: detail.memory.id });
    const decision = screen.getByRole("region", { name: "Decision" });
    expect(
      within(decision).getByRole("button", { name: "Approve revision" }),
    ).toHaveAccessibleDescription(effect);
    expect(
      within(decision).getByRole("button", { name: "Reject revision" }),
    ).toHaveAccessibleDescription(/stays in the Library as Rejected and is never read/);
    expect(within(decision).getByText(/earlier approval was withdrawn/)).toBeTruthy();
    expectOnlyPrimary("Approve revision");
  });

  it("holds the decision while an edit is open, since it would discard the edit", () => {
    showDetail({ ...pending, readPlaces: detail.readPlaces }, { memory: detail.memory.id });
    const decision = within(screen.getByRole("region", { name: "Decision" }));
    const approve = decision.getByRole<HTMLButtonElement>("button", { name: "Approve revision" });
    const reject = decision.getByRole<HTMLButtonElement>("button", { name: "Reject revision" });
    expect([approve.disabled, reject.disabled]).toEqual([false, false]);
    fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
    expect([approve.disabled, reject.disabled]).toEqual([true, true]);
    expect(approve).toHaveAccessibleDescription(
      /Save or cancel your edit first. Approve and Reject apply to the saved revision/,
    );
    expect(reject).toHaveAccessibleDescription(/Save or cancel your edit first/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect([approve.disabled, reject.disabled]).toEqual([false, false]);
    expect(decision.queryByText(/Save or cancel your edit first/)).toBeNull();
  });

  it("keeps the decision and Forget when the read set couldn't be worked out", () => {
    showDetail({ ...pending, readPlaces: null }, { memory: detail.memory.id });
    const approve = screen.getByRole<HTMLButtonElement>("button", { name: "Approve revision" });
    expect(approve.disabled).toBe(false);
    expect(approve).toHaveAccessibleDescription(
      "If you approve: new sessions read it while it is among the 8 newest approved notes.",
    );
    expect(screen.queryByText("New sessions")).toBeNull();
    expect(screen.getByRole("button", { name: "Forget memory" })).toBeTruthy();
  });

  it("is absent when nothing awaits review", () => {
    showDetail({ revision: live, body: "Live" }, { memory: detail.memory.id });
    expect(screen.queryByRole("region", { name: "Decision" })).toBeNull();
    expect(screen.getByText("Read now")).toBeTruthy();
  });
});

it("renders the note as Markdown and lists every revision's decisions in History", () => {
  const imported = { ...event, id: id("16"), action: "proposed" };
  const edited = { ...event, id: id("17"), action: "corrected", revision_id: live.id };
  showDetail(
    { revision: live, body: "Steps:\n\n- Run `pnpm check`", decisions: [edited, event, imported] },
    { memory: detail.memory.id },
  );
  const note = screen.getByRole("region", { name: "Stored memory note" });
  expect(within(note).getByRole("listitem").textContent).toBe("Run pnpm check");
  expect(note.querySelector("code")?.textContent).toBe("pnpm check");
  const historySection = screen.getByRole("region", { name: "History" });
  const receipt = (name: string) =>
    Object.fromEntries(
      new URL(
        within(historySection).getByRole("link", { name }).getAttribute("href")!,
        "https://wallie.example.test",
      ).searchParams,
    );
  expect(receipt("Edited")).toMatchObject({ revision: live.id, decision: edited.id });
  expect(receipt("Approved")).toMatchObject({ revision: history.id, decision: event.id });
  expect(receipt("Imported")).toMatchObject({ revision: history.id, decision: imported.id });
  expect(within(historySection).getByText("Viewing")).toBeTruthy();
});

it("keeps an archived view read-only and offers retry for active proposal errors", () => {
  const query = { proposal: id("09"), version: 3 };
  const data = listData({ proposalAvailability: "archived" });
  const fixture = render(
    <MemoryPageView
      data={data}
      query={query}
      scope={{
        ...scope,
        factory: { ...scope.factory, id: id("15"), status: "archived" },
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Archived factory · read-only" })).toBeTruthy();
  expect(screen.queryByRole("searchbox", { name: "Search memory titles" })).toBeNull();
  expect(screen.queryByRole("button", { name: /import/i })).toBeNull();
  expect(screen.queryByText(/already imported/)).toBeNull();
  fixture.rerender(
    <MemoryPageView
      data={listData({ proposalAvailability: "error" })}
      query={query}
      scope={scope}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(screen.queryByText(/already imported/)).toBeNull();
});

it("names the importer even when the first revision is on another history page", () => {
  const importer = id("18");
  showDetail(
    {
      revision: live,
      history: [live],
      decisions: [],
      imported: { ...event, id: id("16"), action: "proposed", actor_member_id: importer },
      actorNames: { [importer]: "Jordan Lee" },
    },
    { memory: detail.memory.id, before: 2 },
  );
  const imported = screen.getByText("Imported").nextElementSibling!;
  expect(imported.textContent).toMatch(/ by Jordan Lee$/);
});

it("keeps the history page when opening a revision or a decision receipt", () => {
  showDetail({ revision: live, body: "Live" }, { ...activeQuery, before: 3 });
  const historySection = within(screen.getByRole("region", { name: "History" }));
  for (const name of ["Revision 1", "Approved"]) {
    const href = new URL(
      historySection.getByRole("link", { name }).getAttribute("href")!,
      "https://wallie.example.test",
    );
    expect(href.searchParams.get("before")).toBe("3");
    expect(href.searchParams.get("q")).toBe(listQuery.q);
  }
});

it("keeps the queue and library usable when the read set couldn't be worked out", () => {
  showList({
    readCount: null,
    queue: [pendingRow("20", "Pending")],
    queueTotal: 1,
    items: [
      row("30", "Approved note", { read: null }),
      row("31", "Expired note", {
        read: null,
        eligibility: "expired",
        expiresAt: "2026-11-20T00:00:00Z",
      }),
    ],
  });
  expectOnlyPrimary("Review Pending");
  expect(
    screen.getByText("Couldn’t check which notes new sessions read. Reload to try again."),
  ).toBeTruthy();
  expect(screen.queryByRole("region", { name: /Read by new sessions/ })).toBeNull();
  expect(screen.queryByRole("region", { name: /^Not read/ })).toBeNull();
  const group = screen.getByRole("region", { name: "Approved and rejected · 2" });
  const line = within(group).getByRole("link", { name: "Approved note" }).closest("li")!;
  expect(line.querySelector("p")?.textContent).toMatch(
    /^Session #12 · Build · approved by Maya Chen on .+ · no expiry$/,
  );
  expect(group.textContent).not.toMatch(/not read/i);
  expect(within(group).getByText(/Set a new expiry to use it again/)).toBeTruthy();
});

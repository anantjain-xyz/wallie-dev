// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import ScorerDetailPage from "@/app/w/[workspaceSlug]/(app)/scorers/[scorerId]/page";
import ScorersPage from "@/app/w/[workspaceSlug]/(app)/scorers/page";
import type { FactoryScorerDefinition } from "@/lib/factory-scorers/contracts";

const mocks = vi.hoisted(() => ({
  loadScorerPageScope: vi.fn(),
  loadScorerDetail: vi.fn(),
  loadScorerReleaseState: vi.fn(),
  readSavedScorerRevision: vi.fn(),
  readScorerRevisionOwner: vi.fn(),
  redirect: vi.fn(),
  searchFactoryScorers: vi.fn(),
}));
vi.mock("@/features/factory-scorers/scorer-pages-data", () => mocks);
vi.mock("@/lib/factory-scorers/service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  searchFactoryScorers: mocks.searchFactoryScorers,
}));
vi.mock("@/components/app-shell/workspace-factory-page.server", () => ({
  scopeFactoryIndex: (Page: unknown) => Page,
  WorkspaceResourceScope: () => null,
}));

// Calls `onNavigate` on click, as Next does, so draft guards can intercept navigation.
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    onNavigate,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        onNavigate?.({ preventDefault: () => event.preventDefault() });
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("Not found");
  },
  redirect: (href: string) => {
    mocks.redirect(href);
    throw new Error("Redirected");
  },
  usePathname: () => "/w/acme/scorers",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const workspaceId = "9f300000-0000-4000-8000-000000000001";
const factoryId = "9f300000-0000-4000-8000-000000000002";
const scorerId = "9f300000-0000-4000-8000-000000000003";
const latestId = "9f300000-0000-4000-8000-000000000004";
const historicalId = "9f300000-0000-4000-8000-000000000005";
const scorer = { id: scorerId, name: "Release quality", slug: "release-quality" };
const historical: FactoryScorerDefinition = {
  schemaVersion: 1,
  rubric: "\nPrevious rule.\n  Preserve this example.\n",
  requiredEvidence: ["validation_report"],
  scoring: { kind: "boolean", passValue: false },
};
const current: FactoryScorerDefinition = {
  schemaVersion: 1,
  rubric: "Current rule.",
  requiredEvidence: ["validation_report", "code_diff"],
  scoring: {
    kind: "numeric",
    direction: "higher_is_better",
    min: 0,
    max: 100,
    passThreshold: 80,
    failThreshold: 60,
  },
};
const latest = { id: latestId, revision_number: 2, definition: current };
const previous = { id: historicalId, revision_number: 1, definition: historical };
const factoryOption = { id: factoryId, name: "Release", status: "active", isDefault: true };
const ownerScope = {
  workspaceId,
  factories: [factoryOption],
  factory: factoryOption,
  canEdit: true,
  canBind: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.loadScorerPageScope.mockResolvedValue(ownerScope);
  mocks.loadScorerDetail.mockResolvedValue({
    scorer,
    latest,
    selected: previous,
    inRelease: { id: historicalId, revision_number: 1 },
    activationNumber: 4,
    activePins: [historicalId],
    revisions: [latest, previous],
    nextBeforeRevisionNumber: null,
  });
});
afterEach(cleanup);

function readDetail(revision?: string, before?: string, published?: string) {
  return ScorerDetailPage({
    params: Promise.resolve({ workspaceSlug: "acme", scorerId }),
    searchParams: Promise.resolve({ factory: factoryId, revision, before, published }),
  });
}

function readByRevision() {
  return ScorersPage({
    params: Promise.resolve({ workspaceSlug: "acme" }),
    searchParams: Promise.resolve({ factory: factoryId, revision: historicalId }),
  });
}

function bar() {
  return within(document.getElementById("scorer-status")!);
}

function savedNotice() {
  return bar()
    .getByText(/saved\./)
    .closest("p");
}

it("shows the revision in the release beside the history and edits from the latest", async () => {
  const { container } = render(await readDetail());
  expect(mocks.loadScorerDetail).toHaveBeenCalledWith(ownerScope, {
    scorerId,
    revisionId: undefined,
    before: undefined,
  });
  const history = within(document.getElementById("revision-history")!);
  expect(history.getByRole("heading", { name: "Revision 1" })).toBeVisible();
  expect(history.getByText(/In release · results shown above/)).toBeVisible();
  expect(container.querySelector("#revision-history pre")?.textContent).toBe(historical.rubric);
  expect(history.getByText("Latest")).toBeVisible();
  expect(history.getByText("In release #4")).toBeVisible();
  expect(
    history.queryByRole("link", { name: "Pin revision 1 in Runtime & Releases" }),
  ).not.toBeInTheDocument();

  const rubricSection = within(document.getElementById("draft-rubric")!);
  expect(rubricSection.getByRole("heading", { name: "Revision 2" })).toBeVisible();
  expect(rubricSection.getByRole("textbox", { name: "Rubric" })).toHaveValue(current.rubric);
  expect(rubricSection.getByText("Not in release")).toBeVisible();
  expect(rubricSection.getByText("Score of 80 or above")).toBeVisible();
  expect(
    rubricSection.getByText("Validation report or code diff missing or withheld"),
  ).toBeVisible();
  expect(rubricSection.getByRole("button", { name: "Save revision" })).toBeDisabled();

  expect(bar().getByRole("link", { name: "Revision 1" })).toHaveAttribute(
    "href",
    `/w/acme/definition?factory=${factoryId}`,
  );
  expect(bar().getByText("· not in release")).toBeVisible();
  expect(bar().getByText("No unsaved edits")).toBeVisible();
  const pin = bar().getByRole("link", { name: "Pin revision 2 in Runtime & Releases" });
  expect(pin.getAttribute("href")).toContain(`scorerRevision=${latestId}`);
  expect(pin).toHaveClass("ui-button-primary");
  expect(screen.queryByRole("link", { name: "Edit latest rubric" })).not.toBeInTheDocument();
  for (const link of screen.getAllByRole("link", { name: "Revision history" }))
    expect(link).toHaveAttribute("href", "#revision-history");

  fireEvent.change(rubricSection.getByRole("textbox", { name: "Rubric" }), {
    target: { value: "Edited rule." },
  });
  expect(bar().getByRole("link", { name: "Unsaved edits" })).toHaveAttribute(
    "href",
    "#draft-rubric",
  );
  expect(pin).not.toHaveClass("ui-button-primary");
  const save = rubricSection.getByRole("button", { name: "Save revision" });
  expect(save).toBeEnabled();
  expect(save).toHaveClass("ui-button-primary");
  expect(
    within(screen.getByRole("navigation", { name: "On this page" })).getByRole("link", {
      name: "Rubric Edited",
    }),
  ).toHaveAttribute("href", "#draft-rubric");
});

it("says why a revision outside the release has no results and links both fixes", async () => {
  mocks.loadScorerDetail.mockResolvedValue({
    scorer,
    latest,
    selected: latest,
    inRelease: { id: historicalId, revision_number: 1 },
    activationNumber: 4,
    activePins: [historicalId],
    revisions: [latest, previous],
    nextBeforeRevisionNumber: null,
  });
  render(await readDetail(latestId, undefined, latestId));
  expect(savedNotice()).toHaveTextContent(
    "Revision 2 saved. Runs are still scored with revision 1 until a release pins revision 2.",
  );
  const trends = within(document.getElementById("scorer-trends")!);
  expect(
    trends.getByText(
      "Revision 2, not in release. Passes at 80 or above, fails at 60 or below. Reads validation report, code diff.",
    ),
  ).toBeVisible();
  expect(
    within(document.getElementById("revision-history")!).queryByRole("heading", {
      name: "Revision 2",
    }),
  ).not.toBeInTheDocument();
  expect(screen.getAllByRole("heading", { name: "Revision 2" })).toHaveLength(1);
});

it("opens a new scorer with nothing in the release and the pin as the one next step", async () => {
  const first = { ...latest, revision_number: 1 };
  mocks.loadScorerDetail.mockResolvedValue({
    scorer,
    latest: first,
    selected: first,
    inRelease: null,
    activationNumber: 3,
    activePins: [],
    revisions: [first],
    nextBeforeRevisionNumber: null,
  });
  render(await readDetail(undefined, undefined, latestId));
  expect(bar().getByText("None, nothing is scored yet")).toBeVisible();
  expect(savedNotice()).toHaveTextContent(
    "Revision 1 saved. Nothing is scored until a release pins it.",
  );
  expect(bar().getByRole("link", { name: "Pin revision 1 in Runtime & Releases" })).toHaveClass(
    "ui-button-primary",
  );
  expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
});

it("keeps a dirty draft and its original revision when history paging discovers a newer revision", async () => {
  const newer = {
    id: "9f300000-0000-4000-8000-000000000006",
    revision_number: 3,
    definition: current,
  };
  const originalPage = {
    scorer,
    activePins: [],
    activationNumber: null,
    inRelease: null,
    selected: latest,
    latest,
    revisions: [latest],
    nextBeforeRevisionNumber: 2,
  };
  mocks.loadScorerDetail.mockResolvedValueOnce(originalPage);
  const { rerender } = render(await readDetail(latestId));
  const rubric = screen.getByRole("textbox", { name: "Rubric" });
  fireEvent.change(rubric, { target: { value: "Unsaved rule" } });

  mocks.loadScorerDetail
    .mockResolvedValueOnce({
      ...originalPage,
      latest: newer,
      revisions: [previous],
      nextBeforeRevisionNumber: null,
    })
    .mockResolvedValueOnce({ ...originalPage, latest: newer, revisions: [newer, latest] });
  for (const [name, before] of [
    ["Older revisions", "2"],
    ["Latest revisions", null],
  ] as const) {
    const url = new URL(screen.getByRole<HTMLAnchorElement>("link", { name }).href);
    expect(url.searchParams.get("revision")).toBe(latestId);
    expect(url.searchParams.get("before")).toBe(before);
    rerender(await readDetail(latestId, before ?? undefined));
    const rubricSection = within(document.getElementById("draft-rubric")!);
    expect(rubricSection.getByRole("heading", { name: "Revision 2" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Rubric" })).toBe(rubric);
    expect(rubric).toHaveValue("Unsaved rule");
    expect(screen.getByRole("button", { name: "Save revision" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Copy edits" })).toBeVisible();
  }
});

it("resets the rubric editor when its edits are discarded to open another revision", async () => {
  render(<PortalRootProvider>{await readDetail()}</PortalRootProvider>);
  const rubric = screen.getByRole("textbox", { name: "Rubric" });
  fireEvent.change(rubric, { target: { value: "Edited rule." } });
  expect(bar().getByRole("link", { name: "Unsaved edits" })).toBeVisible();

  fireEvent.click(
    within(screen.getByRole("list", { name: "Revisions" })).getByRole("link", {
      name: "Revision 1",
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));

  expect(rubric).toHaveValue(current.rubric);
  expect(bar().getByText("No unsaved edits")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save revision" })).toBeDisabled();
});

it("ties the saved notice to the saved revision, whatever is latest or pinned now", async () => {
  const newer = {
    id: "9f300000-0000-4000-8000-000000000006",
    revision_number: 3,
    definition: current,
  };
  const page = {
    scorer,
    latest,
    selected: latest,
    inRelease: { id: latestId, revision_number: 2 },
    activationNumber: 5,
    activePins: [latestId],
    revisions: [latest, previous],
    nextBeforeRevisionNumber: null,
  };
  mocks.loadScorerDetail.mockResolvedValueOnce(page);
  render(await readDetail(undefined, undefined, latestId));
  expect(savedNotice()).toHaveTextContent("Revision 2 saved. It is in the release.");
  expect(savedNotice()).not.toHaveTextContent("Nothing is scored");

  cleanup();
  mocks.loadScorerDetail.mockResolvedValueOnce({
    ...page,
    latest: newer,
    inRelease: { id: historicalId, revision_number: 1 },
    activePins: [historicalId],
    revisions: [newer, latest, previous],
  });
  render(await readDetail(undefined, undefined, latestId));
  expect(savedNotice()).toHaveTextContent(
    "Revision 2 saved. Runs are still scored with revision 1 until a release pins revision 2. Revision 3 has been saved since.",
  );
  const show = within(savedNotice()!).getByRole("link", { name: "Show revision 2" });
  expect(
    new URL(show.getAttribute("href")!, "https://wallie.test").searchParams.get("revision"),
  ).toBe(latestId);
});

it("names the saved revision when newer saves have pushed it off the history page", async () => {
  const newer = {
    id: "9f300000-0000-4000-8000-000000000006",
    revision_number: 3,
    definition: current,
  };
  mocks.loadScorerDetail.mockResolvedValue({
    scorer,
    latest: newer,
    selected: newer,
    inRelease: null,
    activationNumber: 5,
    activePins: [],
    revisions: [newer],
    nextBeforeRevisionNumber: 3,
  });
  mocks.readSavedScorerRevision.mockResolvedValue({ id: latestId, revision_number: 2 });
  render(await readDetail(undefined, undefined, latestId.toUpperCase()));
  expect(mocks.readSavedScorerRevision).toHaveBeenCalledWith(ownerScope, {
    scorerId,
    revisionId: latestId,
  });
  expect(savedNotice()).toHaveTextContent(
    "Revision 2 saved. Nothing is scored until a release pins it. Revision 3 has been saved since.",
  );
  expect(within(savedNotice()!).getByRole("link", { name: "Show revision 2" })).toBeVisible();

  // Not this scorer's revision, or not an id at all: no notice, and nothing read for the latter.
  cleanup();
  mocks.readSavedScorerRevision.mockClear();
  mocks.readSavedScorerRevision.mockResolvedValue(null);
  render(await readDetail(undefined, undefined, historicalId));
  expect(mocks.readSavedScorerRevision).toHaveBeenCalledOnce();
  expect(bar().queryByText(/saved\./)).toBeNull();
  cleanup();
  mocks.readSavedScorerRevision.mockClear();
  render(await readDetail(undefined, undefined, "not-an-id"));
  expect(mocks.readSavedScorerRevision).not.toHaveBeenCalled();
  expect(bar().queryByText(/saved\./)).toBeNull();
});

const unreadRelease = {
  scorer,
  latest,
  selected: latest,
  inRelease: null,
  activationNumber: null,
  activePins: [],
  releaseUnavailable: true,
  revisions: [latest, previous],
  nextBeforeRevisionNumber: null,
};

it("keeps the scorer page and its pause control when the release cannot be read", async () => {
  mocks.loadScorerDetail.mockResolvedValue(unreadRelease);
  render(await readDetail(undefined, undefined, latestId));
  expect(bar().getByText("Unavailable")).toBeVisible();
  expect(bar().queryByText("None, nothing is scored yet")).toBeNull();
  expect(bar().queryByText("· not in release")).toBeNull();
  expect(
    bar().getByText(/Couldn’t read the release, so release status is not shown\./),
  ).toBeVisible();
  expect(bar().getByRole("link", { name: "Open Runtime & Releases" })).toHaveAttribute(
    "href",
    `/w/acme/definition?factory=${factoryId}`,
  );
  expect(savedNotice()).toHaveTextContent(/^Revision 2 saved\.$/);
  expect(screen.queryByRole("link", { name: /^Pin revision/ })).toBeNull();
  expect(screen.queryByText(/not in release|Not in release|not in a release/)).toBeNull();
  expect(
    within(document.getElementById("scorer-trends")!).getByText(
      "Revision 2. Passes at 80 or above, fails at 60 or below. Reads validation report, code diff.",
    ),
  ).toBeVisible();
  expect(document.getElementById("scorer-health")).toBeInTheDocument();
});

it("asks before the release link leaves unsaved rubric edits behind", async () => {
  mocks.loadScorerDetail.mockResolvedValue(unreadRelease);
  render(<PortalRootProvider>{await readDetail()}</PortalRootProvider>);
  const rubric = screen.getByRole("textbox", { name: "Rubric" });
  fireEvent.change(rubric, { target: { value: "Edited rule." } });

  fireEvent.click(bar().getByRole("link", { name: "Open Runtime & Releases" }));
  expect(await screen.findByRole("button", { name: "Discard changes" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(rubric).toHaveValue("Edited rule.");
  expect(bar().getByRole("link", { name: "Unsaved edits" })).toBeVisible();
});

it("gives a read-only member the latest rubric as text and no authoring or pin controls", async () => {
  mocks.loadScorerPageScope.mockResolvedValue({ ...ownerScope, canEdit: false, canBind: false });
  mocks.loadScorerDetail.mockResolvedValue({
    scorer,
    latest,
    selected: latest,
    inRelease: null,
    activationNumber: null,
    activePins: [],
    revisions: [latest],
  });
  render(await readDetail(latestId));
  const rubricSection = within(document.getElementById("draft-rubric")!);
  expect(rubricSection.getByRole("heading", { name: "Revision 2" })).toBeVisible();
  expect(rubricSection.getByText(current.rubric)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Rubric" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Pin revision .*/ })).not.toBeInTheDocument();
  expect(bar().getByText("Read only")).toBeVisible();
  expect(
    within(document.getElementById("scorer-trends")!).queryByRole("link", { name: /Pin/ }),
  ).not.toBeInTheDocument();
});

it("builds New scorer as five steps with the presets open and the chosen one marked", async () => {
  render(
    await ScorersPage({
      params: Promise.resolve({ workspaceSlug: "acme" }),
      searchParams: Promise.resolve({ factory: factoryId, preset: "verification-v1", q: "x" }),
    }),
  );
  expect(
    screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent),
  ).toEqual(["1Start from", "2Name", "3Evidence and scoring", "4Rubric", "5Save"]);
  const options = within(screen.getByRole("list", { name: "Start from" }));
  expect(options.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "Blank",
    "Correctness",
    "Verification",
    "Scope",
    "Redundant tests and scaffolding",
  ]);
  expect(options.getByRole("link", { name: "Verification" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect(options.getByRole("link", { name: "Blank" })).toHaveAttribute(
    "href",
    `/w/acme/scorers?factory=${factoryId}&q=x&preset=blank#new-scorer`,
  );
  expect(screen.getByLabelText("Identifier")).toBeVisible();
  expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create scorer" })).toHaveClass("ui-button-primary");
  expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "New scorer", level: 1 })).toHaveAttribute(
    "id",
    "new-scorer",
  );
});

it("redirects an exact revision link only after finding its owner in the selected factory", async () => {
  mocks.readScorerRevisionOwner.mockResolvedValueOnce(scorerId).mockResolvedValueOnce(null);
  await expect(readByRevision()).rejects.toThrow("Redirected");
  expect(mocks.readScorerRevisionOwner).toHaveBeenCalledWith(ownerScope, historicalId);
  expect(mocks.redirect).toHaveBeenCalledWith(
    `/w/acme/scorers/${scorerId}?factory=${factoryId}&revision=${historicalId}`,
  );
  await expect(readByRevision()).rejects.toThrow("Not found");
  expect(mocks.redirect).toHaveBeenCalledTimes(1);
});

function readDirectory(query: Record<string, string | string[]> = {}) {
  return ScorersPage({
    params: Promise.resolve({ workspaceSlug: "acme" }),
    searchParams: Promise.resolve({ factory: factoryId, ...query }),
  });
}

const directoryRow = (
  id: string,
  name: string,
  slug: string,
  revision: [string, number] | null,
) => ({
  id,
  name,
  slug,
  latestRevision: revision ? { id: revision[0], revision_number: revision[1] } : null,
  requirements: { evidence: ["validation_report", "code_diff"], scale: "numeric" },
});

it("lists each scorer with its release state and the pin a waiting revision needs", async () => {
  const pinnedId = "9f300000-0000-4000-8000-000000000011";
  const waitingId = "9f300000-0000-4000-8000-000000000012";
  const otherId = "9f300000-0000-4000-8000-000000000013";
  mocks.searchFactoryScorers.mockResolvedValue({
    scorers: [
      directoryRow(scorerId, "Release quality", "release-quality", [waitingId, 3]),
      directoryRow(otherId, "Scope", "scope", [pinnedId, 1]),
      directoryRow(historicalId, "Draft only", "draft-only", [latestId, 1]),
    ],
    nextAfterId: otherId,
  });
  mocks.loadScorerReleaseState.mockResolvedValue({
    activationNumber: 7,
    pinned: new Map([
      [scorerId, { id: previous.id, revision_number: 2 }],
      [otherId, { id: pinnedId, revision_number: 1 }],
    ]),
  });
  render(await readDirectory());

  const list = screen.getByRole("region", { name: "Factory scorers" });
  const [quality, scope, draft] = within(list).getAllByRole("listitem");
  expect(quality).toHaveTextContent("In release #7 · Revision 2");
  expect(quality).toHaveTextContent("Revision 3 not pinned");
  expect(quality).toHaveTextContent(
    "release-quality · Reads validation report, code diff · Numeric",
  );
  expect(
    within(quality!).getByRole("link", { name: "Pin revision 3 of Release quality" }),
  ).toHaveAttribute("href", `/w/acme/definition?factory=${factoryId}&scorerRevision=${waitingId}`);
  expect(scope).toHaveTextContent("In release #7 · Revision 1");
  expect(scope).not.toHaveTextContent("not pinned");
  expect(within(scope!).queryByRole("link", { name: /^Pin revision/ })).toBeNull();
  expect(draft).toHaveTextContent("Not in release");
  expect(draft).toHaveTextContent("Revision 1 not pinned");

  expect(
    screen.getByRole("searchbox", { name: "Search scorers by name or identifier" }),
  ).toBeVisible();
  expect(within(list).getByRole("link", { name: "More scorers" })).toBeVisible();
  const create = screen.getByRole("link", { name: "New scorer" });
  expect(create).not.toHaveClass("ui-button-primary");
  expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(0);
  expect(mocks.loadScorerReleaseState).toHaveBeenCalledWith(ownerScope, [
    scorerId,
    otherId,
    historicalId,
  ]);
});

it("keeps the list when the release cannot be read and hides pins from members who cannot pin", async () => {
  mocks.loadScorerPageScope.mockResolvedValue({ ...ownerScope, canBind: false });
  mocks.searchFactoryScorers.mockResolvedValue({
    scorers: [directoryRow(scorerId, "Release quality", "release-quality", [latestId, 2])],
    nextAfterId: null,
  });
  mocks.loadScorerReleaseState.mockResolvedValue({ activationNumber: 2, pinned: new Map() });
  render(await readDirectory());
  expect(screen.getByText("Revision 2 not pinned")).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Pin revision/ })).toBeNull();

  cleanup();
  mocks.loadScorerReleaseState.mockResolvedValue(null);
  render(await readDirectory());
  expect(screen.getByRole("link", { name: "Release quality" })).toBeVisible();
  expect(screen.queryByText(/in release|not pinned/i)).toBeNull();
  expect(
    screen.getByText(/Couldn’t read the release, so release status is not shown\./),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Open Runtime & Releases" })).toHaveAttribute(
    "href",
    `/w/acme/definition?factory=${factoryId}`,
  );
});

it("never offers a revision older than the one in the release", async () => {
  mocks.searchFactoryScorers.mockResolvedValue({
    scorers: [directoryRow(scorerId, "Release quality", "release-quality", [historicalId, 1])],
    nextAfterId: null,
  });
  mocks.loadScorerReleaseState.mockResolvedValue({
    activationNumber: 8,
    pinned: new Map([[scorerId, { id: latestId, revision_number: 2 }]]),
  });
  render(await readDirectory());
  expect(screen.getByText("In release #8 · Revision 2")).toBeVisible();
  expect(screen.queryByText(/not pinned/)).toBeNull();
  expect(screen.queryByRole("link", { name: /^Pin revision/ })).toBeNull();
});

it("says when a search or page has no scorers", async () => {
  mocks.searchFactoryScorers.mockResolvedValue({ scorers: [], nextAfterId: null });
  render(await readDirectory({ q: "missing" }));
  expect(screen.getByRole("region", { name: "Factory scorers" })).toHaveTextContent(
    "No scorers match this search.",
  );
  expect(screen.getByRole("link", { name: "Clear search" })).toBeVisible();
  expect(mocks.loadScorerReleaseState).not.toHaveBeenCalled();
});

it.each([
  { after: "" },
  { after: "not-a-cursor" },
  { after: `${scorerId}0` },
  { after: [scorerId, scorerId] },
])(
  "says a page link is invalid and leads to the first page of the same search: $after",
  async ({ after }) => {
    mocks.searchFactoryScorers.mockResolvedValue({ scorers: [], nextAfterId: null });
    render(await readDirectory({ after, q: "quality" }));
    const list = screen.getByRole("region", { name: "Factory scorers" });
    expect(list).toHaveTextContent("This page link is invalid");
    expect(within(list).getByRole("link", { name: "First page" })).toHaveAttribute(
      "href",
      `/w/acme/scorers?factory=${factoryId}&q=quality`,
    );
    expect(mocks.searchFactoryScorers).not.toHaveBeenCalled();

    cleanup();
    render(await readDirectory({ after }));
    expect(screen.getByRole("region", { name: "Factory scorers" })).toHaveTextContent(
      "This page link is invalid",
    );
  },
);

it("opens an empty factory on one primary New scorer and the four presets", async () => {
  mocks.searchFactoryScorers.mockResolvedValue({ scorers: [], nextAfterId: null });
  render(await readDirectory());
  const region = within(screen.getByRole("region", { name: "Factory scorers" }));
  expect(region.getByText("No scorers in this factory yet.")).toBeVisible();
  const create = screen.getAllByRole("link", { name: "New scorer" });
  expect(create).toHaveLength(1);
  expect(create[0]).toHaveClass("ui-button-primary");
  expect(create[0]).toHaveAttribute("id", "new-scorer");
  const presets = within(screen.getByRole("region", { name: "Or start from a preset" }));
  expect(presets.getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual([
    "Use preset Correctness",
    "Use preset Verification",
    "Use preset Scope",
    "Use preset Redundant tests and scaffolding",
  ]);
  expect(presets.getByRole("link", { name: "Use preset Verification" })).toHaveAttribute(
    "href",
    `/w/acme/scorers?factory=${factoryId}&preset=verification-v1#new-scorer`,
  );
  expect(screen.queryByRole("searchbox")).toBeNull();
});

it("gives a reader an empty factory without create links", async () => {
  mocks.loadScorerPageScope.mockResolvedValue({ ...ownerScope, canEdit: false, canBind: false });
  mocks.searchFactoryScorers.mockResolvedValue({ scorers: [], nextAfterId: null });
  render(await readDirectory());
  expect(screen.getByText(/Only factory managers can create scorers/)).toBeVisible();
  expect(screen.queryByRole("link", { name: /New scorer|Use preset/ })).toBeNull();
});

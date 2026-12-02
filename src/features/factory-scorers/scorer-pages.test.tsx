// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import ScorerDetailPage from "@/app/w/[workspaceSlug]/(app)/scorers/[scorerId]/page";
import ScorersPage from "@/app/w/[workspaceSlug]/(app)/scorers/page";
import type { FactoryScorerDefinition } from "@/lib/factory-scorers/contracts";

const mocks = vi.hoisted(() => ({
  loadScorerPageScope: vi.fn(),
  loadScorerDetail: vi.fn(),
  readScorerRevisionOwner: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("@/features/factory-scorers/scorer-pages-data", () => mocks);
vi.mock("@/components/app-shell/workspace-factory-page.server", () => ({
  scopeFactoryIndex: (Page: unknown) => Page,
  WorkspaceResourceScope: () => null,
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
    `/w/acme/settings/factory-definition?factory=${factoryId}`,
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

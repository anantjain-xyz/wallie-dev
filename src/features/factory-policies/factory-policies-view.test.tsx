// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PortalRootProvider } from "@/components/ui/portal-root";
import type { FactorySettingsSnapshot } from "@/lib/factory-definitions/settings-contracts";

import { FactoryPoliciesView } from "./factory-policies-view";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/demo/policies",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams("factory=00000000-0000-4000-8000-00000000000b"),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspaceId = id(1);
const factoryId = id(11);
const pipelineId = id(7);
const draft = { id: id(2), digest: "a".repeat(64) };
const published = { id: id(5), digest: "d".repeat(64) };
const scopedSettings = `/api/workspaces/${workspaceId}/factories/${factoryId}/definition/settings`;
const retentionUrl = `/api/workspaces/${workspaceId}/factories/${factoryId}/run-retention`;
const retention = { transcriptDays: null, evidenceDays: 90, contextDays: null };

const snapshot: FactorySettingsSnapshot = {
  activationNumber: 3,
  published,
  draft,
  repositoryId: id(6),
  publishedStages: [],
  pipeline: {
    id: pipelineId,
    name: "Mobile pipeline",
    isDefault: false,
    operatingRulesMd: "",
    stages: [],
    archivedStages: [],
  },
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
  },
  executionPolicy: {
    version: 1,
    maxRepairAttempts: 2,
    maxExecutionMs: 3_600_000,
    maxTotalTokens: null,
    maxCostUsd: null,
  },
  deliveryPolicy: null,
  sandboxProvider: "vercel",
};

const holdSetting = {
  pipelineId,
  holdUntilReviewReady: false,
  settleTimeoutSeconds: 1800,
  autoRepairCi: false,
  autoRepairReviewComments: false,
  revision: 0,
  updatedAt: null,
};

function stubApi(settings: FactorySettingsSnapshot | null) {
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (path === `/api/workspaces/${workspaceId}/review-ready-hold` && init?.method === "PUT") {
      const { expectedRevision, ...body } = JSON.parse(String(init.body)) as typeof holdSetting & {
        expectedRevision: number;
      };
      return Response.json({
        setting: { ...holdSetting, ...body, revision: expectedRevision + 1 },
      });
    }
    if (path === scopedSettings) return Response.json({ snapshot: settings });
    if (path === retentionUrl && init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { retention: typeof retention };
      return Response.json({ retention: body.retention });
    }
    if (path === retentionUrl) return Response.json({ retention });
    if (path.startsWith(`/api/workspaces/${workspaceId}/review-ready-hold?`))
      return Response.json({ setting: holdSetting });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function renderPage({ isDefaultFactory = false } = {}) {
  return render(
    <FactoryPoliciesView
      factoryId={factoryId}
      factoryName="Mobile"
      factorySelection={{
        factories: [
          { id: factoryId, name: "Mobile", isDefault: isDefaultFactory, status: "active" },
        ],
        selectedValue: factoryId,
      }}
      isDefaultFactory={isDefaultFactory}
      workspaceId={workspaceId}
      workspaceSlug="demo"
    />,
    { wrapper: PortalRootProvider },
  );
}

const releasesHref = `/w/demo/settings/factory-definition?factory=${factoryId}`;

/** A Navigation API stand-in: Back leaves the page, the edited entry is `policies`. */
function stubHistory() {
  const urls = {
    back: "https://wallie.test/w/demo/sessions",
    policies: `https://wallie.test/w/demo/policies?factory=${factoryId}`,
  };
  type Key = keyof typeof urls;
  function move(key: Key) {
    history.currentEntry = { key, url: urls[key] };
    window.dispatchEvent(new PopStateEvent("popstate", { state: key }));
  }
  const history = Object.assign(new EventTarget(), {
    currentEntry: { key: "policies" as Key, url: urls.policies },
    move,
    requestTraversal(key: Key) {
      const event = Object.assign(new Event("navigate", { cancelable: true }), {
        destination: { key, url: urls[key], sameDocument: true },
        navigationType: "traverse",
      });
      if (history.dispatchEvent(event)) move(key);
      return event;
    },
    traverseTo: vi.fn((key: Key) => {
      const committed = Promise.resolve().then(() => move(key));
      return { committed, finished: committed };
    }),
  });
  vi.stubGlobal("navigation", history);
  return history;
}

async function editHoldOnly() {
  const user = userEvent.setup();
  const hold = await screen.findByRole("checkbox", {
    name: "Hold review until the pull request is review-ready",
  });
  await waitFor(() =>
    expect(document.getElementById("policies-release")).toHaveTextContent(
      "UnsavedNo unsaved edits",
    ),
  );
  await user.click(hold);
  await waitFor(() =>
    expect(document.getElementById("policies-release")).toHaveTextContent("UnsavedUnsaved edits"),
  );
  return user;
}

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Factory → Policies", () => {
  it("loads the scoped factory and labels draft and immediate blocks", async () => {
    const fetch = stubApi(snapshot);
    renderPage();

    expect(screen.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible();
    const draftSection = await screen.findByRole("region", { name: "Draft policies" });
    expect(draftSection).toHaveTextContent(
      "Saved to draft — publish in Runtime & Releases to apply.",
    );
    expect(within(draftSection).getByRole("link", { name: "Runtime & Releases" })).toHaveAttribute(
      "href",
      releasesHref,
    );
    expect(within(draftSection).getByRole("form", { name: "Execution policy" })).toBeVisible();
    expect(
      within(draftSection).getByText("Delivery requirements", { selector: "h3" }),
    ).toBeVisible();

    const hold = screen.getByRole("region", { name: "Review-ready hold" });
    expect(hold).toHaveTextContent("Applies immediately. Not part of the draft.");
    expect(hold).toHaveTextContent("Mobile pipeline");
    await within(hold).findByRole("checkbox", {
      name: "Hold review until the pull request is review-ready",
    });

    const release = document.getElementById("policies-release")!;
    expect(release).toHaveTextContent("LiveRelease #3");
    expect(release).toHaveTextContent("DraftSaved, not published");
    expect(release).toHaveTextContent("UnsavedNo unsaved edits");
    expect(within(release).getByRole("link", { name: "Review & publish draft" })).toHaveAttribute(
      "href",
      `/w/demo/settings/factory-definition?factory=${factoryId}&draft=${draft.id}&reviewActivation=3#candidate-tests`,
    );

    // The agent runtime is edited in Runtime & Releases, not here.
    expect(screen.queryByRole("textbox", { name: "Model" })).toBeNull();
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls).toContain(scopedSettings);
    expect(urls).toContain(
      `/api/workspaces/${workspaceId}/review-ready-hold?pipelineId=${pipelineId}`,
    );
    expect(urls.some((url) => url.includes("/factory-definition/settings"))).toBe(false);
    expect(urls.some((url) => url.includes("/execution-policy"))).toBe(false);
  });

  it("offers to open Runtime & Releases when nothing is drafted", async () => {
    stubApi({ ...snapshot, draft: null, published: null, activationNumber: 0 });
    renderPage();
    const release = await waitFor(() => {
      const element = document.getElementById("policies-release");
      expect(element).not.toBeNull();
      return element!;
    });
    expect(release).toHaveTextContent("LiveNothing published");
    expect(release).toHaveTextContent("DraftNo unpublished draft");
    expect(within(release).getByRole("link", { name: "Open Runtime & Releases" })).toHaveAttribute(
      "href",
      releasesHref,
    );
  });

  it.each([
    [false, false],
    [true, true],
  ])(
    "shows set-up guidance without legacy forms for a factory with no definition (default: %s)",
    async (isDefaultFactory, settingsLink) => {
      const fetch = stubApi(null);
      renderPage({ isDefaultFactory });
      expect(
        await screen.findByRole("heading", { level: 2, name: "No factory definition yet" }),
      ).toBeVisible();
      expect(screen.getByRole("link", { name: "Set up in Runtime & Releases" })).toHaveAttribute(
        "href",
        `${releasesHref}#factory-setup`,
      );
      expect(
        screen.queryByRole("link", { name: "Open workspace policies in Settings" }) !== null,
      ).toBe(settingsLink);
      expect(screen.queryByRole("form", { name: "Execution policy" })).toBeNull();
      // Retention belongs to the factory, not its definition, so it is still here.
      expect(await screen.findByRole("form", { name: "Run retention for Mobile" })).toBeVisible();
      expect(fetch.mock.calls.map(([url]) => String(url)).sort()).toEqual(
        [retentionUrl, scopedSettings].sort(),
      );
    },
  );

  it("asks before a link drops unsaved policy edits", async () => {
    stubApi(snapshot);
    renderPage();
    const repairs = await screen.findByRole("spinbutton", { name: /^Maximum repair attempts/ });
    fireEvent.change(repairs, { target: { value: "6" } });
    await waitFor(() =>
      expect(document.getElementById("policies-release")).toHaveTextContent("UnsavedUnsaved edits"),
    );

    fireEvent.click(screen.getByRole("link", { name: "Review & publish draft" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    expect(router.push).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    expect(router.push).toHaveBeenCalledWith(
      `/w/demo/settings/factory-definition?factory=${factoryId}&draft=${draft.id}&reviewActivation=3#candidate-tests`,
    );
  });

  it("counts review-ready hold edits as unsaved until they are saved or reloaded", async () => {
    stubApi(snapshot);
    const user = userEvent.setup();
    const other = { id: id(12), name: "Web", isDefault: false, status: "active" as const };
    render(
      <OverlayProvider>
        <FactoryPoliciesView
          factoryId={factoryId}
          factoryName="Mobile"
          factorySelection={{
            factories: [
              { id: factoryId, name: "Mobile", isDefault: false, status: "active" },
              other,
            ],
            selectedValue: factoryId,
          }}
          isDefaultFactory={false}
          workspaceId={workspaceId}
          workspaceSlug="demo"
        />
      </OverlayProvider>,
    );
    const status = () => document.getElementById("policies-release");
    const hold = await screen.findByRole("checkbox", {
      name: "Hold review until the pull request is review-ready",
    });
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedNo unsaved edits"));

    await user.click(hold);
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedUnsaved edits"));
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await user.click(screen.getByRole("combobox", { name: "Factory" }));
    await user.click(await screen.findByRole("option", { name: "Web" }));
    const switchDialog = await screen.findByRole("alertdialog", {
      name: "Switch factories without saving?",
    });
    await user.click(within(switchDialog).getByRole("button", { name: "Keep editing" }));
    expect(router.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: "Review & publish draft" }));
    const leaveDialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(leaveDialog).getByRole("button", { name: "Keep editing" }));
    expect(router.push).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save review-ready setting" }));
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedNo unsaved edits"));

    await user.click(hold);
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedUnsaved edits"));
    await user.click(screen.getByRole("button", { name: "Reload saved setting" }));
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedNo unsaved edits"));
  });

  it("holds browser Back on hold-only edits and replays it only after discard", async () => {
    const history = stubHistory();
    stubApi(snapshot);
    renderPage();
    const user = await editHoldOnly();
    expect(screen.queryByText(/This browser may not warn you/)).not.toBeInTheDocument();

    let traversal!: Event;
    await act(async () => {
      traversal = history.requestTraversal("back");
    });
    expect(traversal.defaultPrevented).toBe(true);
    expect(history.currentEntry.key).toBe("policies");
    let dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(history.traverseTo).not.toHaveBeenCalled();
    expect(history.currentEntry.key).toBe("policies");

    await act(async () => {
      history.requestTraversal("back");
    });
    dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(history.currentEntry.key).toBe("back"));
    expect(history.traverseTo).toHaveBeenCalledExactlyOnceWith("back");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("walks an uncancelable browser Back back to the edits and then asks", async () => {
    const history = stubHistory();
    stubApi(snapshot);
    renderPage();
    const user = await editHoldOnly();

    await act(async () => history.move("back"));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    expect(history.currentEntry.key).toBe("policies");
    expect(history.traverseTo.mock.calls).toEqual([["policies"]]);
    await user.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(history.currentEntry.key).toBe("back"));
    expect(history.traverseTo.mock.calls).toEqual([["policies"], ["back"]]);
  });

  it("warns that Back is unguarded where the browser has no Navigation API", async () => {
    stubApi(snapshot);
    renderPage();
    await editHoldOnly();
    expect(
      screen.getByText(
        "Save your edits before using Back or Forward. This browser may not warn you.",
      ),
    ).toBeInTheDocument();
  });
  it("shows this factory's run retention as an immediate setting", async () => {
    const fetch = stubApi(snapshot);
    renderPage();
    const section = await screen.findByRole("region", { name: "Run retention" });
    expect(section).toHaveAttribute("id", "run-retention");
    expect(section).toHaveTextContent("Applies immediately. Not part of the draft.");
    const form = await within(section).findByRole("form", { name: "Run retention for Mobile" });
    expect(
      within(form).getByRole("spinbutton", { name: "Validation evidence retention (days)" }),
    ).toHaveValue(90);
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls).toContain(retentionUrl);
    expect(urls.filter((url) => url.includes("/run-retention"))).toEqual([retentionUrl]);
  });

  it("counts run retention edits as unsaved until they are saved", async () => {
    stubApi(snapshot);
    const user = userEvent.setup();
    const other = { id: id(12), name: "Web", isDefault: false, status: "active" as const };
    render(
      <OverlayProvider>
        <FactoryPoliciesView
          factoryId={factoryId}
          factoryName="Mobile"
          factorySelection={{
            factories: [
              { id: factoryId, name: "Mobile", isDefault: false, status: "active" },
              other,
            ],
            selectedValue: factoryId,
          }}
          isDefaultFactory={false}
          workspaceId={workspaceId}
          workspaceSlug="demo"
        />
      </OverlayProvider>,
    );
    const status = () => document.getElementById("policies-release");
    const evidence = await screen.findByRole("spinbutton", {
      name: "Validation evidence retention (days)",
    });
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedNo unsaved edits"));

    await user.clear(evidence);
    await user.type(evidence, "120");
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedUnsaved edits"));
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await user.click(screen.getByRole("combobox", { name: "Factory" }));
    await user.click(await screen.findByRole("option", { name: "Web" }));
    const switchDialog = await screen.findByRole("alertdialog", {
      name: "Switch factories without saving?",
    });
    await user.click(within(switchDialog).getByRole("button", { name: "Keep editing" }));
    expect(router.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: "Review & publish draft" }));
    const leaveDialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(leaveDialog).getByRole("button", { name: "Keep editing" }));
    expect(router.push).not.toHaveBeenCalled();

    // A longer limit saves without the shortening confirmation.
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    await waitFor(() => expect(status()).toHaveTextContent("UnsavedNo unsaved edits"));
  });

  it("scrolls to a linked section once the settings have loaded", async () => {
    stubApi(snapshot);
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    window.history.replaceState(null, "", "#run-retention");
    try {
      renderPage();
      await screen.findByRole("region", { name: "Draft policies" });
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
      expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById("run-retention"));
    } finally {
      Element.prototype.scrollIntoView = original;
      window.history.replaceState(null, "", window.location.pathname);
    }
  });
});

// @vitest-environment jsdom

import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ArtifactPanel,
  leadingHeadingRepeatsTitle,
} from "@/features/sessions/detail/artifact-panel";
import type { SessionArtifactSummary } from "@/features/sessions/types";

const mockedNavigation = vi.hoisted(() => ({
  pathname: "/w/demo/sessions/1",
  searchParams: new URLSearchParams(),
}));

const mockedToast = vi.hoisted(() => ({
  pushToast: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockedNavigation.pathname,
  useSearchParams: () => mockedNavigation.searchParams,
}));

vi.mock("@/components/ui/toast", () => ({
  useOptionalToast: () => ({
    dismissToast: vi.fn(),
    pushToast: mockedToast.pushToast,
  }),
}));

function expectClientUrl(pathWithQuery: string) {
  expect(`${window.location.pathname}${window.location.search}`).toBe(pathWithQuery);
}

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const latestArtifact: SessionArtifactSummary = {
  createdAt: "2026-06-07T11:00:00.000Z",
  payload: "# Latest",
  stageSlug: "build",
  version: 2,
};

function metadataRow(
  overrides: Partial<{
    id: string;
    attempt: number;
    authorLabel: string;
    changesRequested: boolean;
    createdAt: string;
    stageSlug: string;
    version: number;
  }> = {},
) {
  const version = overrides.version ?? 1;
  return {
    id: overrides.id,
    attempt: overrides.attempt ?? version,
    authorLabel: overrides.authorLabel ?? "Claude Code",
    changesRequested: overrides.changesRequested ?? false,
    createdAt: overrides.createdAt ?? "2026-06-07T10:00:00.000Z",
    stageSlug: overrides.stageSlug ?? "build",
    version,
  };
}

function response(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status,
    }),
  );
}

function renderPanel(overrides: Partial<Parameters<typeof ArtifactPanel>[0]> = {}) {
  return render(
    createElement(ArtifactPanel, {
      emptyText: "No artifact recorded for this stage.",
      initialFormattedArtifact: createElement("div", null, "Latest formatted"),
      initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
      isDrafting: false,
      latestArtifact,
      loadLatest: true,
      sessionId: SESSION_ID,
      stageSlug: "build",
      ...overrides,
    }),
  );
}

describe("ArtifactPanel", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    mockedNavigation.searchParams = new URLSearchParams();
    mockedToast.pushToast.mockReset();
    window.history.replaceState(null, "", mockedNavigation.pathname);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the server-formatted latest artifact without requesting history", async () => {
    renderPanel();

    expect(screen.getByText("Latest formatted")).toBeTruthy();
    expect(screen.queryByText("# Latest")).toBeNull();
    expect(screen.getByText("v2 · Latest")).toBeTruthy();
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());
  });

  it("opens an ordinary current review on the rendered artifact without history or media reads", async () => {
    const current = { ...latestArtifact, id: "latest-artifact" };
    renderPanel({
      currentArtifactId: current.id,
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:${current.id}`,
      isAwaitingReview: true,
      latestArtifact: current,
    });

    expect(screen.getByRole("tab", { name: "Rendered", selected: true })).toBeTruthy();
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Full artifact" })).toBeNull();
    expect(screen.getByRole("button", { name: "Evidence", expanded: false })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Artifact evidence" })).toBeNull();
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());
  });

  it.each([
    { query: "", exact: true, specification: false },
    { query: "?artifactId=latest-artifact&artifactVersion=2", exact: false, specification: false },
    { query: "?browserScreenshotEvidence=1", exact: false, specification: false },
    { query: "?browserRecordingEvidence=1", exact: false, specification: false },
    { query: "", exact: false, specification: true },
  ])(
    "defaults a pinned or non-ordinary review to Rendered: %o",
    ({ query, exact, specification }) => {
      const current = { ...latestArtifact, id: "latest-artifact" };
      window.history.replaceState(null, "", mockedNavigation.pathname + query);
      mockedNavigation.searchParams = new URLSearchParams(query);
      vi.mocked(fetch).mockImplementation(() => response({ artifacts: [] }));
      renderPanel({
        currentArtifactId: current.id,
        exactArtifact: exact ? { artifactId: current.id, artifactVersion: current.version } : null,
        initialFormattedArtifactKey: `${SESSION_ID}:build:id:${current.id}`,
        isAwaitingReview: true,
        latestArtifact: current,
        specification,
      });

      expect(screen.getByRole("tab", { name: "Rendered", selected: true })).toBeTruthy();
      expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "Full artifact" })).toBeNull();
    },
  );

  it("compares revisions from the Versions tab and returns to the rendered artifact", async () => {
    const current = {
      ...latestArtifact,
      id: "latest-artifact",
      version: 3,
      payload: "# Build\n\nRefresh the board after reconnecting.\n",
    };
    const previous = {
      ...latestArtifact,
      id: "previous-artifact",
      payload: "# Build\n\nKeep the board as-is after reconnecting.\n",
    };
    const oldest = {
      ...previous,
      id: "oldest-artifact",
      version: 1,
      payload: "# Build\n\nRefresh the board manually.\n",
    };
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/reviews?")) return response({ threads: [], nextCursor: null });
      if (url.includes("/feedback-batches?")) return response({ batches: [], nextCursor: null });
      if (url.includes("artifactId=previous-artifact")) return response({ artifact: previous });
      if (url.includes("artifactId=oldest-artifact")) return response({ artifact: oldest });
      return response({
        artifacts: [
          metadataRow({ id: current.id, version: current.version }),
          metadataRow({ id: previous.id, version: previous.version }),
          metadataRow({ id: oldest.id, version: oldest.version }),
        ],
      });
    });
    renderPanel({
      currentArtifactId: current.id,
      isAwaitingReview: true,
      latestArtifact: current,
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:latest-artifact`,
    });

    expect(screen.getByRole("tab", { name: "Rendered", selected: true })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: "Compare versions" }));
    expect(await screen.findByLabelText("Source changes")).toBeTruthy();
    expect(screen.getByText("Keep the board as-is after reconnecting.")).toBeTruthy();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => String(input).includes("artifactId=previous-artifact")),
    ).toHaveLength(1);

    fireEvent.click(screen.getByLabelText("Compare version 3 with"));
    fireEvent.click(
      screen
        .getByRole("listbox", { name: "Compare version 3 with" })
        .querySelector(`[role="option"][data-value="${oldest.id}"]`) as HTMLElement,
    );
    expect(await screen.findByText("Refresh the board manually.")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Rendered" }));
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    expect(screen.getByRole("tab", { name: "Rendered", selected: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Comments", expanded: true })).toBeTruthy();
  });

  it("loads a cold current body on the Rendered tab without comparison history", async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifact: {
          ...latestArtifact,
          id: "latest-artifact",
          sanitizedHtml: "<p>Loaded current artifact</p>",
        },
      }),
    );
    renderPanel({
      currentArtifactId: "latest-artifact",
      latestArtifact: null,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    });

    expect(await screen.findByText("Loaded current artifact")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Rendered", selected: true })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("opens a shared thread on the rendered artifact", async () => {
    const query = "?artifactId=latest-artifact&artifactVersion=2&reviewThread=shared-thread";
    window.history.replaceState(null, "", mockedNavigation.pathname + query);
    mockedNavigation.searchParams = new URLSearchParams(query);
    vi.mocked(fetch).mockImplementation(() => response({ threads: [], nextCursor: null }));
    renderPanel({
      currentArtifactId: "latest-artifact",
      isAwaitingReview: true,
      latestArtifact: { ...latestArtifact, id: "latest-artifact" },
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:latest-artifact`,
    });

    expect(screen.getByRole("tab", { name: "Rendered", selected: true })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Comments", expanded: true })).toBeTruthy(),
    );
  });

  it("reports the immutable identity once a lazily fetched body is displayed", async () => {
    const onDisplayedArtifactChange = vi.fn();
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifact: {
          ...latestArtifact,
          id: "lazy-artifact",
          sanitizedHtml: "<p>Loaded review output</p>",
        },
      }),
    );
    renderPanel({
      latestArtifact: null,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
      onDisplayedArtifactChange,
    });
    expect(onDisplayedArtifactChange).toHaveBeenCalledWith(null);
    expect(await screen.findByText("Loaded review output")).toBeTruthy();
    await waitFor(() =>
      expect(onDisplayedArtifactChange).toHaveBeenLastCalledWith({
        id: "lazy-artifact",
        stageSlug: "build",
        version: 2,
      }),
    );
  });

  it("shows the artifact as loading until its formatted body arrives", async () => {
    let deliver!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    renderPanel({ initialFormattedArtifact: null, initialFormattedArtifactKey: null });

    expect(await screen.findByText("Loading artifact…")).toBeTruthy();
    expect(document.querySelector(".artifact-content")).toBeNull();

    deliver(await response({ artifact: { ...latestArtifact, sanitizedHtml: "<p>Formatted</p>" } }));
    expect(await screen.findByText("Formatted")).toBeTruthy();
    expect(screen.queryByText("Loading artifact…")).toBeNull();
  });

  it("does not reuse an SSR body for a different artifact with the same version", async () => {
    const onDisplayedArtifactChange = vi.fn();
    const original = { ...latestArtifact, id: "original-artifact" };
    const originalProps = {
      emptyText: "No artifact recorded for this stage.",
      initialFormattedArtifact: createElement("div", null, "Original formatted"),
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:original-artifact`,
      currentArtifactId: original.id,
      isDrafting: false,
      latestArtifact: original,
      loadLatest: true,
      sessionId: SESSION_ID,
      stageSlug: "build",
      onDisplayedArtifactChange,
    };
    const view = renderPanel(originalProps);
    expect(screen.getByText("Original formatted")).toBeTruthy();
    vi.mocked(fetch).mockImplementation(() =>
      response({
        artifact: {
          ...original,
          id: "replacement-artifact",
          payload: "Replacement output",
          sanitizedHtml: "<p>Replacement formatted</p>",
        },
      }),
    );
    view.rerender(
      createElement(ArtifactPanel, {
        ...originalProps,
        currentArtifactId: "replacement-artifact",
        latestArtifact: { ...original, id: "replacement-artifact", payload: "Replacement output" },
      }),
    );
    expect(screen.queryByText("Original formatted")).toBeNull();
    expect(await screen.findByText("Replacement formatted")).toBeTruthy();
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain(
      "artifactId=replacement-artifact",
    );
    await waitFor(() =>
      expect(onDisplayedArtifactChange).toHaveBeenLastCalledWith({
        id: "replacement-artifact",
        stageSlug: "build",
        version: 2,
      }),
    );
  });

  it("keeps duplicate version bodies, history selection, and Latest keyed by artifact ID", async () => {
    const current = { ...latestArtifact, id: "current-artifact", version: 1 };
    const onDisplayedArtifactChange = vi.fn();
    const onViewingHistoricalChange = vi.fn();
    vi.mocked(fetch).mockImplementation((input) =>
      String(input).includes("artifactId=historical-artifact")
        ? response({
            artifact: {
              ...current,
              id: "historical-artifact",
              payload: "Historical body",
              sanitizedHtml: "<p>Historical formatted</p>",
            },
          })
        : response({
            artifacts: [
              metadataRow({
                id: "historical-artifact",
                version: 1,
                authorLabel: "Historical author",
              }),
              metadataRow({ id: current.id, version: 1, authorLabel: "Current author" }),
            ],
          }),
    );
    renderPanel({
      latestArtifact: current,
      currentArtifactId: current.id,
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:${current.id}`,
      onDisplayedArtifactChange,
      onViewingHistoricalChange,
    });
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    const historical = await screen.findByRole("button", { name: /Version 1.*Historical author/i });
    expect(screen.getAllByRole("button", { name: /Version 1/i })).toHaveLength(2);
    expect(screen.getAllByText(/· Latest/)).toHaveLength(1);
    fireEvent.click(historical);
    expect(await screen.findByText("Historical formatted")).toBeTruthy();
    expect(screen.queryByText("Latest formatted")).toBeNull();
    await waitFor(() =>
      expect(onDisplayedArtifactChange).toHaveBeenLastCalledWith({
        id: "historical-artifact",
        stageSlug: "build",
        version: 1,
      }),
    );
    expect(onViewingHistoricalChange).toHaveBeenLastCalledWith(true);
    expect(new URLSearchParams(window.location.search).get("artifactId")).toBe(
      "historical-artifact",
    );
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Version 1.*Current author/i }));
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    await waitFor(() =>
      expect(onDisplayedArtifactChange).toHaveBeenLastCalledWith({
        id: current.id,
        stageSlug: "build",
        version: 1,
      }),
    );
    expect(onViewingHistoricalChange).toHaveBeenLastCalledWith(false);
    expect(new URLSearchParams(window.location.search).has("artifactId")).toBe(false);
    expect(
      vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("artifactId=")),
    ).toHaveLength(1);
  });

  it("opens provenance on demand for the exact deep-linked artifact and resets it when switching", async () => {
    const user = userEvent.setup();
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const runId = "33333333-3333-4333-8333-333333333333";
    const current = { ...latestArtifact, id: "44444444-4444-4444-8444-444444444444" };
    const historical = {
      ...current,
      id: "55555555-5555-4555-8555-555555555555",
      sanitizedHtml: "<p>Historical artifact body</p>",
    };
    const artifactApi = `/api/sessions/${SESSION_ID}/artifacts`;
    const selectedBodyUrl = `${artifactApi}?stage=build&artifactId=${historical.id}`;
    const historicalProvenanceUrl = `${artifactApi}/${historical.id}/provenance`;
    const currentProvenanceUrl = `${artifactApi}/${current.id}/provenance`;
    const historyUrl = `${artifactApi}?stage=build`;
    const historicalProofsUrl = `/api/sessions/${SESSION_ID}/validation-evidence?artifactId=${historical.id}`;
    const currentProofsUrl = `/api/sessions/${SESSION_ID}/validation-evidence?artifactId=${current.id}`;
    const historicalItemUrl = `/api/workspaces/${workspaceId}/runs/${runId}/artifacts/stage_markdown/${historical.id}`;
    const query = `?artifactStage=build&artifactVersion=${historical.version}&artifactId=${historical.id}`;
    window.history.replaceState(null, "", mockedNavigation.pathname + query);
    mockedNavigation.searchParams = new URLSearchParams(query);
    vi.mocked(fetch).mockImplementation((input) => {
      switch (String(input)) {
        case selectedBodyUrl:
          return response({ artifact: historical });
        case historicalProvenanceUrl:
          return response({ workspaceId, workspaceSlug: "demo", runId });
        case historicalProofsUrl:
        case currentProofsUrl:
          return response({ visualProofs: [] });
        case currentProvenanceUrl:
          return response({ workspaceId, workspaceSlug: "demo", runId: null });
        case historicalItemUrl:
          return response({
            artifact: {
              id: historical.id,
              kind: "stage_markdown",
              label: "build v2",
              digest: { algorithm: "sha256", value: "a".repeat(64) },
              contentType: "text/markdown",
              sizeBytes: 32,
              availability: "available",
              downloadable: true,
              producer: { runId, sessionId: SESSION_ID, attemptCount: 2 },
              checkpoint: { runId, commitSha: "b".repeat(40) },
              validation: null,
              recordedAt: historical.createdAt,
            },
          });
        case historyUrl:
          return response({
            artifacts: [
              metadataRow({
                id: current.id,
                version: current.version,
                authorLabel: "Current author",
              }),
              metadataRow({
                id: historical.id,
                version: historical.version,
                authorLabel: "Historical author",
              }),
            ],
          });
        default:
          return response({ error: "Unexpected request" }, 500);
      }
    });
    const calls = () => vi.mocked(fetch).mock.calls.map(([input]) => String(input));

    renderPanel({
      latestArtifact: current,
      currentArtifactId: current.id,
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:${current.id}`,
    });
    expect(await screen.findByText("Historical artifact body")).toBeTruthy();
    expect(calls()).toEqual([selectedBodyUrl]);
    const evidence = screen.getByRole("button", { name: "Evidence", expanded: false });
    evidence.focus();
    await user.keyboard("{Enter}");
    // Visual proofs open with the evidence panel; provenance stays on demand.
    expect(calls()).toEqual([selectedBodyUrl, historicalProofsUrl]);
    const inspector = screen.getByRole("button", {
      name: "Show artifact provenance",
      expanded: false,
    });
    inspector.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(calls()).toEqual([
        selectedBodyUrl,
        historicalProofsUrl,
        historicalProvenanceUrl,
        historicalItemUrl,
      ]),
    );

    await user.click(screen.getByRole("tab", { name: "Versions" }));
    await user.click(await screen.findByRole("button", { name: /Version 2.*Current author/i }));
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    expect(calls()).toEqual([
      selectedBodyUrl,
      historicalProofsUrl,
      historicalProvenanceUrl,
      historicalItemUrl,
      historyUrl,
    ]);
    await user.click(screen.getByRole("button", { name: "Evidence", expanded: false }));
    await user.click(
      screen.getByRole("button", { name: "Show artifact provenance", expanded: false }),
    );
    await waitFor(() =>
      expect(calls()).toEqual([
        selectedBodyUrl,
        historicalProofsUrl,
        historicalProvenanceUrl,
        historicalItemUrl,
        historyUrl,
        currentProofsUrl,
        currentProvenanceUrl,
      ]),
    );
  });

  it("clears cached current output when current artifact authority becomes unavailable", async () => {
    const current = { ...latestArtifact, id: "current-artifact" };
    const props = {
      latestArtifact: current,
      currentArtifactId: current.id,
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:${current.id}`,
    };
    const view = renderPanel(props);
    expect(screen.getByText("Latest formatted")).toBeTruthy();
    view.rerender(
      createElement(ArtifactPanel, {
        ...props,
        currentArtifactId: null,
        latestArtifact: null,
        emptyText: "No artifact",
        initialFormattedArtifact: createElement("p", null, "Latest formatted"),
        isDrafting: false,
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );
    expect(screen.queryByText("Latest formatted")).toBeNull();
    expect(await screen.findByText(/couldn’t confirm the current artifact/i)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("loads metadata once on demand and does not mount Markdown trees in Versions", async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifacts: [
          metadataRow({
            authorLabel: "Claude Code (opus)",
            createdAt: latestArtifact.createdAt,
            version: 2,
          }),
          metadataRow({ changesRequested: true, version: 1 }),
        ],
      }),
    );

    fireEvent.click(renderPanel().getByRole("tab", { name: "Versions" }));
    expect(await screen.findByRole("button", { name: /Version 1/i })).toBeTruthy();
    expect(screen.getByText("Changes requested")).toBeTruthy();
    expect(screen.getByText("Claude Code (opus)")).toBeTruthy();
    expect(screen.queryByText("Latest formatted")).toBeNull();
    expect(screen.queryByText("# Latest")).toBeNull();
    expect(document.querySelector(".artifact-content")).toBeNull();
    expect(document.querySelector("[dangerouslySetInnerHTML]")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).not.toContain("version=");
  });

  it("selecting a version updates the URL, heading, and Rendered body only", async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      )
      .mockImplementationOnce(() =>
        response({
          artifact: {
            createdAt: "2026-06-07T10:00:00.000Z",
            payload: "# Earlier",
            sanitizedHtml:
              '<div class="artifact-content"><h1 class="artifact-heading-1">Earlier</h1></div>',
            stageSlug: "build",
            version: 1,
          },
        }),
      );

    fireEvent.click(renderPanel().getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Version 1/i }));

    expectClientUrl("/w/demo/sessions/1?artifactVersion=1&artifactStage=build");
    expect(screen.getByRole("tab", { name: "Rendered" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Rendered" })),
    );
    expect(await screen.findByText("Earlier")).toBeTruthy();
    expect(screen.getByText("v1 · Historical")).toBeTruthy();
    expect(
      document.querySelectorAll(".artifact-content, .artifact-heading-1").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Latest formatted")).toBeNull();
  });

  it("supports keyboard tab selection plus failure, retry, and empty states", async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(() => response({ error: "History unavailable" }, 500))
      .mockImplementationOnce(() => response({ artifacts: [] }));

    renderPanel();
    const artifactTab = screen.getByRole("tab", { name: "Rendered" });
    artifactTab.focus();
    fireEvent.keyDown(artifactTab, { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("tab", { name: "Markdown" }), { key: "ArrowRight" });

    expect(screen.getByRole("tab", { name: "Versions" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect((await screen.findByRole("alert")).textContent).toContain("History unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No artifact versions recorded for this stage.")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("aborts stale history requests when the selected stage changes", async () => {
    let firstSignal: AbortSignal | undefined;
    vi.mocked(fetch)
      .mockImplementationOnce((_input, init) => {
        firstSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => undefined);
      })
      .mockImplementationOnce(() => response({ artifacts: [] }));

    const view = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        // The reset signal is authoritative even if an artifact deletion event
        // has not yet removed the stale summary from parent state.
        latestArtifact,
        loadLatest: false,
        sessionId: SESSION_ID,
        stageSlug: "land",
      }),
    );

    await waitFor(() => expect(firstSignal?.aborted).toBe(true));
  });

  it("shows a same-stage latest artifact supplied by refreshed server props", async () => {
    const view = renderPanel();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Third formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:3`,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: "# Third",
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    expect(await screen.findByText("Third formatted")).toBeTruthy();
    expect(screen.queryByText("Latest formatted")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reconciles cached metadata when realtime props add a version", async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      )
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({
              authorLabel: "Codex (gpt-5)",
              createdAt: "2026-06-07T12:00:00.000Z",
              version: 3,
            }),
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      );
    const view = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 1/i });
    fireEvent.click(screen.getByRole("tab", { name: "Rendered" }));

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    expect(await screen.findByText(/"newest": true/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(await screen.findByRole("button", { name: /Version 3/i })).toBeTruthy();
    // Invalidate synthesized "Agent" metadata and refetch authoritative author labels.
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Codex (gpt-5)")).toBeTruthy();
  });

  it("delays authoritative metadata refetch until drafting ends", async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      )
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({
              authorLabel: "Codex (gpt-5)",
              createdAt: "2026-06-07T12:00:00.000Z",
              version: 3,
            }),
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      );

    const view = renderPanel({ isDrafting: true });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 1/i });
    fireEvent.click(screen.getByRole("tab", { name: "Rendered" }));

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: true,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(await screen.findByRole("button", { name: /Version 3/i })).toBeTruthy();
    expect(screen.getByText("Agent")).toBeTruthy();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Codex (gpt-5)")).toBeTruthy();
  });

  it("marks changes requested when rejectionCount increases", async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      }),
    );

    const view = renderPanel({ rejectionCount: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 2/i });
    expect(screen.queryByText("Changes requested")).toBeNull();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        rejectionCount: 1,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    expect(await screen.findByText("Changes requested")).toBeTruthy();
    // No immediate metadata refetch — rejection_count can precede feedback insert.
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves changes-requested when rejection lands while history is still loading", async () => {
    let resolveHistory: ((value: Response) => void) | undefined;
    const historyPromise = new Promise<Response>((resolve) => {
      resolveHistory = resolve;
    });
    vi.mocked(fetch).mockImplementationOnce(() => historyPromise);

    const view = renderPanel({ rejectionCount: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        rejectionCount: 1,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    resolveHistory?.(
      await response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      }),
    );

    expect(await screen.findByText("Changes requested")).toBeTruthy();
  });

  it("retries author metadata after drafting until the run success row appears", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(fetch)
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      )
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({
              authorLabel: "Agent",
              createdAt: "2026-06-07T12:00:00.000Z",
              version: 3,
            }),
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      )
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({
              authorLabel: "Codex (gpt-5)",
              createdAt: "2026-06-07T12:00:00.000Z",
              version: 3,
            }),
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            metadataRow({ version: 1 }),
          ],
        }),
      );

    const view = renderPanel({ isDrafting: true });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 1/i });

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: true,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );
    expect(await screen.findByText("Agent")).toBeTruthy();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Agent")).toBeTruthy();

    await vi.advanceTimersByTimeAsync(350);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(await screen.findByText("Codex (gpt-5)")).toBeTruthy();
    vi.useRealTimers();
  });

  it("retries author metadata on the first Versions open after a new artifact", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("stage=build") && !url.includes("version=") && !url.includes("latest=")) {
        const callCount = vi
          .mocked(fetch)
          .mock.calls.filter(
            ([request]) =>
              String(request).includes("stage=build") &&
              !String(request).includes("version=") &&
              !String(request).includes("latest="),
          ).length;
        if (callCount <= 1) {
          return response({
            artifacts: [
              metadataRow({
                authorLabel: "Agent",
                createdAt: "2026-06-07T12:00:00.000Z",
                version: 3,
              }),
              metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            ],
          });
        }
        return response({
          artifacts: [
            metadataRow({
              authorLabel: "Codex (gpt-5)",
              createdAt: "2026-06-07T12:00:00.000Z",
              version: 3,
            }),
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          ],
        });
      }
      return response({ error: "unexpected" }, 500);
    });

    // Seed latestVersionCache via an existing artifact without ever opening Versions.
    const view = renderPanel();
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(await screen.findByText("Agent")).toBeTruthy();

    await vi.advanceTimersByTimeAsync(350);
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(
            ([request]) =>
              String(request).includes("stage=build") &&
              !String(request).includes("version=") &&
              !String(request).includes("latest="),
          ).length,
      ).toBe(2),
    );
    expect(await screen.findByText("Codex (gpt-5)")).toBeTruthy();
    vi.useRealTimers();
  });

  it("retries author metadata on an awaiting-review cold mount", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(fetch)
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({
              authorLabel: "Agent",
              createdAt: latestArtifact.createdAt,
              version: 2,
            }),
          ],
        }),
      )
      .mockImplementationOnce(() =>
        response({
          artifacts: [
            metadataRow({
              authorLabel: "Codex (gpt-5)",
              createdAt: latestArtifact.createdAt,
              version: 2,
            }),
          ],
        }),
      );

    fireEvent.click(renderPanel({ isAwaitingReview: true }).getByRole("tab", { name: "Versions" }));
    expect(await screen.findByText("Agent")).toBeTruthy();

    await vi.advanceTimersByTimeAsync(350);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Codex (gpt-5)")).toBeTruthy();
    vi.useRealTimers();
  });

  it("preserves pending author refresh across stage switches", async () => {
    let allowAuthoritativeAuthor = false;
    let buildHistoryCalls = 0;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("stage=build") && !url.includes("version=") && !url.includes("latest=")) {
        buildHistoryCalls += 1;
        if (!allowAuthoritativeAuthor) {
          return response({
            artifacts: [
              metadataRow({
                authorLabel: "Agent",
                createdAt: "2026-06-07T12:00:00.000Z",
                version: 3,
              }),
              metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
            ],
          });
        }
        return response({
          artifacts: [
            metadataRow({
              authorLabel: "Codex (gpt-5)",
              createdAt: "2026-06-07T12:00:00.000Z",
              version: 3,
            }),
            metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          ],
        });
      }
      if (url.includes("stage=plan") && !url.includes("version=") && !url.includes("latest=")) {
        return response({
          artifacts: [metadataRow({ stageSlug: "plan", version: 1 })],
        });
      }
      return response({ error: "unexpected" }, 500);
    });

    const view = renderPanel();
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(await screen.findByText("Agent")).toBeTruthy();
    const callsBeforeSwitch = buildHistoryCalls;

    // Switch away while author refresh is still pending — unmounts the keyed stage
    // panel while the parent metadata cache retains the optimistic "Agent" row.
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Plan formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:plan:1`,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T09:00:00.000Z",
          payload: "# Plan",
          stageSlug: "plan",
          version: 1,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "plan",
      }),
    );
    await waitFor(() => expect(screen.getByText("Plan formatted")).toBeTruthy());

    allowAuthoritativeAuthor = true;
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:00:00.000Z",
          payload: { newest: true },
          stageSlug: "build",
          version: 3,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await waitFor(() => expect(buildHistoryCalls).toBeGreaterThan(callsBeforeSwitch));
    expect(await screen.findByText("Codex (gpt-5)")).toBeTruthy();
  });

  it("clears the optimistic changes-requested marker when rejectionCount rolls back", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      }),
    );

    const view = renderPanel({ rejectionCount: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 2/i });

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        rejectionCount: 1,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );
    expect(await screen.findByText("Changes requested")).toBeTruthy();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        rejectionCount: 0,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    await waitFor(() => expect(screen.queryByText("Changes requested")).toBeNull());
    // The marker clears before the follow-up history effect starts its request.
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("ignores rejectionCount bumps when the prop is omitted (prior-stage panels)", async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      }),
    );

    const view = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 2/i });

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    // Rerender without rejectionCount still must not invent a marker.
    expect(screen.queryByText("Changes requested")).toBeNull();
  });

  it("applies changes-requested after returning to a stage rejected while away", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("stage=plan")) {
        return response({
          artifacts: [metadataRow({ stageSlug: "plan", version: 1 })],
        });
      }
      return response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      });
    });

    const view = renderPanel({ rejectionCount: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 2/i });
    expect(screen.queryByText("Changes requested")).toBeNull();

    // Leave the current stage — keyed panel unmounts; metadata cache stays.
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Plan formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:plan:1`,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T09:00:00.000Z",
          payload: "# Plan",
          stageSlug: "plan",
          version: 1,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "plan",
      }),
    );
    await screen.findByText("Plan formatted");

    // Reject landed on the current stage while this panel was unmounted.
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        rejectionCount: 1,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(await screen.findByText("Changes requested")).toBeTruthy();
  });

  it("refetches history when rejectionCount jumps by more than one while away", async () => {
    const v3: SessionArtifactSummary = {
      createdAt: "2026-06-07T12:00:00.000Z",
      payload: "# Latest v3",
      stageSlug: "build",
      version: 3,
    };
    let buildHistoryCalls = 0;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("stage=plan")) {
        return response({
          artifacts: [metadataRow({ stageSlug: "plan", version: 1 })],
        });
      }
      if (url.includes("stage=build") && !url.includes("version=") && !url.includes("latest=")) {
        buildHistoryCalls += 1;
        if (buildHistoryCalls === 1) {
          return response({
            artifacts: [
              metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
              metadataRow({ version: 1 }),
            ],
          });
        }
        return response({
          artifacts: [
            metadataRow({
              changesRequested: true,
              createdAt: v3.createdAt,
              version: 3,
            }),
            metadataRow({
              changesRequested: true,
              createdAt: latestArtifact.createdAt,
              version: 2,
            }),
            metadataRow({ version: 1 }),
          ],
        });
      }
      return response({ artifacts: [] });
    });

    const view = renderPanel({ rejectionCount: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 2/i });
    expect(screen.queryByText("Changes requested")).toBeNull();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Plan formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:plan:1`,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T09:00:00.000Z",
          payload: "# Plan",
          stageSlug: "plan",
          version: 1,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "plan",
      }),
    );
    await screen.findByText("Plan formatted");

    // Two rejections landed while away (v2 rejected → v3 produced → v3 rejected).
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:3`,
        isDrafting: false,
        latestArtifact: v3,
        loadLatest: true,
        rejectionCount: 2,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await screen.findByRole("button", { name: /Version 3/i });
    await waitFor(() => expect(buildHistoryCalls).toBe(2));
    expect(screen.getAllByText("Changes requested")).toHaveLength(2);
  });

  it("notifies when a historical version is selected", async () => {
    const onViewingHistoricalChange = vi.fn();
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("version=1")) {
        return response({
          artifact: {
            createdAt: "2026-06-07T10:00:00.000Z",
            payload: "# Earlier",
            sanitizedHtml: "<h1>Earlier</h1>",
            stageSlug: "build",
            version: 1,
          },
        });
      }
      return response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      });
    });

    fireEvent.click(
      renderPanel({ onViewingHistoricalChange }).getByRole("tab", { name: "Versions" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Version 1/i }));

    await waitFor(() => expect(onViewingHistoricalChange).toHaveBeenCalledWith(true));
  });

  it("keeps artifactStage when selecting Latest on a prior stage", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      }),
    );

    fireEvent.click(
      renderPanel({ persistStageInUrl: true }).getByRole("tab", { name: "Versions" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Version 2.*Latest/i }));

    expectClientUrl("/w/demo/sessions/1?artifactStage=build");
  });

  it("writes artifactStage when the timeline selects a prior stage", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      response({
        artifacts: [metadataRow({ createdAt: latestArtifact.createdAt, version: 2 })],
      }),
    );
    const view = renderPanel({ persistStageInUrl: false, stageSlug: "land" });

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement("div", null, "Latest formatted"),
        initialFormattedArtifactKey: `${SESSION_ID}:build:2`,
        isDrafting: false,
        latestArtifact,
        loadLatest: true,
        persistStageInUrl: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    await waitFor(() => expectClientUrl("/w/demo/sessions/1?artifactStage=build"));
  });

  it("clears artifactVersion and artifactStage from the URL when the selected stage changes", async () => {
    window.history.replaceState(
      null,
      "",
      "/w/demo/sessions/1?artifactVersion=1&artifactStage=build",
    );
    mockedNavigation.searchParams = new URLSearchParams("artifactVersion=1&artifactStage=build");
    vi.mocked(fetch).mockImplementation(() =>
      response({
        artifact: {
          createdAt: "2026-06-07T10:00:00.000Z",
          payload: "# Earlier",
          sanitizedHtml: "<h1>Earlier</h1>",
          stageSlug: "build",
          version: 1,
        },
      }),
    );
    const view = renderPanel();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "This stage has not started yet.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: null,
        loadLatest: false,
        sessionId: SESSION_ID,
        stageSlug: "land",
      }),
    );

    await waitFor(() => expectClientUrl("/w/demo/sessions/1"));
    expect(screen.getByText("This stage has not started yet.")).toBeTruthy();
  });

  it("keeps latest body loading independent from a selected-version fetch", async () => {
    let resolveLatest: ((value: Response) => void) | undefined;
    const latestPromise = new Promise<Response>((resolve) => {
      resolveLatest = resolve;
    });

    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("latest=true")) return latestPromise;
      if (/[?&]version=1(?:&|$)/.test(url)) {
        return response({
          artifact: {
            createdAt: "2026-06-07T10:00:00.000Z",
            payload: "# Earlier",
            sanitizedHtml: '<div class="artifact-content"><h1>Earlier</h1></div>',
            stageSlug: "plan",
            version: 1,
          },
        });
      }
      return response({
        artifacts: [metadataRow({ version: 2 }), metadataRow({ version: 1 })],
      });
    });

    renderPanel({
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
      latestArtifact: null,
      stageSlug: "plan",
    });

    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes("latest=true")),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Version 1/i }));
    expect(await screen.findByText("Earlier")).toBeTruthy();

    resolveLatest?.(
      new Response(
        JSON.stringify({
          artifact: {
            createdAt: "2026-06-07T11:00:00.000Z",
            payload: "# Plan latest",
            sanitizedHtml: '<div class="artifact-content"><h1>Plan latest</h1></div>',
            stageSlug: "plan",
            version: 2,
          },
        }),
        { headers: { "content-type": "application/json" }, status: 200 },
      ),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(await screen.findByRole("button", { name: /Version 2.*Latest/i })).toBeTruthy();
  });

  it("keeps a loaded prior-stage artifact cached when initial props omit it", async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifact: {
          createdAt: "2026-06-07T09:00:00.000Z",
          payload: "# Planned",
          sanitizedHtml: "<h1>Planned</h1>",
          stageSlug: "plan",
          version: 1,
        },
      }),
    );
    const view = renderPanel({
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
      latestArtifact: null,
      stageSlug: "plan",
    });

    expect(await screen.findByText("Planned")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: null,
        loadLatest: false,
        sessionId: SESSION_ID,
        stageSlug: "land",
      }),
    );
    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: null,
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "plan",
      }),
    );

    expect(await screen.findByText("Planned")).toBeTruthy();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  });

  it("evicts every stage body cache when artifact versions reset", async () => {
    let versionOneRequests = 0;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("version=1")) {
        versionOneRequests += 1;
        const replacement = versionOneRequests > 1;
        return response({
          artifact: {
            createdAt: replacement ? "2026-06-07T12:30:00.000Z" : "2026-06-07T10:00:00.000Z",
            payload: replacement ? "# Replacement version one" : "# Old version one",
            sanitizedHtml: replacement
              ? "<h1>Replacement version one</h1>"
              : "<h1>Old version one</h1>",
            stageSlug: "build",
            version: 1,
          },
        });
      }
      return response({
        artifacts: [
          metadataRow({ createdAt: latestArtifact.createdAt, version: 2 }),
          metadataRow({ version: 1 }),
        ],
      });
    });

    const view = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Version 1/i }));
    expect(await screen.findByText("Old version one")).toBeTruthy();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isDrafting: false,
        latestArtifact: null,
        loadLatest: false,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );
    expect(await screen.findByText("No artifact recorded for this stage.")).toBeTruthy();

    view.rerender(
      createElement(ArtifactPanel, {
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        isAwaitingReview: true,
        isDrafting: false,
        latestArtifact: {
          createdAt: "2026-06-07T12:30:00.000Z",
          payload: "# Replacement version one",
          stageSlug: "build",
          version: 1,
        },
        loadLatest: true,
        sessionId: SESSION_ID,
        stageSlug: "build",
      }),
    );

    expect(await screen.findByText("Replacement version one")).toBeTruthy();
    expect(screen.queryByText("Old version one")).toBeNull();
    expect(versionOneRequests).toBe(2);
  });

  it("keeps raw Markdown available when formatted rendering fails", async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({ error: "Formatting unavailable" }, 500),
    );
    renderPanel({ initialFormattedArtifact: null, initialFormattedArtifactKey: null });

    expect((await screen.findByRole("alert")).textContent).toContain("Formatting unavailable");
    fireEvent.click(screen.getByRole("tab", { name: "Markdown" }));
    expect(screen.getByText("# Latest")).toBeTruthy();
  });

  it("copies Markdown through the shared toast feedback system", async () => {
    let finishCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCopy = resolve;
        }),
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Markdown" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy Markdown" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# Latest"));
    expect(screen.getByRole("button", { name: "Copying…" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(mockedToast.pushToast).not.toHaveBeenCalled();
    finishCopy();
    await screen.findByRole("button", { name: "Copied" });
    expect(mockedToast.pushToast).toHaveBeenCalledWith({
      priority: "polite",
      title: "Markdown copied.",
      tone: "success",
    });
  });

  it("reports copy failure through the shared toast feedback system", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error("denied")),
      },
    });

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Markdown" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy Markdown" }));

    await waitFor(() =>
      expect(mockedToast.pushToast).toHaveBeenCalledWith({
        priority: "assertive",
        title: "Couldn’t copy Markdown. Select the text to copy it.",
        tone: "danger",
      }),
    );
  });
});

describe("phone artifact toolbar", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    mockedNavigation.searchParams = new URLSearchParams();
    window.history.replaceState(null, "", mockedNavigation.pathname);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("moves Markdown and Evidence behind one overflow control below sm", async () => {
    const current = { ...latestArtifact, id: "latest-artifact" };
    renderPanel({
      currentArtifactId: current.id,
      initialFormattedArtifactKey: `${SESSION_ID}:build:id:${current.id}`,
      latestArtifact: current,
    });

    const more = await screen.findByRole("button", { name: "More artifact tools" });
    expect(more.parentElement?.className).toContain("sm:hidden");
    expect(screen.getByRole("tab", { name: "Markdown" }).className).toContain("max-sm:hidden");
    expect(screen.getByRole("tab", { name: "Rendered" }).className).not.toContain("max-sm:hidden");
    expect(screen.getByRole("button", { name: "Evidence", expanded: false }).className).toContain(
      "max-sm:hidden",
    );
  });

  it("keeps the selected Markdown tab visible on phones", () => {
    renderPanel();
    const markdown = screen.getByRole("tab", { name: "Markdown" });
    fireEvent.click(markdown);
    expect(markdown.getAttribute("aria-selected")).toBe("true");
    expect(markdown.className).not.toContain("max-sm:hidden");
  });

  it("marks a leading H1 that repeats the session title for phones to skip", () => {
    const { container, unmount } = renderPanel({ sessionTitle: "  latest " });
    expect(container.querySelector("[data-artifact-title-repeat]")).not.toBeNull();
    unmount();
    const other = renderPanel({ sessionTitle: "Another session" });
    expect(other.container.querySelector("[data-artifact-title-repeat]")).toBeNull();
  });

  it("derives rendered artifact headings and their IDs, and clears them on Markdown", async () => {
    const onHeadingsChange = vi.fn();
    const { container } = renderPanel({
      onHeadingsChange,
      initialFormattedArtifact: createElement(
        "div",
        { className: "artifact-content" },
        createElement("h1", null, "Intro"),
        createElement("h2", null, "Setup"),
        createElement("h2", null, "Setup"),
        createElement("h5", null, "Too deep"),
      ),
    });

    await waitFor(() =>
      expect(onHeadingsChange).toHaveBeenLastCalledWith([
        { id: "artifact-section-intro", level: 1, text: "Intro" },
        { id: "artifact-section-setup", level: 2, text: "Setup" },
        { id: "artifact-section-setup-2", level: 2, text: "Setup" },
      ]),
    );
    expect(
      [...container.querySelectorAll(".artifact-content > *")].map((element) => element.id),
    ).toEqual(["artifact-section-intro", "artifact-section-setup", "artifact-section-setup-2", ""]);

    fireEvent.click(screen.getByRole("tab", { name: "Markdown" }));
    await waitFor(() => expect(onHeadingsChange).toHaveBeenLastCalledWith([]));

    fireEvent.click(screen.getByRole("tab", { name: "Rendered" }));
    await waitFor(() =>
      expect(onHeadingsChange).toHaveBeenLastCalledWith([
        { id: "artifact-section-intro", level: 1, text: "Intro" },
        { id: "artifact-section-setup", level: 2, text: "Setup" },
        { id: "artifact-section-setup-2", level: 2, text: "Setup" },
      ]),
    );
  });

  it("clears headings when switching to Versions", async () => {
    const onHeadingsChange = vi.fn();
    vi.mocked(fetch).mockImplementation(() => response({ artifacts: [] }));
    renderPanel({
      onHeadingsChange,
      initialFormattedArtifact: createElement(
        "div",
        { className: "artifact-content" },
        createElement("h1", null, "Intro"),
      ),
    });

    await waitFor(() =>
      expect(onHeadingsChange).toHaveBeenLastCalledWith([
        { id: "artifact-section-intro", level: 1, text: "Intro" },
      ]),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    await waitFor(() => expect(onHeadingsChange).toHaveBeenLastCalledWith([]));
  });

  it("extracts headings when a lazily fetched rendered body arrives", async () => {
    const onHeadingsChange = vi.fn();
    vi.mocked(fetch).mockImplementationOnce(() =>
      response({
        artifact: {
          ...latestArtifact,
          id: "lazy-heading-artifact",
          sanitizedHtml: '<div class="artifact-content"><h1>Loaded</h1><h2>Next</h2></div>',
        },
      }),
    );
    renderPanel({
      currentArtifactId: "lazy-heading-artifact",
      latestArtifact: null,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
      onHeadingsChange,
    });

    expect(await screen.findByText("Loaded")).toBeTruthy();
    await waitFor(() =>
      expect(onHeadingsChange).toHaveBeenLastCalledWith([
        { id: "artifact-section-loaded", level: 1, text: "Loaded" },
        { id: "artifact-section-next", level: 2, text: "Next" },
      ]),
    );
  });

  it("keeps the replacement stage outline when switching between cached bodies", async () => {
    const onHeadingsChange = vi.fn();
    vi.mocked(fetch).mockImplementation(() => response({ artifacts: [] }));
    const buildArtifact: SessionArtifactSummary = {
      ...latestArtifact,
      id: "build-artifact",
      payload: "# Build\n\nBuild body",
      stageSlug: "build",
    };
    const planArtifact: SessionArtifactSummary = {
      ...latestArtifact,
      id: "plan-artifact",
      payload: "# Plan\n\nPlan body",
      stageSlug: "plan",
    };
    const content = (stage: "build" | "plan") => {
      const artifact = stage === "build" ? buildArtifact : planArtifact;
      return createElement(ArtifactPanel, {
        currentArtifactId: artifact.id,
        emptyText: "No artifact recorded for this stage.",
        initialFormattedArtifact: createElement(
          "div",
          { className: "artifact-content" },
          createElement("h1", null, stage === "build" ? "Build" : "Plan"),
        ),
        initialFormattedArtifactKey: `${SESSION_ID}:${stage}:id:${artifact.id}`,
        isDrafting: false,
        latestArtifact: artifact,
        loadLatest: true,
        onHeadingsChange,
        sessionId: SESSION_ID,
        stageSlug: stage,
      });
    };
    const view = render(content("build"));

    await waitFor(() =>
      expect(onHeadingsChange).toHaveBeenLastCalledWith([
        { id: "artifact-section-build", level: 1, text: "Build" },
      ]),
    );

    view.rerender(content("plan"));
    await waitFor(() =>
      expect(onHeadingsChange).toHaveBeenLastCalledWith([
        { id: "artifact-section-plan", level: 1, text: "Plan" },
      ]),
    );
    expect(onHeadingsChange).not.toHaveBeenLastCalledWith([]);
  });
});

describe("leadingHeadingRepeatsTitle", () => {
  it.each([
    ["# Add SSO login\n\n## Problem", "Add SSO login", true],
    ["\n\n#   Add  SSO login  ##\n", "add sso login", true],
    ["    # Add SSO login", "Add SSO login", false],
    ["## Add SSO login", "Add SSO login", false],
    ["Intro\n\n# Add SSO login", "Add SSO login", false],
    ["# Add SSO login via Google", "Add SSO login", false],
    ["# Add SSO login", "", false],
    ["# Add SSO login", undefined, false],
  ])("%j vs %j -> %s", (markdown, title, expected) => {
    expect(leadingHeadingRepeatsTitle(markdown, title)).toBe(expected);
  });
});

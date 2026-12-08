// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ArtifactEvidenceInspector } from "./artifact-evidence-inspector";
import type { InspectedArtifact } from "./artifact-evidence-inspector-data";
import { BrowserScreenshotInspector } from "./browser-screenshot-evidence";
import { BrowserVideoInspector } from "./browser-video-evidence";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const runId = "33333333-3333-4333-8333-333333333333";
const artifactId = "44444444-4444-4444-8444-444444444444";
const reportId = "55555555-5555-4555-8555-555555555555";
const otherRunId = "66666666-6666-4666-8666-666666666666";
const catalogPath = `/api/workspaces/${workspaceId}/runs/${runId}/artifacts`;
const exactPath = `${catalogPath}/stage_markdown/${artifactId}`;
const reportPath = `${catalogPath}/validation_report/${reportId}`;
const provenancePath = `/api/sessions/${sessionId}/artifacts/${artifactId}/provenance`;
const runSource = { kind: "run", workspaceId, runId, artifactId } as const;
const reviewSource = { kind: "review", sessionId, artifactId } as const;

const artifact: InspectedArtifact = {
  id: artifactId,
  kind: "stage_markdown",
  label: "Release summary",
  digest: { algorithm: "sha256", value: "d".repeat(64) },
  contentType: "text/markdown",
  sizeBytes: 52,
  availability: "available",
  downloadable: true,
  producer: { runId, sessionId, attemptCount: 2 },
  checkpoint: { runId, commitSha: "c".repeat(40) },
  validation: { runId, commitSha: "c".repeat(40), treeSha: "e".repeat(40) },
  recordedAt: "2026-11-15T01:15:03.856332+00:00",
};
const report: InspectedArtifact = {
  ...artifact,
  id: reportId,
  kind: "validation_report",
  label: "Unit tests",
  contentType: "text/plain",
  availability: "recorded",
};

const proofsPath = `/api/sessions/${sessionId}/validation-evidence`;

const fetchMock = vi.fn<typeof fetch>();
// Visual proofs open with the inspector, so their listing loads on mount. It is
// answered apart from `fetchMock`, which keeps counting on-demand provenance.
const proofsMock = vi.fn<typeof fetch>();
const routedFetch: typeof fetch = (input, init) =>
  String(input).startsWith(proofsPath) ? proofsMock(input, init) : fetchMock(input, init);

function trigger() {
  return screen.getByRole("button", {
    name: /^(Run artifacts|Show artifact provenance|Hide artifact provenance)$/,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

beforeEach(() => {
  fetchMock.mockReset();
  proofsMock.mockReset();
  proofsMock.mockImplementation(async () => Response.json({ visualProofs: [] }));
  vi.stubGlobal("fetch", routedFetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ["Browser screenshots", BrowserScreenshotInspector, "Screenshot evidence is unavailable."],
  ["Browser recordings", BrowserVideoInspector, "Recording evidence is unavailable."],
] as const)(
  "keeps %s lazy, standalone, and pinned to the Trial attempt",
  async (label, Inspector, message) => {
    const user = userEvent.setup();
    const trial = {
      endpoint: "/api/trials/example/media/output",
      side: "output",
      runId,
      attemptCount: 2,
      commitSha: "c".repeat(40),
      treeSha: "e".repeat(40),
    } as const;
    fetchMock.mockResolvedValueOnce(
      Response.json({
        browserEvidence: [
          { ...trial, attemptCount: 3, createdAt: artifact.recordedAt, records: [] },
        ],
      }),
    );
    render(<Inspector trial={trial} />);
    const control = screen.getByRole("button", { name: label });
    expect(control.classList.contains("ui-button")).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard("{Enter}");
    await screen.findByText(message);
    expect(document.activeElement).toBe(control);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([trial.endpoint]);
  },
);

describe("artifact provenance inspector", () => {
  it("opens the same immutable artifact from a run or review without loading history", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ artifact }));
    const { rerender } = render(<ArtifactEvidenceInspector source={runSource} />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger());
    const output = await screen.findByText("Release summary");
    expect(output.textContent).toBe("Release summary");
    expect(screen.getByText("Agent-authored output")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download file" })).toBeTruthy();
    expect(screen.queryByText(artifactId)).toBeNull();
    expect(screen.queryByText("d".repeat(64))).toBeNull();
    expect(screen.queryByText("e".repeat(40))).toBeNull();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([exactPath]);

    fetchMock
      .mockResolvedValueOnce(Response.json({ workspaceId, workspaceSlug: "demo", runId }))
      .mockResolvedValueOnce(Response.json({ artifact }));
    rerender(<ArtifactEvidenceInspector source={reviewSource} />);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Release summary")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(trigger());
    await screen.findByText("Release summary");
    expect(
      screen.getByRole("button", { name: "Hide artifact provenance", expanded: true }),
    ).toBeTruthy();
    expect(screen.queryByText(artifactId)).toBeNull();
    expect(screen.getByRole("link", { name: "Open producing run" }).getAttribute("href")).toBe(
      `/w/demo/runs/${runId}`,
    );
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      exactPath,
      provenancePath,
      exactPath,
    ]);
  });

  it("loads catalog pages and checks an exact harness report only on explicit actions", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ artifact }));
    render(<ArtifactEvidenceInspector source={runSource} />);
    fireEvent.click(trigger());

    const browse = await screen.findByRole("button", { name: "Browse run artifacts" });
    browse.focus();
    fetchMock.mockResolvedValueOnce(Response.json({ items: [report], nextCursor: "page2" }));
    fireEvent.click(browse);
    const row = await screen.findByRole("list", { name: "Artifacts from this run" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide run artifacts" }));
    expect(within(row).getByText("Harness report", { exact: false })).toBeTruthy();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([exactPath, catalogPath]);

    const more = screen.getByRole("button", { name: "Load more artifacts" });
    more.focus();
    fetchMock.mockResolvedValueOnce(Response.json({ items: [report, artifact], nextCursor: null }));
    fireEvent.click(more);
    expect(await screen.findByRole("button", { name: "All artifacts loaded" })).toBe(more);
    expect(document.activeElement).toBe(more);
    expect(screen.getAllByRole("button", { name: "Inspect Unit tests" })).toHaveLength(1);

    fetchMock.mockResolvedValueOnce(
      Response.json({ artifact: { ...report, availability: "missing", downloadable: false } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Inspect Unit tests" }));
    await screen.findByText(
      "The stored file is missing. Ask a workspace admin to check storage. New validation won’t restore this file.",
    );
    expect(screen.queryByRole("button", { name: "Download file" })).toBeNull();

    const check = screen.getByRole("button", { name: "Check availability" });
    check.focus();
    const verification = deferred<Response>();
    fetchMock.mockReturnValueOnce(verification.promise);
    fireEvent.click(check);
    expect(document.activeElement).toBe(check);
    expect(check.getAttribute("aria-disabled")).toBe("true");
    await act(() => {
      verification.resolve(Response.json({ artifact: { ...report, availability: "available" } }));
    });
    expect(screen.getByRole("button", { name: "Download file" })).toBeTruthy();
    expect((document.activeElement as HTMLElement).textContent).toBe(report.label);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      exactPath,
      catalogPath,
      `${catalogPath}?cursor=page2`,
      reportPath,
      reportPath,
    ]);
  });

  it.each([runSource, reviewSource])(
    "loads the available file without a technical details disclosure ($kind)",
    async (source) => {
      const user = userEvent.setup();
      if (source.kind === "review") {
        fetchMock.mockResolvedValueOnce(
          Response.json({ workspaceId, workspaceSlug: "demo", runId }),
        );
      }
      fetchMock.mockResolvedValueOnce(Response.json({ artifact }));
      render(<ArtifactEvidenceInspector source={source} />);

      await user.tab();
      expect(document.activeElement).toBe(trigger());
      expect(fetchMock).not.toHaveBeenCalled();
      await user.keyboard("{Enter}");
      const download = await screen.findByRole("button", { name: "Download file" });
      expect(document.activeElement).toBe(trigger());
      await user.tab();
      expect(document.activeElement).toBe(download);
      expect(screen.queryByText("Technical details")).toBeNull();
      expect(screen.queryByText(artifactId)).toBeNull();
      expect(screen.queryByText(artifact.validation!.treeSha)).toBeNull();
      expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(
        source.kind === "review" ? [provenancePath, exactPath] : [exactPath],
      );
    },
  );

  it("loads visual proofs for the exact review artifact as soon as it renders", async () => {
    render(<ArtifactEvidenceInspector source={reviewSource} />);
    await screen.findByText("No visual proofs were captured for this checkpoint.");
    expect(proofsMock.mock.calls.map(([path]) => path)).toEqual([
      `${proofsPath}?artifactId=${artifactId}`,
    ]);
    expect(screen.getByRole("button", { name: "Visual proofs", expanded: true })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starts from the first catalog page when no accepted artifact was recorded", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: [report], nextCursor: "page2" }));
    render(<ArtifactEvidenceInspector source={{ kind: "run", workspaceId, runId }} />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(trigger());
    await screen.findByRole("button", { name: "Inspect Unit tests" });
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([catalogPath]);
  });

  it("stops an old provenance request when the selected review artifact changes", async () => {
    const previous = deferred<Response>();
    fetchMock.mockReturnValueOnce(previous.promise);
    const { rerender } = render(<ArtifactEvidenceInspector source={reviewSource} />);
    fireEvent.click(trigger());
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);

    rerender(<ArtifactEvidenceInspector source={{ ...reviewSource, artifactId: reportId }} />);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);

    await act(() => {
      previous.resolve(Response.json({ workspaceId, workspaceSlug: "demo", runId }));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Release summary")).toBeNull();
  });

  it("keeps an unrecorded historical artifact in the review instead of guessing a run", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ workspaceId, workspaceSlug: "demo", runId: null }),
    );
    render(<ArtifactEvidenceInspector source={reviewSource} />);
    fireEvent.click(trigger());
    await screen.findByText(/The producing run wasn’t recorded/);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([provenancePath]);
  });

  it("rejects mismatched exact responses without exposing a download", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        artifact: { ...artifact, producer: { ...artifact.producer, runId: otherRunId } },
      }),
    );
    render(<ArtifactEvidenceInspector source={runSource} />);
    fireEvent.click(trigger());
    await screen.findByRole("alert");
    expect(screen.queryByText("Release summary")).toBeNull();
    expect(screen.queryByRole("button", { name: "Download file" })).toBeNull();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([exactPath]);
  });

  it.each([
    ["expired", "This file expired. New validation can only capture new evidence."],
    ["redacted", "This file was withheld. Ask a workspace admin about the evidence policy."],
    [
      "inaccessible",
      "Wallie couldn’t access the file. Ask a workspace admin to check storage and permissions.",
    ],
    [
      "integrity_mismatch",
      "The file differs from its receipt. Ask a workspace admin to check storage.",
    ],
    ["unavailable", "Wallie could not check the file. Check availability again."],
  ] as const)(
    "shows an actionable reason for %s without issuing a download",
    async (availability, reason) => {
      fetchMock.mockResolvedValueOnce(
        Response.json({ artifact: { ...artifact, availability, downloadable: false } }),
      );
      render(<ArtifactEvidenceInspector source={runSource} />);
      fireEvent.click(trigger());
      await screen.findByText(reason);
      expect(screen.queryByRole("button", { name: "Download file" })).toBeNull();
      expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([exactPath]);
    },
  );

  it("keeps late storage denials in the inspector and moves focus to the selected artifact", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ artifact }));
    render(<ArtifactEvidenceInspector source={runSource} />);
    fireEvent.click(trigger());
    const download = await screen.findByRole("button", { name: "Download file" });
    download.focus();
    fetchMock.mockResolvedValueOnce(Response.json({ availability: "redacted" }, { status: 409 }));
    fireEvent.click(download);

    await screen.findByText(
      "This file was withheld. Ask a workspace admin about the evidence policy.",
    );
    expect(screen.queryByRole("button", { name: "Download file" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(artifact.label)));
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      exactPath,
      `${exactPath}?download=1`,
    ]);
  });
});

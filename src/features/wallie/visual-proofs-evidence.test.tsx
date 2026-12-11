// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VisualProofsInspector } from "./visual-proofs-evidence";

const sessionId = "22222222-2222-4222-8222-222222222222";
const runId = "33333333-3333-4333-8333-333333333333";
const proofId = "77777777-7777-4777-8777-777777777777";
const commitSha = "a".repeat(40);
const treeSha = "b".repeat(40);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC",
  "base64",
);
const proof = {
  id: proofId,
  run_id: runId,
  evidence_key: "e2e/desktop",
  label: "desktop-ready",
  width_px: 1,
  height_px: 1,
  size_bytes: png.length,
  sha256: "c".repeat(64),
  created_at: "2026-12-07T12:00:00.000Z",
  commitSha,
  treeSha,
  downloadUrl: `/api/sessions/${sessionId}/validation-evidence/visual-proofs/${proofId}`,
};

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => "blob:visual-proof");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function proofResponse() {
  return new Response(png, { headers: { "content-type": "image/png" } });
}

it("opens by default and lists the retained proofs without a click", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(proofResponse());
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  expect(screen.getByRole("button", { name: "Visual proofs", expanded: true })).toBeTruthy();
  await screen.findByText("desktop-ready");
  expect(String(fetchMock.mock.calls[0]![0])).toBe(
    `/api/sessions/${sessionId}/validation-evidence`,
  );
  expect(screen.getByText("Harness-captured command screenshot")).toBeTruthy();
});

it("shows the verified screenshot without a click and revokes it when the section closes", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(proofResponse());
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  const image = await screen.findByAltText("Visual proof captured for desktop-ready");
  expect(image.getAttribute("src")).toBe("blob:visual-proof");
  expect(String(fetchMock.mock.calls[1]![0])).toBe(proof.downloadUrl);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
  expect(screen.getByRole("link", { name: "Open full size" }).getAttribute("href")).toBe(
    proof.downloadUrl,
  );
  fireEvent.click(screen.getByRole("button", { name: "Visual proofs" }));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:visual-proof");
  expect(screen.getByRole("button", { name: "Visual proofs", expanded: false })).toBeTruthy();
  expect(screen.queryByText("desktop-ready")).toBeNull();
});

it("reloads the listing when a closed section is reopened", async () => {
  fetchMock.mockImplementation(async () => Response.json({ visualProofs: [] }));
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  await screen.findByText("No visual proofs were captured for this checkpoint.");
  const disclosure = screen.getByRole("button", { name: "Visual proofs" });
  fireEvent.click(disclosure);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.click(disclosure);
  await screen.findByText("No visual proofs were captured for this checkpoint.");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("folds the exact retained manifest behind capture details and copies its digest", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(proofResponse());
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  const summary = await screen.findByText("Capture details");
  const details = summary.closest("details")!;
  expect(details.open).toBe(false);
  for (const value of [commitSha, treeSha, runId, "e2e/desktop", proof.sha256, "1×1"]) {
    expect(details.contains(screen.getByText(value))).toBe(true);
  }
  expect(details.contains(screen.queryByAltText("Visual proof captured for desktop-ready"))).toBe(
    false,
  );
  // jsdom does not toggle native details when its summary is clicked.
  details.open = true;
  const receipt = within(details);
  expect(receipt.getByRole("link", { name: "Link to visual proof" })).toBeTruthy();
  expect(receipt.getByRole("button", { name: `Copy producing run: ${runId}` })).toBeTruthy();
  expect(receipt.getByRole("button", { name: `Copy validated commit: ${commitSha}` })).toBeTruthy();
  expect(receipt.getByRole("button", { name: `Copy validation tree: ${treeSha}` })).toBeTruthy();
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = vi
    .spyOn(window, "navigator", "get")
    .mockReturnValue(Object.create(navigator, { clipboard: { value: { writeText } } }));
  try {
    await act(async () =>
      fireEvent.click(receipt.getByRole("button", { name: `Copy SHA-256: ${proof.sha256}` })),
    );
    expect(writeText).toHaveBeenCalledExactlyOnceWith(proof.sha256);
  } finally {
    clipboard.mockRestore();
  }
});

it("defers screenshot bytes until the proof nears the viewport", async () => {
  let reveal: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        reveal = () =>
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {}
      disconnect() {}
    },
  );
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(proofResponse());
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  await screen.findByText("Loading screenshot…");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  // The placeholder commits before the passive effect that creates the
  // observer runs, so wait for the observer rather than assume it exists.
  await waitFor(() => expect(reveal).toBeDefined());
  act(() => reveal!());
  await screen.findByAltText("Visual proof captured for desktop-ready");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("crops a tall capture and expands it in place", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe() {
        this.callback([], this as unknown as ResizeObserver);
      }
      disconnect() {}
    },
  );
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(448);
  // loadPng reads only the signature and IHDR, so a header is enough to
  // stand in for a full-page capture.
  const tall = Buffer.alloc(24);
  png.copy(tall, 0, 0, 16);
  tall.writeUInt32BE(1280, 16);
  tall.writeUInt32BE(6923, 20);
  try {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          visualProofs: [{ ...proof, width_px: 1280, height_px: 6923, size_bytes: tall.length }],
        }),
      )
      .mockResolvedValueOnce(new Response(tall, { headers: { "content-type": "image/png" } }));
    render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
    const expand = await screen.findByRole("button", { name: "Show full screenshot" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  } finally {
    width.mockRestore();
    height.mockRestore();
  }
});

it("renders the empty state", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ visualProofs: [] }));
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  await screen.findByText("No visual proofs were captured for this checkpoint.");
});

it("reports withheld bytes while keeping the capture receipt available", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(
      Response.json(
        { error: "Visual proof is unavailable.", availability: "expired" },
        { status: 410 },
      ),
    );
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  await screen.findByText("This visual proof expired under the workspace retention policy.");
  expect(screen.queryByRole("button", { name: "Retry screenshot" })).toBeNull();
  expect(screen.getByText(proof.sha256)).toBeTruthy();
});

it("retries a screenshot whose bytes fail verification", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(new Response("nope", { headers: { "content-type": "image/png" } }))
    .mockResolvedValueOnce(proofResponse());
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry screenshot" }));
  await screen.findByAltText("Visual proof captured for desktop-ready");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

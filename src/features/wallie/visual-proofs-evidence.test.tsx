// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

it("keeps visual proofs lazy and lists the exact retained manifests", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ visualProofs: [proof] }));
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Visual proofs" }));
  await screen.findByText("desktop-ready");
  const endpoint = String(fetchMock.mock.calls[0]![0]);
  expect(endpoint).toBe(`/api/sessions/${sessionId}/validation-evidence`);
  expect(screen.getByText("Harness-captured command screenshot")).toBeTruthy();
  expect(screen.getByText(commitSha)).toBeTruthy();
  expect(screen.getByText("e2e/desktop")).toBeTruthy();
  expect(screen.getByText(proof.sha256)).toBeTruthy();
});

it("fetches a verified PNG on demand and revokes the object URL on hide", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(new Response(png, { headers: { "content-type": "image/png" } }));
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Visual proofs" }));
  await screen.findByText("desktop-ready");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "View screenshot" }));
  await screen.findByAltText("Visual proof captured for desktop-ready");
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Hide screenshot" }));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:visual-proof");
});

it("renders empty and withheld states without hiding provenance", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ visualProofs: [] }));
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Visual proofs" }));
  await screen.findByText("No visual proofs were captured for this checkpoint.");
});

it("reports withheld bytes while keeping the capture receipt visible", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ visualProofs: [proof] }))
    .mockResolvedValueOnce(
      Response.json(
        { error: "Visual proof is unavailable.", availability: "expired" },
        { status: 410 },
      ),
    );
  render(<VisualProofsInspector sessionId={sessionId} artifactId={undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Visual proofs" }));
  await screen.findByText("desktop-ready");
  fireEvent.click(screen.getByRole("button", { name: "View screenshot" }));
  await waitFor(() =>
    expect(
      screen.getByText("This visual proof expired under the workspace retention policy."),
    ).toBeTruthy(),
  );
  expect(screen.getByText(proof.sha256)).toBeTruthy();
});

// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ValidationEvidenceDownload } from "./validation-evidence-download";

const assetBase = "/api/sessions/exact-session/validation-evidence/assets";
const assetId = "53500000-0000-4000-8000-000000000001";
const filename = `evidence-${assetId}.txt`;
const label = "Download report: reconciliation/summary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the check visible on opaque denial and does not offer a retry", async () => {
  const request = vi
    .fn()
    .mockResolvedValue(Response.json({ error: "Raw diagnostic" }, { status: 409 }));
  vi.stubGlobal("fetch", request);
  render(<ValidationEvidenceDownload {...{ assetBase, assetId, label }} report />);
  const button = screen.getByRole("button", { name: label });
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This file is unavailable. You can still review the check and other evidence.",
  );
  expect(screen.queryByText("Raw diagnostic")).toBeNull();
  expect(button).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    `${assetBase}/${assetId}`,
    expect.objectContaining({
      cache: "no-store",
      redirect: "error",
    }),
  );
});

it("retries the same exact file on a transient error and only downloads an attachment", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      new Response("Fictional validation report", {
        headers: { "Content-Disposition": `attachment; filename="${filename}"` },
      }),
    );
  vi.stubGlobal("fetch", request);
  const create = vi.fn(() => "blob:checked-evidence");
  const revoke = vi.fn();
  const url = class extends URL {
    static override createObjectURL = create;
    static override revokeObjectURL = revoke;
  };
  vi.stubGlobal("URL", url);
  let saved: string | undefined;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved = this.download;
  });
  render(<ValidationEvidenceDownload {...{ assetBase, assetId, label }} report />);
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t download this file.");
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: `Retry download: ${label}` }));
  await waitFor(() => expect(saved).toBe(filename));
  expect(request.mock.calls.map(([href]) => href)).toEqual(
    [0, 1].map(() => `${assetBase}/${assetId}`),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

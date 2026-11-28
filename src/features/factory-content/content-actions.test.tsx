// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { MemoryRevisionActions } from "./content-actions";

const mocks = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks }));

const scope = {
  workspaceId: "58200000-0000-4000-8000-000000000001",
  factoryId: "58200000-0000-4000-8000-000000000002",
  workspaceSlug: "atlas",
};
const memory = {
  id: "58200000-0000-4000-8000-000000000003",
  current_revision_id: "58200000-0000-4000-8000-000000000004",
  pending_revision_id: null,
};
const expiresAt = "2032-04-15T18:28:37.123456+03:00";
const pending = "58200000-0000-4000-8000-000000000005";
const correction = {
  action: "correct",
  memoryId: memory.id,
  expectedCurrentRevisionId: memory.current_revision_id,
  expectedPendingRevisionId: null,
  body: "Use the corrected checklist.",
};

function renderCorrection(expiry: string | null) {
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, request: RequestInit) => {
      requests.push(JSON.parse(String(request.body)));
      return Response.json({ memory: { id: memory.id, pending_revision_id: pending } });
    }),
  );
  render(
    <MemoryRevisionActions
      scope={scope}
      memory={memory}
      body="Original checklist"
      expiresAt={expiry}
      canReview={false}
      listQuery={{ q: "checklist", after: memory.id }}
    />,
  );
  const field = screen.getByLabelText<HTMLInputElement>("Expiry (optional)");
  async function correctNote(changeNote = true) {
    if (changeNote)
      fireEvent.change(screen.getByLabelText("Memory note"), {
        target: { value: correction.body },
      });
    fireEvent.click(screen.getByRole("button", { name: "Save for review" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledOnce());
    const target = new URL(mocks.push.mock.calls[0][0], "https://wallie.example.test");
    expect(Object.fromEntries(target.searchParams)).toEqual({
      factory: scope.factoryId,
      memory: memory.id,
      revision: pending,
      q: "checklist",
      after: memory.id,
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
  }
  return { field, requests, correctNote };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.push.mockClear();
  mocks.refresh.mockClear();
});

describe("memory review", () => {
  const pendingMemory = { ...memory, current_revision_id: null, pending_revision_id: pending };

  it("does not submit an invalid approval and leaves rejection available", () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    render(
      <MemoryRevisionActions
        scope={scope}
        memory={pendingMemory}
        body={null}
        expiresAt={null}
        canReview
        approvalBlockedReason="Save a correction with a note before approving."
        listQuery={{}}
      />,
    );
    const approve = screen.getByRole<HTMLButtonElement>("button", { name: "Approve revision" });
    expect(approve.disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Reject revision" }).disabled,
    ).toBe(false);
    fireEvent.click(approve);
    expect(request).not.toHaveBeenCalled();
  });

  it("shows approval progress and preserves the server’s actionable conflict message", async () => {
    let finish: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    render(
      <MemoryRevisionActions
        scope={scope}
        memory={pendingMemory}
        body="Keep the checklist current."
        expiresAt={null}
        canReview
        listQuery={{}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve revision" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Approving…" }).disabled).toBe(
      true,
    );
    finish(
      Response.json(
        {
          error:
            "This revision expired or its note is unavailable. Save a new revision before approving.",
        },
        { status: 409 },
      ),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Save a new revision before approving/,
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("memory correction expiry", () => {
  it("shows the current expiry in browser local time and preserves the exact original instant on a note-only edit", async () => {
    const { field, requests, correctNote } = renderCorrection(expiresAt);
    expect(field.value).toMatch(/^2032-04-15T\d{2}:28$/);
    // The minute-resolution display refers to the original instant in the current zone.
    expect(new Date(field.value).getTime()).toBe(
      Math.floor(Date.parse(expiresAt) / 60_000) * 60_000,
    );
    await correctNote();
    expect(requests).toEqual([{ ...correction, expiresAt }]);
  });

  it("clears the expiry when the manager explicitly blanks the prefilled field", async () => {
    const { field, requests, correctNote } = renderCorrection(expiresAt);
    expect(field.value).not.toBe("");
    fireEvent.change(field, { target: { value: "" } });
    await correctNote();
    expect(requests).toEqual([correction]);
  });

  it("leaves a note with no expiry unbounded", async () => {
    const { field, requests, correctNote } = renderCorrection(null);
    expect(field.value).toBe("");
    await correctNote();
    expect(requests).toEqual([correction]);
  });

  it("warns on an expiry-only edit and sends the exact current approval target for replacement", async () => {
    const { field, requests, correctNote } = renderCorrection(expiresAt);
    expect(screen.getByRole("button", { name: "Save for review" })).toHaveAccessibleDescription(
      /withdraws the current approval, even if you only change the expiry/,
    );
    fireEvent.change(field, { target: { value: "" } });
    await correctNote(false);
    expect(requests).toEqual([{ ...correction, body: "Original checklist" }]);
  });
});

it("names what forgetting removes and preserves the exact revision guards", async () => {
  const staleEdit = "This memory changed. Reload it before trying again.";
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ error: staleEdit }, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({
        memory: { id: memory.id, title: null, forgotten_at: "2026-11-28T10:00:00Z" },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  render(
    <OverlayProvider>
      <MemoryRevisionActions
        scope={scope}
        memory={memory}
        title="Release checklist"
        body="Original checklist"
        expiresAt={null}
        canReview={false}
        listQuery={{}}
      />
    </OverlayProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save for review" }));
  expect(await screen.findByText(staleEdit)).toHaveAttribute("role", "alert");
  fireEvent.click(screen.getByRole("button", { name: "Forget memory" }));
  const dialog = screen.getByRole("alertdialog", { name: "Forget “Release checklist”?" });
  expect(dialog).toHaveAccessibleDescription(
    /deletes the title and saved note text from every revision.*Revision and review records remain/,
  );
  expect(screen.getByRole("button", { name: "Keep memory" })).toHaveFocus();
  expect(dialog).not.toHaveTextContent(staleEdit);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/memories`,
    expect.objectContaining({ body: expect.stringContaining('"action":"correct"') }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Forget memory" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
    action: "forget",
    memoryId: memory.id,
    expectedCurrentRevisionId: memory.current_revision_id,
    expectedPendingRevisionId: null,
  });
});

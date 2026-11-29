// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConnectionEvidence } from "@/features/settings/connection-evidence";
import { LinearKeyControls } from "@/features/settings/linear-key-controls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("connection evidence", () => {
  it("labels linked, saved, ready, checked, and unavailable evidence independently", () => {
    render(
      <>
        <ConnectionEvidence label="Connected" state="linked" />
        <ConnectionEvidence label="Key saved" state="saved" />
        <ConnectionEvidence label="Skills ready" state="ready" />
        <ConnectionEvidence label="Accepted" state="checked" />
        <ConnectionEvidence label="Status unavailable" state="unavailable" />
        <ConnectionEvidence announce label="Checking access…" state="checking" />
      </>,
    );
    for (const [label, state] of [
      ["Connected", "linked"],
      ["Key saved", "saved"],
      ["Skills ready", "ready"],
      ["Accepted", "checked"],
      ["Status unavailable", "unavailable"],
    ]) {
      expect(screen.getByRole("img", { name: label })).toHaveAttribute(
        "data-connection-state",
        state,
      );
    }
    expect(screen.getByRole("status")).toHaveTextContent("Checking access…");
  });

  it("only shows a Linear check receipt after an explicit successful test", async () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <LinearKeyControls
        allowDelete={false}
        allowReplace
        canManage
        linearSecret={{
          createdAt: "2026-11-26T18:40:00.000Z",
          createdByMemberId: null,
          id: "22222222-2222-4222-8222-222222222222",
          key: "LINEAR_API_KEY",
          updatedAt: "2026-11-26T18:40:00.000Z",
          valuePreview: "••••14b2",
          workspaceId,
        }}
        workspaceId={workspaceId}
      />,
    );
    expect(screen.getByText("Key saved")).toBeVisible();
    expect(screen.queryByText("Test passed")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Test key" }));
    expect(await screen.findByText("Test passed")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Linear accepted the API key.");
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `/api/linear/test-connection?workspaceId=${workspaceId}`,
      { method: "POST" },
    );

    fireEvent.change(screen.getByLabelText("Replace Linear API key"), {
      target: { value: "fictional-key-draft" },
    });
    expect(screen.queryByText("Test passed")).toBeNull();
    expect(screen.getByText("Key saved")).toBeVisible();
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MergeOnApprovalSection } from "@/features/settings/merge-on-approval-section";
import type { MergeOnApprovalSetting } from "@/lib/delivery-policy/merge-on-approval";

const workspaceId = "00000000-0000-4000-8000-000000000002";
const pipelineId = "00000000-0000-4000-8000-000000000001";
const defaultOn: MergeOnApprovalSetting = {
  pipelineId,
  mergeOnApproval: true,
  revision: 0,
  updatedAt: null,
};
const off: MergeOnApprovalSetting = {
  pipelineId,
  mergeOnApproval: false,
  revision: 1,
  updatedAt: "2026-12-01T00:00:00Z",
};
const toggleName = "Merge the pull request when the last stage is approved";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(canManage = true, onDirtyChange?: (dirty: boolean) => void) {
  return render(
    <main>
      <MergeOnApprovalSection
        canManage={canManage}
        onDirtyChange={onDirtyChange}
        pipelineId={pipelineId}
        workspaceId={workspaceId}
      />
    </main>,
  );
}

describe("merge on approval settings", () => {
  it("loads merging as on by default without writing", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ setting: defaultOn }));
    vi.stubGlobal("fetch", fetch);
    const { container } = mount();
    expect(await screen.findByRole("checkbox", { name: toggleName })).toBeChecked();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/workspaces/${workspaceId}/merge-on-approval?pipelineId=${pipelineId}`,
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(
      await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    ).toHaveProperty("violations", []);
  });

  it("saves the opt-out with the expected revision and reports unsaved edits", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ setting: defaultOn }))
      .mockResolvedValueOnce(Response.json({ setting: off }));
    vi.stubGlobal("fetch", fetch);
    const onDirtyChange = vi.fn();
    const user = userEvent.setup();
    mount(true, onDirtyChange);
    await user.click(await screen.findByRole("checkbox", { name: toggleName }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Save merge setting" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      pipelineId,
      expectedRevision: 0,
      mergeOnApproval: false,
    });
    expect(await screen.findByText(/Merge setting saved/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: toggleName })).not.toBeChecked();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("locks editing after a concurrent change", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ setting: off }))
      .mockResolvedValueOnce(Response.json({ error: "changed" }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Save merge setting" }));
    expect(await screen.findByText(/changed. Reload it/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save merge setting" })).toBeDisabled();
  });

  it("is read-only for members", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ setting: off })));
    mount(false);
    const toggle = await screen.findByRole("checkbox", { name: toggleName });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save merge setting" })).toBeNull();
  });

  it("fails closed on a response for another pipeline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          setting: { ...off, pipelineId: "00000000-0000-4000-8000-000000000009" },
        }),
      ),
    );
    mount();
    expect(await screen.findByRole("button", { name: "Retry loading setting" })).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: toggleName })).toBeNull();
  });
});

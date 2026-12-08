// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReviewReadyHoldSection } from "@/features/settings/review-ready-hold-section";
import type { ReviewReadyHoldSetting } from "@/lib/delivery-policy/review-ready-hold";

const workspaceId = "00000000-0000-4000-8000-000000000002";
const pipelineId = "00000000-0000-4000-8000-000000000001";
const off: ReviewReadyHoldSetting = {
  pipelineId,
  holdUntilReviewReady: false,
  settleTimeoutSeconds: 1800,
  autoRepairCi: false,
  autoRepairReviewComments: false,
  revision: 0,
  updatedAt: null,
};
const on: ReviewReadyHoldSetting = {
  ...off,
  holdUntilReviewReady: true,
  settleTimeoutSeconds: 900,
  revision: 1,
  updatedAt: "2026-12-01T00:00:00Z",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(canManage = true) {
  return render(
    <main>
      <ReviewReadyHoldSection
        canManage={canManage}
        pipelineId={pipelineId}
        workspaceId={workspaceId}
      />
    </main>,
  );
}

describe("review-ready hold settings", () => {
  it("loads the default-off setting without writing", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ setting: off }));
    vi.stubGlobal("fetch", fetch);
    const { container } = mount();
    const toggle = await screen.findByRole("checkbox", {
      name: "Hold review until the pull request is review-ready",
    });
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole("spinbutton", { name: /Longest wait/ })).toHaveValue(30);
    expect(screen.getByRole("button", { name: "Reload saved setting" })).toHaveClass("ui-button", {
      exact: true,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/workspaces/${workspaceId}/review-ready-hold?pipelineId=${pipelineId}`,
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(
      await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    ).toHaveProperty("violations", []);
  });

  it("saves the opt-in with the expected revision and adopts the response", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ setting: off }))
      .mockResolvedValueOnce(Response.json({ setting: on }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("checkbox", {
        name: "Hold review until the pull request is review-ready",
      }),
    );
    const minutes = screen.getByRole("spinbutton", { name: /Longest wait/ });
    await user.clear(minutes);
    await user.type(minutes, "15");
    await user.click(screen.getByRole("button", { name: "Save review-ready setting" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      pipelineId,
      expectedRevision: 0,
      holdUntilReviewReady: true,
      settleTimeoutSeconds: 900,
      autoRepairCi: false,
      autoRepairReviewComments: false,
    });
    expect(await screen.findByText(/Review-ready setting saved/)).toBeInTheDocument();
  });

  it("offers automatic CI repair only with the hold and saves both together", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ setting: off }))
      .mockResolvedValueOnce(Response.json({ setting: { ...on, autoRepairCi: true } }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const { container } = mount();
    const repair = await screen.findByRole("checkbox", {
      name: "Automatically fix failing CI before review",
    });
    expect(repair).toBeDisabled();
    expect(repair).not.toBeChecked();
    expect(screen.getAllByText(/Turn on the hold to use this/)).toHaveLength(2);
    await user.click(
      screen.getByRole("checkbox", { name: "Hold review until the pull request is review-ready" }),
    );
    expect(repair).toBeEnabled();
    await user.click(repair);
    await user.click(screen.getByRole("button", { name: "Save review-ready setting" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
      holdUntilReviewReady: true,
      autoRepairCi: true,
    });
    expect(
      await screen.findByRole("checkbox", { name: "Automatically fix failing CI before review" }),
    ).toBeChecked();
    expect(
      await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    ).toHaveProperty("violations", []);
  });

  it("offers automated-review repair only with the hold and saves it with the CI flag", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ setting: off }))
      .mockResolvedValueOnce(Response.json({ setting: { ...on, autoRepairReviewComments: true } }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const { container } = mount();
    const comments = await screen.findByRole("checkbox", {
      name: "Automatically address automated reviewer comments before review",
    });
    expect(comments).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", { name: "Hold review until the pull request is review-ready" }),
    );
    expect(comments).toBeEnabled();
    await user.click(comments);
    await user.click(screen.getByRole("button", { name: "Save review-ready setting" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
      holdUntilReviewReady: true,
      autoRepairCi: false,
      autoRepairReviewComments: true,
    });
    expect(
      await screen.findByRole("checkbox", {
        name: "Automatically address automated reviewer comments before review",
      }),
    ).toBeChecked();
    expect(
      await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    ).toHaveProperty("violations", []);
  });

  it("turns automatic repair off with the hold", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ setting: { ...on, autoRepairCi: true, autoRepairReviewComments: true } }),
      )
      .mockResolvedValueOnce(Response.json({ setting: { ...on, holdUntilReviewReady: false } }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("checkbox", {
        name: "Hold review until the pull request is review-ready",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save review-ready setting" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
      holdUntilReviewReady: false,
      autoRepairCi: false,
      autoRepairReviewComments: false,
    });
  });

  it("rejects an out-of-range wait before writing", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ setting: off }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const { container } = mount();
    const minutes = await screen.findByRole("spinbutton", { name: /Longest wait/ });
    await user.clear(minutes);
    await user.type(minutes, "1");
    // Bypass native constraint validation to exercise the schema check.
    container.querySelector("form")?.setAttribute("novalidate", "");
    await user.click(screen.getByRole("button", { name: "Save review-ready setting" }));
    expect(await screen.findByText(/Enter a wait between 5 and 240/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("locks editing after a concurrent change", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ setting: on }))
      .mockResolvedValueOnce(Response.json({ error: "changed" }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Save review-ready setting" }));
    expect(await screen.findByText(/changed. Reload it/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save review-ready setting" })).toBeDisabled();
  });

  it("is read-only for members", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ setting: on })));
    mount(false);
    const toggle = await screen.findByRole("checkbox", {
      name: "Hold review until the pull request is review-ready",
    });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save review-ready setting" })).toBeNull();
  });

  it("fails closed on a response for another pipeline", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ setting: { ...on, pipelineId: "00000000-0000-4000-8000-000000000009" } }),
        ),
    );
    mount();
    expect(await screen.findByRole("button", { name: "Retry loading setting" })).toHaveClass(
      "ui-button",
      { exact: true },
    );
  });
});

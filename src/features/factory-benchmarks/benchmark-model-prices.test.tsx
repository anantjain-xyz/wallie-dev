// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatUtcDate } from "@/components/insights/format";
import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  benchmarkModelPriceUpdateSchema,
  type BenchmarkModelPrice,
} from "@/lib/benchmark-model-prices/contracts";

import { fixtureId } from "./benchmark-comparison.fixtures";
import type { ModelPriceRow } from "./benchmark-model-price-model";
import { BenchmarkModelPrices } from "./benchmark-model-prices";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const workspaceId = fixtureId(1);
const current: BenchmarkModelPrice = {
  id: fixtureId(90),
  modelKey: "openai/model-small",
  revision: 2,
  inputUsdPerMillion: "2.5",
  cachedInputUsdPerMillion: null,
  outputUsdPerMillion: "10.000000",
  sourceNote: "Provider price list",
  createdBy: fixtureId(91),
  createdAt: "2026-12-02T09:00:00Z",
};
const pinned = { id: fixtureId(92), revision: 1, createdAt: "2026-11-20T09:00:00Z" };
const pinnedPrice: BenchmarkModelPrice = {
  ...current,
  ...pinned,
  inputUsdPerMillion: "3.75",
  cachedInputUsdPerMillion: "0.5",
  outputUsdPerMillion: "15",
  sourceNote: "November price list",
};
const rows: ModelPriceRow[] = [
  {
    modelKey: "openai/model-small",
    configurationCount: 2,
    pinned,
    pinnedPrice,
    current,
    unavailableCount: 0,
    pricedCount: 2,
    status: "pinned-newer-saved",
  },
  {
    modelKey: "openai/model-tiny",
    configurationCount: 1,
    pinned: null,
    pinnedPrice: null,
    current: null,
    unavailableCount: 1,
    pricedCount: 0,
    status: "none",
  },
];

function renderPrices(canManage: boolean, priceRows = rows) {
  return render(
    <PortalRootProvider>
      <BenchmarkModelPrices canManage={canManage} rows={priceRows} workspaceId={workspaceId} />
    </PortalRootProvider>,
  );
}

function facts(article: HTMLElement, label: string) {
  return within(article).getByRole("heading", { name: label }).parentElement as HTMLElement;
}

beforeEach(() => refresh.mockReset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("model prices section", () => {
  it("explains pinning and shows prices read-only to members who cannot manage", () => {
    renderPrices(false);
    const section = screen.getByRole("region", { name: "Model prices" });
    expect(section).toHaveTextContent(
      "A comparison keeps the prices that were current when it was frozen, so a new price applies only to comparisons frozen after it is saved.",
    );
    expect(section).toHaveTextContent(
      "To get priced cost here, save a price and freeze a new comparison.",
    );
    const small = within(section).getByRole("article", { name: "openai/model-small" });
    expect(small).toHaveTextContent(
      `This comparison prices cost with the price entered on ${formatUtcDate(pinned.createdAt)}. The newer price applies to comparisons frozen after it was saved.`,
    );
    expect(small).toHaveTextContent("$2.5 per million tokens");
    expect(small).toHaveTextContent("Billed at the input price");
    expect(small).toHaveTextContent("$10.000000 per million tokens");
    const tiny = within(section).getByRole("article", { name: "openai/model-tiny" });
    expect(tiny).toHaveTextContent("1 configuration on this page, 1 with cost unavailable");
    expect(tiny).toHaveTextContent(
      "No price entered, so cost stays unavailable where no dollars were measured.",
    );
    expect(within(section).queryByRole("button")).toBeNull();
    expect(section).toHaveTextContent("Only workspace owners and admins can enter model prices.");
  });

  it("lets a manager save a price, reloading the stored revision after a conflict", async () => {
    const stored = { ...current, revision: 3, id: fixtureId(93), sourceNote: "Saved by a peer" };
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: "The model price changed. Reload the saved price before editing again." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ price: stored, canManage: true }))
      .mockResolvedValueOnce(Response.json({ price: stored, canManage: true }));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    const trigger = screen.getByRole("button", { name: "Update price for openai/model-small" });
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    expect(
      dialog.getByText(/this price applies to comparisons frozen after it is saved/),
    ).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Input" })).toHaveValue("2.5");
    expect(dialog.getByRole("textbox", { name: "Cached input (optional)" })).toHaveValue("");
    expect(dialog.getByRole("textbox", { name: "Output" })).toHaveValue("10.000000");
    fireEvent.change(dialog.getByRole("textbox", { name: "Input" }), {
      target: { value: "1.25" },
    });
    fireEvent.change(dialog.getByRole("textbox", { name: "Cached input (optional)" }), {
      target: { value: "0.125" },
    });
    fireEvent.change(dialog.getByRole("textbox", { name: "Source note" }), {
      target: { value: "Provider price list, 3 Dec" },
    });

    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("The model price changed.");
    expect(
      await dialog.findByText(
        "The saved price is now revision 3. Check it, then save again to replace it. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(dialog.getByText("Saved by a peer")).toBeVisible();
    expect(fetchPrice.mock.calls[1][0]).toBe(
      `/api/workspaces/${workspaceId}/benchmark-model-prices?modelKey=openai%2Fmodel-small`,
    );
    expect(dialog.getByRole("textbox", { name: "Input" })).toHaveValue("1.25");
    expect(dialog.getByRole("textbox", { name: "Cached input (optional)" })).toHaveValue("0.125");
    expect(dialog.getByRole("textbox", { name: "Source note" })).toHaveValue(
      "Provider price list, 3 Dec",
    );
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Price saved. It applies to comparisons frozen from now on.",
    );
    await waitFor(() => expect(trigger).toHaveFocus());

    expect(
      benchmarkModelPriceUpdateSchema.parse(JSON.parse(String(fetchPrice.mock.calls[0][1]?.body)))
        .expectedRevision,
    ).toBe(2);
    const [endpoint, options] = fetchPrice.mock.calls[2];
    expect(endpoint).toBe(`/api/workspaces/${workspaceId}/benchmark-model-prices`);
    expect(options?.method).toBe("PUT");
    expect(benchmarkModelPriceUpdateSchema.parse(JSON.parse(String(options?.body)))).toEqual({
      modelKey: "openai/model-small",
      expectedRevision: 3,
      inputUsdPerMillion: "1.25",
      cachedInputUsdPerMillion: "0.125",
      outputUsdPerMillion: "10.000000",
      sourceNote: "Provider price list, 3 Dec",
    });
  });

  it("enters a first price with no cached price and rejects an ambiguous amount", async () => {
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ price: { ...current, modelKey: "openai/model-tiny" }, canManage: true }),
      );
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Enter price for openai/model-tiny" }));
    const dialog = within(screen.getByRole("dialog", { name: "Enter model price" }));
    const form = dialog.getByRole("button", { name: "Save price" }).closest("form")!;
    fireEvent.change(dialog.getByRole("textbox", { name: "Input" }), {
      target: { value: "1.2345678" },
    });
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "4" },
    });
    fireEvent.change(dialog.getByRole("textbox", { name: "Source note" }), {
      target: { value: "Contract rate" },
    });
    fireEvent.submit(form);
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Enter a dollar amount with up to six decimal places.",
    );
    expect(fetchPrice).not.toHaveBeenCalled();

    fireEvent.change(dialog.getByRole("textbox", { name: "Input" }), {
      target: { value: "1.25" },
    });
    fireEvent.submit(form);
    await waitFor(() => expect(fetchPrice).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchPrice.mock.calls[0][1]?.body))).toMatchObject({
      modelKey: "openai/model-tiny",
      expectedRevision: 0,
      cachedInputUsdPerMillion: null,
    });
  });

  it("reloads the stored price after a failed save, keeping what was typed", async () => {
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ price: current, canManage: true }))
      .mockResolvedValueOnce(Response.json({ error: "Could not save." }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ error: "Down." }, { status: 500 }));
    vi.stubGlobal("fetch", fetchPrice);
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Update price for openai/model-small" }));
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "12" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    expect(
      await dialog.findByText(
        "The saved price is now revision 2. Check it, then save again to replace it. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Output" })).toHaveValue("12");

    // When the stored price cannot be read either, pause saving instead of guessing.
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    expect(
      await dialog.findByText(
        "The saved price could not be checked, so saving is paused. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(fetchPrice).toHaveBeenCalledTimes(4);
    expect(dialog.getByRole("button", { name: "Save price" })).toBeDisabled();
    fireEvent.submit(dialog.getByRole("textbox", { name: "Output" }).closest("form")!);
    expect(fetchPrice).toHaveBeenCalledTimes(4);
    expect(dialog.getByRole("textbox", { name: "Output" })).toHaveValue("12");
    expect(refresh).not.toHaveBeenCalled();

    // Checking again reads the stored price and lets the save continue.
    fetchPrice.mockResolvedValueOnce(Response.json({ price: current, canManage: true }));
    fireEvent.click(dialog.getByRole("button", { name: "Check again" }));
    expect(
      await dialog.findByText(
        "The saved price is now revision 2. Check it, then save again to replace it. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(dialog.getByRole("button", { name: "Save price" })).toBeEnabled();
    expect(dialog.getByRole("textbox", { name: "Output" })).toHaveValue("12");
  });

  it("treats a save as done when the stored price already carries it", async () => {
    // The response was lost, but the server stored the new revision.
    const saved = {
      ...current,
      id: fixtureId(94),
      revision: 3,
      inputUsdPerMillion: "2.500000",
      outputUsdPerMillion: "12.000000",
    };
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ price: saved, canManage: true }));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    const trigger = screen.getByRole("button", { name: "Update price for openai/model-small" });
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "12" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Price saved. It applies to comparisons frozen from now on.",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchPrice).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("leaves untouched fields alone when a conflict shows a peer's price", async () => {
    const peer = {
      ...current,
      id: fixtureId(98),
      revision: 3,
      inputUsdPerMillion: "3.100000",
      cachedInputUsdPerMillion: "0.500000",
      sourceNote: "Saved by a peer",
    };
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: "The model price changed." }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ price: peer, canManage: true }))
      .mockResolvedValueOnce(Response.json({ price: peer, canManage: true }));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Update price for openai/model-small" }));
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "12" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    expect(await dialog.findByText(/The saved price is now revision 3/)).toBeVisible();

    // The peer's rates appear in the note only; the form still holds the operator's draft.
    expect(dialog.getByRole("textbox", { name: "Input" })).toHaveValue("2.5");
    expect(dialog.getByRole("textbox", { name: "Cached input (optional)" })).toHaveValue("");
    expect(dialog.getByRole("textbox", { name: "Source note" })).toHaveValue("Provider price list");

    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      benchmarkModelPriceUpdateSchema.parse(JSON.parse(String(fetchPrice.mock.calls[2][1]?.body))),
    ).toEqual({
      modelKey: "openai/model-small",
      expectedRevision: 3,
      inputUsdPerMillion: "2.5",
      cachedInputUsdPerMillion: null,
      outputUsdPerMillion: "12",
      sourceNote: "Provider price list",
    });
  });

  it("does not call a rejected save done when a peer stored the same price", async () => {
    const peer = { ...current, id: fixtureId(96), revision: 3, outputUsdPerMillion: "12.000000" };
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: "The model price changed. Reload the saved price before editing again." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ price: peer, canManage: true }));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Update price for openai/model-small" }));
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "12" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));

    expect(
      await dialog.findByText(
        "The saved price is now revision 3. Check it, then save again to replace it. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(dialog.getByRole("alert")).toHaveTextContent("The model price changed.");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps entries typed while a lost save was being checked", async () => {
    const saved = { ...current, id: fixtureId(97), revision: 3, outputUsdPerMillion: "12.000000" };
    let finishReload: (response: Response) => void = () => {};
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(new Promise<Response>((resolve) => (finishReload = resolve)));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Update price for openai/model-small" }));
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "12" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    expect(await dialog.findByText("Checking the saved price…")).toBeVisible();
    await waitFor(() => expect(dialog.getByRole("textbox", { name: "Output" })).toBeEnabled());
    fireEvent.change(dialog.getByRole("textbox", { name: "Output" }), {
      target: { value: "13" },
    });
    await act(async () => {
      finishReload(Response.json({ price: saved, canManage: true }));
      await Promise.resolve();
    });

    // The first save was stored, but the newer entry has not been saved yet.
    expect(
      await dialog.findByText(
        "The saved price is now revision 3. Check it, then save again to replace it. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Output" })).toHaveValue("13");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps asking when the stored price is the same revision the save was based on", async () => {
    // Nothing was stored: the unchanged revision only happens to match what was typed.
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ price: current, canManage: true }));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Update price for openai/model-small" }));
    const dialog = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.click(dialog.getByRole("button", { name: "Save price" }));
    expect(
      await dialog.findByText(
        "The saved price is now revision 2. Check it, then save again to replace it. Your entries are kept.",
      ),
    ).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores a stored price that arrives after its dialog was closed", async () => {
    let finishReload: (response: Response) => void = () => {};
    const fetchPrice = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(new Promise<Response>((resolve) => (finishReload = resolve)));
    vi.stubGlobal("fetch", fetchPrice);
    renderPrices(true);

    fireEvent.click(screen.getByRole("button", { name: "Update price for openai/model-small" }));
    const first = within(screen.getByRole("dialog", { name: "Update model price" }));
    fireEvent.click(first.getByRole("button", { name: "Save price" }));
    expect(await first.findByText("Checking the saved price…")).toBeVisible();
    await waitFor(() => expect(first.getByRole("button", { name: "Cancel" })).toBeEnabled());
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Enter price for openai/model-tiny" }));
    const second = within(screen.getByRole("dialog", { name: "Enter model price" }));
    await act(async () => {
      finishReload(
        Response.json({
          price: { ...current, id: fixtureId(95), revision: 4, sourceNote: "Saved by a peer" },
          canManage: true,
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(fetchPrice).toHaveBeenCalledTimes(2));
    expect(second.queryByText(/The saved price is now revision/)).toBeNull();
    expect(second.queryByText("Saved by a peer")).toBeNull();
    expect(second.queryByText("Checking the saved price…")).toBeNull();
    expect(second.getByRole("button", { name: "Save price" })).toBeEnabled();
    expect(second.getByRole("textbox", { name: "Input" })).toHaveValue("");
  });

  it("shows the rates this comparison used beside the current ones when they differ", () => {
    renderPrices(false);
    const small = screen.getByRole("article", { name: "openai/model-small" });
    const used = facts(small, "Used by this comparison");
    expect(used).toHaveTextContent("$3.75 per million tokens");
    expect(used).toHaveTextContent("$0.5 per million tokens");
    expect(used).toHaveTextContent("$15 per million tokens");
    expect(used).toHaveTextContent("November price list");
    expect(used).toHaveTextContent(`${formatUtcDate(pinned.createdAt)} · Revision 1`);
    const future = facts(small, "Current price, for future comparisons");
    expect(future).toHaveTextContent("$2.5 per million tokens");
    expect(future).toHaveTextContent("Provider price list");
    expect(future).toHaveTextContent(`${formatUtcDate(current.createdAt)} · Revision 2`);
  });

  it("keeps one price display when the comparison used the current price", () => {
    renderPrices(false, [{ ...rows[0], pinned: current, pinnedPrice: current, status: "pinned" }]);
    const small = screen.getByRole("article", { name: "openai/model-small" });
    expect(within(small).getAllByRole("heading", { level: 4 })).toHaveLength(1);
    expect(facts(small, "Current price, used here")).toHaveTextContent("Revision 2");
    expect(within(small).queryByText("Used by this comparison")).toBeNull();
  });

  it("calls a pinned price pinned, not used, when the cost was measured", () => {
    renderPrices(false, [{ ...rows[0], pricedCount: 0 }]);
    const small = screen.getByRole("article", { name: "openai/model-small" });
    expect(facts(small, "Pinned by this comparison")).toHaveTextContent("Revision 1");
    expect(within(small).queryByText("Used by this comparison")).toBeNull();

    cleanup();
    renderPrices(false, [
      { ...rows[0], pinned: current, pinnedPrice: current, pricedCount: 0, status: "pinned" },
    ]);
    const same = screen.getByRole("article", { name: "openai/model-small" });
    expect(facts(same, "Current price, pinned here")).toHaveTextContent("Revision 2");
    expect(within(same).queryByText("Current price, used here")).toBeNull();
  });

  it("falls back to the pinned revision and date when its rates were not read", () => {
    renderPrices(false, [{ ...rows[0], pinnedPrice: null }]);
    const small = screen.getByRole("article", { name: "openai/model-small" });
    expect(small).toHaveTextContent(
      `Pinned in this comparison: revision 1, entered ${formatUtcDate(pinned.createdAt)}.`,
    );
  });

  it("says prices could not be loaded, distinct from no price entered, and offers a retry", () => {
    render(<BenchmarkModelPrices canManage loadFailed rows={rows} workspaceId={workspaceId} />);
    const section = screen.getByRole("region", { name: "Model prices" });
    expect(section).toHaveAttribute("id", "model-prices");
    expect(within(section).getByRole("alert")).toHaveTextContent(
      "Model prices could not be loaded.",
    );
    expect(section).not.toHaveTextContent("No price entered");
    expect(within(section).queryByRole("button", { name: /Enter price|Update price/ })).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when no configuration has an exact model key", () => {
    render(<BenchmarkModelPrices canManage rows={[]} workspaceId={workspaceId} />);
    expect(screen.queryByRole("region", { name: "Model prices" })).toBeNull();
  });
});

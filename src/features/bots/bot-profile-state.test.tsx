// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  botProfileReducer,
  initialBotProfileState,
  useBotProfileEditor,
  type BotProfileChange,
} from "./bot-profile-state";
import type { BotSummary } from "./bot-thread-contracts";

const BOT: BotSummary = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Research",
  status: "active",
  isDefault: false,
  job: "Finds prior art",
  look: "scout",
  color: "teal",
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const refused = (code: string, status = 409) => new Response(JSON.stringify({ code }), { status });
const profile = (fields: Partial<BotSummary>) => ({
  bot: { id: BOT.id, name: BOT.name, job: BOT.job, look: BOT.look, color: BOT.color, ...fields },
});
const sent = (call: number) => ({
  method: fetchMock.mock.calls[call]![1].method as string,
  body: JSON.parse(fetchMock.mock.calls[call]![1].body as string) as Record<string, unknown>,
});

function setup(bot: BotSummary = BOT) {
  const changes: BotProfileChange[] = [];
  const announce = vi.fn();
  const hook = renderHook(
    ({ current }: { current: BotSummary }) =>
      useBotProfileEditor({
        announce,
        bot: current,
        onBotChanged: (change) => {
          changes.push(change);
        },
      }),
    { initialProps: { current: bot } },
  );
  return { ...hook, announce, changes };
}

describe("botProfileReducer", () => {
  it("clears a field's saved or failed state on the next edit", () => {
    let state = initialBotProfileState(BOT);
    state = botProfileReducer(state, { type: "save-succeeded", field: "job", text: "x" });
    expect(state.status.job).toEqual({ phase: "saved" });
    state = botProfileReducer(state, { type: "edited", field: "job", text: "y" });
    expect(state.status.job).toEqual({ phase: "idle" });
    expect(state.job).toBe("y");
  });

  it("keeps what the member typed while a save was in flight", () => {
    let state = botProfileReducer(initialBotProfileState(BOT), {
      type: "edited",
      field: "name",
      text: "Scout",
    });
    state = botProfileReducer(state, { type: "save-succeeded", field: "name" });
    expect(state.name).toBe("Scout");
  });
});

describe("botProfileReducer when the bot changes elsewhere", () => {
  it("shows the new name and job in fields the member has not edited, and keeps an edit", () => {
    let state = initialBotProfileState(BOT);
    state = botProfileReducer(state, { type: "bot-changed", name: "Renamed", job: "New job" });
    expect(state).toMatchObject({ name: "Renamed", job: "New job" });
    state = botProfileReducer(state, { type: "edited", field: "name", text: "Mine" });
    state = botProfileReducer(state, { type: "bot-changed", name: "Again", job: "Newer job" });
    expect(state).toMatchObject({ name: "Mine", job: "Newer job" });
    // Once the edit is stored the field follows the bot again.
    state = botProfileReducer(state, { type: "save-succeeded", field: "name", text: "Mine" });
    state = botProfileReducer(state, { type: "bot-changed", name: "Later", job: "Newer job" });
    expect(state.name).toBe("Later");
  });
});

describe("useBotProfileEditor", () => {
  it("does not put the old name or job back when they changed elsewhere", async () => {
    const { result, rerender, changes } = setup();
    // Another tab renamed the bot and this one refreshed; the member typed nothing here.
    rerender({ current: { ...BOT, name: "Renamed elsewhere", job: "A new job" } });
    expect(result.current.state).toMatchObject({ name: "Renamed elsewhere", job: "A new job" });
    await act(() => result.current.flush());
    await act(() => result.current.commitName());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
  });

  it("stops counting an edit that was typed back to the stored text", async () => {
    const { result, rerender } = setup();
    act(() => result.current.editName("Scout 2"));
    act(() => result.current.editName(BOT.name));
    act(() => result.current.editJob("Something else"));
    act(() => result.current.editJob(BOT.job));
    await act(() => result.current.flush());
    expect(result.current.state.edited).toEqual({ name: false, job: false });
    // So a rename made elsewhere afterwards is shown, and closing the panel leaves it alone.
    rerender({ current: { ...BOT, name: "Renamed elsewhere", job: "A new job" } });
    expect(result.current.state).toMatchObject({ name: "Renamed elsewhere", job: "A new job" });
    await act(() => result.current.flush());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps and saves what the member typed when the bot changes elsewhere meanwhile", async () => {
    fetchMock.mockResolvedValueOnce(ok({ bot: { id: BOT.id, name: "Mine" } }));
    const { result, rerender, changes } = setup();
    act(() => result.current.editName("Mine"));
    rerender({ current: { ...BOT, name: "Renamed elsewhere" } });
    expect(result.current.state.name).toBe("Mine");
    await act(() => result.current.flush());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(changes).toEqual([{ name: "Mine" }]);
  });

  it("renames when the member leaves the name, through the rename rules", async () => {
    fetchMock.mockResolvedValue(ok({ bot: { id: BOT.id, name: "Scout" } }));
    const { result, changes, announce } = setup();
    act(() => result.current.editName("  Scout "));
    await act(() => result.current.commitName());
    expect(sent(0)).toEqual({ method: "PATCH", body: { name: "  Scout " } });
    expect(changes).toEqual([{ name: "Scout" }]);
    expect(result.current.state.name).toBe("Scout");
    expect(result.current.state.status.name).toEqual({ phase: "saved" });
    expect(announce).toHaveBeenCalledWith("Renamed to Scout.");
  });

  it("sends nothing for an unchanged or invalid name, and flags an empty one", async () => {
    const { result } = setup();
    act(() => result.current.editName(" Research "));
    await act(() => result.current.commitName());
    expect(result.current.state.name).toBe("Research");
    act(() => result.current.editName("   "));
    await act(() => result.current.commitName());
    expect(result.current.state.nameTried).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a refused rename next to the field", async () => {
    fetchMock.mockResolvedValue(refused("name_taken"));
    const { result, changes } = setup();
    act(() => result.current.editName("Wallie"));
    await act(() => result.current.commitName());
    expect(result.current.state.status.name).toEqual({ phase: "failed", error: "name_taken" });
    expect(result.current.state.name).toBe("Wallie");
    expect(changes).toEqual([]);
  });

  it("saves the job, normalized by the server", async () => {
    fetchMock.mockResolvedValue(ok(profile({ job: "Finds prior art\nand summarises it" })));
    const { result, changes } = setup();
    act(() => result.current.editJob("Finds prior art\r\nand summarises it  "));
    await act(() => result.current.commitJob());
    expect(sent(0)).toEqual({
      method: "PATCH",
      body: { job: "Finds prior art\r\nand summarises it  " },
    });
    expect(changes).toEqual([{ job: "Finds prior art\nand summarises it" }]);
    expect(result.current.state.job).toBe("Finds prior art\nand summarises it");
  });

  it("does not send a job over the limit", async () => {
    const { result } = setup();
    act(() => result.current.editJob("j".repeat(601)));
    await act(() => result.current.commitJob());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets the default bot change its job but never its name, look or colour", async () => {
    fetchMock.mockResolvedValue(ok(profile({ name: "Wallie", job: "Watches my reviews" })));
    const { result, changes } = setup({ ...BOT, name: "Wallie", isDefault: true });
    act(() => result.current.editName("Wallie 2"));
    await act(() => result.current.commitName());
    act(() => result.current.chooseLook("boxy"));
    act(() => result.current.chooseColor("pink"));
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => result.current.editJob("Watches my reviews"));
    await act(() => result.current.commitJob());
    expect(sent(0).body).toEqual({ job: "Watches my reviews" });
    expect(changes).toEqual([{ job: "Watches my reviews" }]);
  });

  it("changes nothing on an archived bot", async () => {
    const { result } = setup({ ...BOT, status: "archived" });
    act(() => result.current.editJob("New job"));
    await act(() => result.current.flush());
    act(() => result.current.chooseLook("boxy"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a look at once and sends picks made while saving together", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    fetchMock.mockResolvedValueOnce(ok(profile({ look: "dot", color: "pink" })));
    const { result, changes } = setup();
    act(() => result.current.chooseLook("boxy"));
    expect(changes).toEqual([{ look: "boxy" }]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent(0).body).toEqual({ look: "boxy" });
    act(() => result.current.chooseLook("visor"));
    act(() => result.current.chooseLook("dot"));
    act(() => result.current.chooseColor("pink"));
    await act(async () => answer(ok(profile({ look: "boxy" }))));
    await vi.waitFor(() =>
      expect(result.current.state.status.appearance).toEqual({ phase: "saved" }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(1).body).toEqual({ look: "dot", color: "pink" });
  });

  it("saves a pick back to the opening look after the look changed elsewhere", async () => {
    fetchMock.mockResolvedValue(ok(profile({ look: "scout" })));
    const { result, rerender } = setup();
    // Another tab stored "dot"; a read of the thread brought it here.
    rerender({ current: { ...BOT, look: "dot" } });
    act(() => result.current.chooseLook("scout"));
    await vi.waitFor(() =>
      expect(result.current.state.status.appearance).toEqual({ phase: "saved" }),
    );
    expect(sent(0).body).toEqual({ look: "scout" });
  });

  it("does not take a pick the thread shows back as stored while it is saving", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    fetchMock.mockResolvedValueOnce(ok(profile({ look: "scout" })));
    const { result, rerender } = setup();
    act(() => result.current.chooseLook("boxy"));
    // The chat shows the pick at once, so the panel's bot changes before the save lands.
    rerender({ current: { ...BOT, look: "boxy" } });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => answer(ok(profile({ look: "boxy" }))));
    await vi.waitFor(() =>
      expect(result.current.state.status.appearance).toEqual({ phase: "saved" }),
    );
    act(() => result.current.chooseLook("scout"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sent(1).body).toEqual({ look: "scout" });
  });

  it("puts the stored look back when the server refuses a pick", async () => {
    fetchMock.mockResolvedValue(refused("invalid_color", 422));
    const { result, changes, announce } = setup();
    act(() => result.current.chooseColor("amber"));
    await vi.waitFor(() =>
      expect(result.current.state.status.appearance).toEqual({
        phase: "failed",
        error: "invalid_color",
      }),
    );
    expect(changes).toEqual([{ color: "amber" }, { look: "scout", color: "teal" }]);
    expect(announce).toHaveBeenCalledWith("Choose one of the colours shown.");
  });

  it.each([
    { field: "name", from: "Research", to: "Scout" },
    { field: "job", from: "Old job", to: "New job" },
  ] as const)(
    "saves a $field changed back while its save is running",
    async ({ field, from, to }) => {
      let answer!: (response: Response) => void;
      const stored = (value: string) => ok(profile({ [field]: value }));
      fetchMock.mockImplementationOnce(
        () => new Promise<Response>((resolve) => (answer = resolve)),
      );
      fetchMock.mockResolvedValueOnce(stored(from));
      const { result, changes } = setup({ ...BOT, [field]: from });
      const { edit, commit } =
        field === "name"
          ? { edit: result.current.editName, commit: result.current.commitName }
          : { edit: result.current.editJob, commit: result.current.commitJob };
      act(() => edit(to));
      act(() => void commit());
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      act(() => edit(from));
      act(() => void commit());
      await act(async () => answer(stored(to)));
      await vi.waitFor(() => expect(changes).toEqual([{ [field]: to }, { [field]: from }]));
      expect(result.current.state[field]).toBe(from);
    },
  );

  it("saves a name and job still being typed when the panel closes", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ bot: { id: BOT.id, name: "Scout" } }))
      .mockResolvedValueOnce(ok(profile({ job: "New job" })));
    const { result, changes } = setup();
    act(() => {
      result.current.editName("Scout");
      result.current.editJob("New job");
    });
    await act(() => result.current.flush());
    expect(changes).toEqual([{ name: "Scout" }, { job: "New job" }]);
  });
});

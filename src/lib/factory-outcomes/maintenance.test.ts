import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { processFactoryFlowProjection } from "./maintenance";

const batch = (processed: number, hasMore: boolean) => ({
  data: { processed, hasMore },
  error: null,
});
const failed = { data: null, error: { message: "Private maintenance failure" } };

/** Answers each projection call in turn; `answer` gets the call's number, from 1. */
function projector(answer: (call: number) => object) {
  const rpc = vi.fn();
  rpc.mockImplementation(() => {
    const response = answer(rpc.mock.calls.length);
    return { abortSignal: vi.fn().mockResolvedValue(response) };
  });
  return rpc;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("clears a backlog of many batches in one tick", async () => {
  let queued = 1_000;
  const rpc = projector(() => batch(25, (queued -= 25) > 0));

  await expect(processFactoryFlowProjection({ rpc })).resolves.toEqual({
    processed: 1_000,
    hasMore: false,
  });
  expect(rpc).toHaveBeenCalledTimes(40);
  expect(rpc).toHaveBeenLastCalledWith("process_factory_flow_projection", { p_limit: 25 });
});

it("asks once when the queue is empty", async () => {
  const rpc = projector(() => batch(0, false));

  await processFactoryFlowProjection({ rpc });
  expect(rpc).toHaveBeenCalledOnce();
});

it("starts no batch after its slice ends and reports that work remains", async () => {
  const rpc = projector(() => {
    vi.advanceTimersByTime(1_000);
    return batch(25, true);
  });

  await expect(processFactoryFlowProjection({ rpc }, { sliceMs: 5_000 })).resolves.toEqual({
    processed: 125,
    hasMore: true,
  });
  expect(rpc).toHaveBeenCalledTimes(5);
});

it("stops after the current batch when the worker shuts down", async () => {
  const rpc = projector(() => batch(25, true));

  await processFactoryFlowProjection({ rpc }, { isShuttingDown: () => rpc.mock.calls.length >= 2 });
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("does not spin on a factory that another worker has locked", async () => {
  const rpc = projector(() => batch(0, true));

  await processFactoryFlowProjection({ rpc });
  expect(rpc).toHaveBeenCalledTimes(25);
});

it("reaches a backlog queued behind 12 factories that have no sessions", async () => {
  const rpc = projector((call) => batch(call > 12 ? 25 : 0, call < 32));

  await expect(processFactoryFlowProjection({ rpc })).resolves.toEqual({
    processed: 500,
    hasMore: false,
  });
});

it("counts only batches in a row that project nothing", async () => {
  const rpc = projector((call) => batch(call % 20 === 0 ? 25 : 0, call < 60));

  await expect(processFactoryFlowProjection({ rpc })).resolves.toEqual({
    processed: 75,
    hasMore: false,
  });
});

it("stops at a call that fails, so a call that times out is not repeated", async () => {
  const rpc = projector((call) => (call === 3 ? failed : batch(25, call < 10)));

  await expect(processFactoryFlowProjection({ rpc })).rejects.toThrow(
    "Could not process factory flow projections.",
  );
  expect(rpc).toHaveBeenCalledTimes(3);
});

it("rejects an invalid result", async () => {
  const rpc = projector(() => batch(26, true));

  await expect(processFactoryFlowProjection({ rpc })).rejects.toThrow(
    "Could not process factory flow projections.",
  );
  expect(rpc).toHaveBeenCalledOnce();
});

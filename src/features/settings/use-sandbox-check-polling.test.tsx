// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useSandboxCheckPolling } from "./use-sandbox-check-polling";

const check = { id: "check-1", status: "success" };
let answers: PromiseWithResolvers<Response>[];
let signals: AbortSignal[];

beforeEach(() => {
  vi.useFakeTimers();
  answers = [];
  signals = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      signals.push(init.signal!);
      answers.push(Promise.withResolvers<Response>());
      return answers.at(-1)!.promise;
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function poll() {
  const props = {
    checkId: "check-1",
    describeError: () => null,
    errorText: "Try again.",
    onCheck: vi.fn(),
    onError: vi.fn(),
    url: "/check" as string | null,
  };
  return { props, ...renderHook(useSandboxCheckPolling, { initialProps: props }) };
}
const tick = () => act(() => vi.advanceTimersByTimeAsync(2_000));
const answer = (body: unknown, status = 200) =>
  act(async () => answers.at(-1)!.resolve(Response.json(body, { status })));

it("hands an answer to the handler of the latest render, not the one that asked", async () => {
  const { props, rerender } = poll();
  await tick();
  const onCheck = vi.fn();
  rerender({ ...props, onCheck });
  await answer({ check });
  expect(onCheck).toHaveBeenCalledExactlyOnceWith(check);
  expect(props.onCheck).not.toHaveBeenCalled();
});

it("asks one question at a time and keeps asking after a refusal", async () => {
  const { props } = poll();
  await tick();
  await tick();
  expect(fetch).toHaveBeenCalledOnce();
  await answer({}, 503);
  expect(props.onError).toHaveBeenCalledExactlyOnceWith("Try again.");
  await tick();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([{ url: null }, { checkId: "check-2" }])(
  "drops the answer in flight on %j",
  async (next) => {
    const { props, rerender } = poll();
    await tick();
    rerender({ ...props, ...next });
    expect(signals[0]!.aborted).toBe(true);
    await answer({ check });
    expect(props.onCheck).not.toHaveBeenCalled();
    expect(props.onError).not.toHaveBeenCalled();
  },
);

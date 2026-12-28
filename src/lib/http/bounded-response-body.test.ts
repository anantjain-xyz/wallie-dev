import { describe, expect, it, vi } from "vitest";

import { readBoundedResponseBytes } from "./bounded-response-body";

const signal = new AbortController().signal;

function streamed(chunks: number[][], cancel = vi.fn(), headers?: HeadersInit) {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(Uint8Array.from(chunk));
      else controller.close();
    },
    cancel,
  });
  return new Response(body, { headers });
}

describe("readBoundedResponseBytes", () => {
  it("joins the chunks of a body up to the limit", async () => {
    const bytes = await readBoundedResponseBytes(streamed([[1, 2], [3]]), 3, signal);
    expect(bytes).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it("returns null without a body, and cancels one that is or says it is too large", async () => {
    expect(await readBoundedResponseBytes(new Response(null), 3, signal)).toBeNull();
    const received = vi.fn();
    expect(
      await readBoundedResponseBytes(streamed([[1, 2], [3, 4], [5]], received), 3, signal),
    ).toBeNull();
    expect(received).toHaveBeenCalledOnce();
    const declared = vi.fn();
    const response = streamed([[1]], declared, { "content-length": "4" });
    expect(await readBoundedResponseBytes(response, 3, signal)).toBeNull();
    expect(declared).toHaveBeenCalledOnce();
  });

  it("throws the abort reason and cancels, before or during the read", async () => {
    const before = vi.fn();
    const reason = new Error("stopped");
    await expect(
      readBoundedResponseBytes(streamed([[1]], before), 3, AbortSignal.abort(reason)),
    ).rejects.toBe(reason);
    expect(before).toHaveBeenCalledOnce();

    const cancel = vi.fn();
    const controller = new AbortController();
    const stalled = new Response(new ReadableStream({ cancel }));
    const read = readBoundedResponseBytes(stalled, 3, controller.signal);
    controller.abort(reason);
    await expect(read).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("passes a failed stream's error through", async () => {
    const failure = new Error("connection lost");
    const response = new Response(
      new ReadableStream({ start: (controller) => controller.error(failure) }),
    );
    await expect(readBoundedResponseBytes(response, 3, signal)).rejects.toBe(failure);
  });
});

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BENCHMARK_INFERENCE_PROVIDERS } from "./inference-providers";
import { relayBenchmarkInference, type BenchmarkInferenceRelayStore } from "./inference-relay";
import { responseFrameData, startInferenceScope } from "./inference-relay-scope";

const openrouter = BENCHMARK_INFERENCE_PROVIDERS.openrouter;
const requestId = "a4400000-0000-4000-8000-000000000001";
const model = "deepseek/deepseek-chat-v3.1";

function permitFor(milliseconds: number) {
  return { requestId, deadlineAt: new Date(Date.now() + milliseconds).toISOString() };
}

function storeWith(
  behavior: Pick<BenchmarkInferenceRelayStore, "isOpen" | "finish">,
): BenchmarkInferenceRelayStore {
  return {
    bind: async () => true,
    begin: async () => ({
      ...permitFor(30_000),
      model,
      encryptedApiKey: "sealed-fixture",
      providerId: "openrouter",
    }),
    recordModelConflict: async () => true,
    ...behavior,
  };
}

describe("inference relay invariants", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Fix: a4493d43 (#1026)
  it("cancels a request only when a status read finds it closed, or fails, before the request is settled", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            answer: fc.constantFrom("open", "open", "closed", "failed"),
            // Even times for reads and odd ones for the settlement: they never tie.
            takes: fc.integer({ min: 1, max: 1_000 }).map((value) => value * 2),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        // Mostly while the first read, which starts after one second, may be in flight.
        fc
          .oneof(
            { weight: 4, arbitrary: fc.integer({ min: 500, max: 1_000 }) },
            { weight: 1, arbitrary: fc.integer({ min: 0, max: 4_000 }) },
          )
          .map((value) => value * 2 + 1),
        fc.constantFrom("completed" as const, "failed" as const),
        async (reads, settleAt, status) => {
          let settled = false;
          let refusedBeforeSettlement = false;
          const pending = [...reads];
          const finished: string[] = [];
          const scope = startInferenceScope(
            storeWith({
              async isOpen() {
                const read = pending.shift();
                if (!read) return true;
                await new Promise((resolve) => setTimeout(resolve, read.takes));
                if (read.answer !== "open" && !settled) refusedBeforeSettlement = true;
                if (read.answer === "failed") throw new Error("The status read failed.");
                return read.answer === "open";
              },
              async finish(_, settlement) {
                finished.push(settlement.status);
                return true;
              },
            }),
            openrouter,
            permitFor(60_000),
            new AbortController().signal,
          );
          setTimeout(() => {
            settled = true;
            void scope.settle({ status });
          }, settleAt);
          await vi.advanceTimersByTimeAsync(20_000);
          expect(scope.signal.aborted).toBe(refusedBeforeSettlement);
          expect(finished).toEqual([refusedBeforeSettlement ? "unavailable" : status]);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: a4493d43 (#1026)
  it("yields every frame that came before an abort and none after it, however the bytes were split", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            text: fc.stringMatching(/^[a-zé]{1,6}$/),
            before: fc.constantFrom("", ": keep-alive\n\n", "event: delta\n"),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.array(fc.nat({ max: 200 }), { maxLength: 4 }),
        fc.nat({ max: 9 }),
        async (frames, cuts, abortAfter) => {
          const bytes = new TextEncoder().encode(
            frames.map(({ text, before }) => `${before}data: ${text}\n\n`).join(""),
          );
          const edges = [0, ...cuts.map((cut) => Math.min(cut, bytes.length)), bytes.length].sort(
            (a, b) => a - b,
          );
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const [index, edge] of edges.entries())
                if (index && edge > edges[index - 1])
                  controller.enqueue(bytes.slice(edges[index - 1], edge));
              controller.close();
            },
          });
          const abort = new AbortController();
          const received: string[] = [];
          if (abortAfter === 0) abort.abort();
          const read = async () => {
            for await (const data of responseFrameData(body, abort.signal)) {
              received.push(data);
              if (received.length === abortAfter) abort.abort();
            }
          };
          await read().catch((error: unknown) => {
            if (!abort.signal.aborted) throw error;
          });
          expect(received).toEqual(frames.map(({ text }) => text).slice(0, abortAfter));
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: a4493d43 (#1026)
  it("records the model an unpinned stream reported before it was cut off, even when the first settlement call fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: 3 }),
        // An unpinned provider may serve another model than the one requested.
        fc.constantFrom(model, `${model}-0905`, "qwen/qwen3-coder"),
        fc.constantFrom(
          "reader canceled",
          "client disconnected",
          "upstream ended",
          "upstream failed",
          "request closed",
          "deadline passed",
        ),
        fc.boolean(),
        async (frames, reported, ending, firstCallFails) => {
          const recorded: Array<string | undefined> = [];
          let calls = 0;
          const client = new AbortController();
          let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
          const response = await relayBenchmarkInference(
            new Request(openrouter.inferenceUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                model,
                messages: [{ role: "user", content: "Say hi." }],
                stream: true,
              }),
            }),
            { teamId: "team_fixture", projectId: "prj_fixture", sandboxId: "sbx_fixture" },
            {
              store: storeWith({
                isOpen: async () => ending !== "request closed",
                async finish(_, settlement) {
                  if (calls++ === 0 && firstCallFails) throw new Error("Settlement call failed.");
                  recorded.push(settlement.observedModel);
                  return true;
                },
              }),
              providerId: "openrouter",
              signal: client.signal,
              decrypt: () => "provider-fixture",
              fetch: async () =>
                new Response(
                  new ReadableStream<Uint8Array>({
                    start(controller) {
                      upstream = controller;
                    },
                  }),
                  { headers: { "Content-Type": "text/event-stream" } },
                ),
            },
          );
          const reader = response.body!.getReader();
          for (let frame = 0; frame < frames; frame++) {
            const chunk = {
              id: "gen-fixture",
              object: "chat.completion.chunk",
              model: reported,
              choices: [{ index: 0, delta: { content: "x" }, finish_reason: null }],
            };
            upstream?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
            await reader.read();
          }
          const rest = reader.read().catch(() => undefined);
          if (ending === "reader canceled") await reader.cancel();
          if (ending === "client disconnected") client.abort();
          if (ending === "upstream ended") upstream?.close();
          if (ending === "upstream failed") upstream?.error(new Error("Connection reset."));
          await vi.advanceTimersByTimeAsync(ending === "deadline passed" ? 31_000 : 1_500);
          await rest;
          // Without a reported model there is nothing to lose, so a failed call is final.
          if (frames === 0) expect(recorded).toEqual(firstCallFails ? [] : [undefined]);
          else expect(recorded).toEqual([reported]);
        },
      ),
      { numRuns: 150 },
    );
  });
});

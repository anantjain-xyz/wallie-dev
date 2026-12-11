import "server-only";

import type { ProxyMeta } from "@vercel/sandbox";
import { z } from "zod";

import {
  isAcceptedBenchmarkInferenceModel,
  readBenchmarkInferenceObservedIdentity,
  type BenchmarkInferenceObservedIdentity,
} from "./inference-identity";
import type { BenchmarkInferenceProvider } from "./inference-providers";
import { readBenchmarkInferenceUsage, type BenchmarkInferenceUsage } from "./inference-usage";

// The parts of the relay every wire protocol shares: the settlement scope of
// one authorized request, bounded reading of the upstream body, and the
// provider's identity and usage policy applied to a parsed response.
export const maxResponseBytes = 8 * 1024 * 1024;
export const rpcTimeoutMs = 5_000;
const monitorIntervalMs = 1_000;
const maxRelayMs = 280_000;

function hasOnlyLocalSchemaReferences(schema: Record<string, unknown>) {
  const pending: unknown[] = [schema];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) continue;
    for (const [key, child] of Object.entries(value)) {
      if (key === "$id" || key === "$anchor" || key === "$dynamicAnchor") return false;
      if (
        ["$ref", "$dynamicRef", "$recursiveRef"].includes(key) &&
        (typeof child !== "string" || !child.startsWith("#"))
      )
        return false;
      pending.push(child);
    }
  }
  return true;
}

/** A tool or output JSON schema that references nothing outside itself. */
export const localSchema = z.record(z.unknown()).refine(hasOnlyLocalSchemaReferences);

export type Identity = Pick<ProxyMeta, "teamId" | "projectId" | "sandboxId">;
export type Settlement = {
  status: "completed" | "failed" | "unavailable";
  observedModel?: string;
  observedFingerprint?: string;
} & Partial<BenchmarkInferenceUsage>;

export type BenchmarkInferenceRelayStore = {
  bind: (identity: Identity, nonceDigest: string, signal: AbortSignal) => Promise<boolean>;
  begin: (identity: Identity, requestDigest: string, signal: AbortSignal) => Promise<unknown>;
  isOpen: (requestId: string, signal: AbortSignal) => Promise<boolean>;
  finish: (requestId: string, settlement: Settlement, signal: AbortSignal) => Promise<boolean>;
  /** Record another model the same response reported after its observed model. */
  recordModelConflict: (requestId: string, model: string, signal: AbortSignal) => Promise<boolean>;
};

/**
 * Settle one authorized request exactly once. Cancellation, delivery denial
 * and the deadline settle it as unavailable. For a provider-unpinned provider
 * that settlement carries the identity the relay already accepted from the
 * response, so a cancelled request still counts toward the trial's reported
 * identity; a pinned request settles as before, without one.
 */
export function startInferenceScope(
  store: BenchmarkInferenceRelayStore,
  provider: Pick<BenchmarkInferenceProvider, "modelPinning">,
  permit: { requestId: string; deadlineAt: string },
  clientSignal: AbortSignal,
) {
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, clientSignal]);
  const deadlineMs = Math.min(maxRelayMs, Date.parse(permit.deadlineAt) - Date.now());
  const deadline = setTimeout(() => abort.abort(), Math.max(0, deadlineMs));
  let monitor: ReturnType<typeof setTimeout> | undefined;
  let settled: Promise<boolean> | undefined;
  let observed: BenchmarkInferenceObservedIdentity | undefined;
  function settle(result: Settlement) {
    if (!settled) {
      clearTimeout(deadline);
      clearTimeout(monitor);
      signal.removeEventListener("abort", settleUnavailable);
      const sent =
        result.status === "unavailable" && !result.observedModel && observed
          ? {
              ...result,
              observedModel: observed.model,
              ...(observed.fingerprint ? { observedFingerprint: observed.fingerprint } : {}),
            }
          : result;
      const finish = () => store.finish(permit.requestId, sent, AbortSignal.timeout(rpcTimeoutMs));
      // A lost identity could let a trial that reported two models read as
      // one. A provider-unpinned settlement that carries a model therefore
      // gets one more attempt when the call itself fails; the settlement is
      // idempotent, and a refusal is final.
      settled = (
        provider.modelPinning === "provider-unpinned" && sent.observedModel
          ? finish().catch(finish)
          : finish()
      ).catch(() => false);
    }
    return settled;
  }
  /** Remember an identity the provider policy accepted, for an unavailable settlement. */
  function observe(identity: BenchmarkInferenceObservedIdentity) {
    if (provider.modelPinning === "provider-unpinned" && !settled) observed ??= identity;
  }
  /**
   * Record that the response went on to report another model, after the
   * settlement that carries the first. The trial then counts both, so it
   * reads as mixed whatever its other requests report.
   */
  async function conflict(model: string) {
    await settled;
    const record = () =>
      store.recordModelConflict(permit.requestId, model, AbortSignal.timeout(rpcTimeoutMs));
    return record()
      .catch(record)
      .catch(() => false);
  }
  function settleUnavailable() {
    void settle({ status: "unavailable" });
  }
  async function poll() {
    try {
      if (
        !settled &&
        !signal.aborted &&
        !(await store.isOpen(
          permit.requestId,
          AbortSignal.any([signal, AbortSignal.timeout(rpcTimeoutMs)]),
        )) &&
        // Settling closes the request, so a read that raced the settlement
        // must not cancel a result that is already recorded.
        !settled
      ) {
        abort.abort();
      }
    } catch {
      if (!settled) abort.abort();
    }
    if (!settled && !signal.aborted) monitor = setTimeout(() => void poll(), monitorIntervalMs);
  }
  signal.addEventListener("abort", settleUnavailable, { once: true });
  if (deadlineMs <= 0 || signal.aborted) {
    abort.abort();
    settleUnavailable();
  } else {
    monitor = setTimeout(() => void poll(), monitorIntervalMs);
  }
  return { signal, abort, settle, observe, conflict };
}
export type InferenceScope = ReturnType<typeof startInferenceScope>;

export async function* responseText(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  function cancelReader() {
    void reader.cancel().catch(() => undefined);
  }
  signal.addEventListener("abort", cancelReader, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error("Benchmark inference response is too large.");
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    signal.removeEventListener("abort", cancelReader);
    cancelReader();
    reader.releaseLock();
  }
}

/** The `data` payload of each server-sent event frame, comments skipped. */
export async function* responseFrameData(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  let pending = "";
  for await (const chunk of responseText(body, signal)) {
    pending += chunk;
    for (;;) {
      const separator = /\r?\n\r?\n/.exec(pending);
      if (!separator) break;
      const frame = pending.slice(0, separator.index);
      pending = pending.slice(separator.index + separator[0].length);
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) {
        // Frames buffered before an abort stay behind.
        signal.throwIfAborted();
        yield data;
      }
    }
  }
  if (pending.trim()) throw new Error("Benchmark inference SSE frame was incomplete.");
}

/**
 * The identity a response reported, when it satisfies the provider's pinning
 * policy for the requested model; undefined otherwise.
 */
export function acceptedIdentity(
  provider: BenchmarkInferenceProvider,
  expectedModel: string,
  response: unknown,
) {
  const identity = readBenchmarkInferenceObservedIdentity(provider, response);
  return identity && isAcceptedBenchmarkInferenceModel(provider, expectedModel, identity.model)
    ? identity
    : undefined;
}

export function observedSettlement(
  provider: BenchmarkInferenceProvider,
  expectedModel: string,
  status: "completed" | "failed",
  response: { readonly usage?: unknown },
) {
  const identity = acceptedIdentity(provider, expectedModel, response);
  if (!identity) return { status: "failed" } satisfies Settlement;
  return {
    status,
    observedModel: identity.model,
    ...(identity.fingerprint ? { observedFingerprint: identity.fingerprint } : {}),
    ...readBenchmarkInferenceUsage(provider, response.usage),
  } satisfies Settlement;
}

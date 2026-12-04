import { describe, expect, it } from "vitest";

import {
  benchmarkInferenceReceiptIdentitySchema,
  isAcceptedBenchmarkInferenceModel,
  isAcceptedBenchmarkInferenceReceipt,
  readBenchmarkInferenceObservedIdentity,
} from "./inference-identity";
import { BENCHMARK_INFERENCE_PROVIDERS } from "./inference-providers";

const openai = BENCHMARK_INFERENCE_PROVIDERS.openai;
// No registered provider is provider-unpinned yet. This policy exists only in
// the test, the way a later registry entry would declare it.
const unpinned = {
  observedModelSource: "model+fingerprint",
  modelPinning: "provider-unpinned",
} as const;

describe("benchmark inference model identity", () => {
  it("keeps OpenAI pinned and read from response.model", () => {
    expect(openai.modelPinning).toBe("pinned");
    expect(openai.observedModelSource).toBe("response.model");
    expect(
      readBenchmarkInferenceObservedIdentity(openai, {
        model: "gpt-4.1-2025-04-14",
        system_fingerprint: "fp_ignored",
      }),
    ).toEqual({ model: "gpt-4.1-2025-04-14" });
  });

  it("reads no identity from a response without a usable model", () => {
    for (const source of ["response.model", "model+fingerprint", "modelVersion"] as const) {
      for (const response of [
        undefined,
        null,
        "gpt-4.1-2025-04-14",
        {},
        { model: "" },
        { model: 7 },
        { model: "x".repeat(201) },
      ]) {
        expect(
          readBenchmarkInferenceObservedIdentity({ observedModelSource: source }, response),
        ).toBeUndefined();
      }
    }
  });

  it("reads a model and its fingerprint for a model+fingerprint source", () => {
    expect(
      readBenchmarkInferenceObservedIdentity(unpinned, {
        model: "moving-chat",
        system_fingerprint: "fp_a1b2",
      }),
    ).toEqual({ model: "moving-chat", fingerprint: "fp_a1b2" });
  });

  it("treats a missing or malformed fingerprint as absent, not an error", () => {
    for (const fingerprint of [undefined, null, "", 42, "f".repeat(201), { id: "fp" }]) {
      expect(
        readBenchmarkInferenceObservedIdentity(unpinned, {
          model: "moving-chat",
          ...(fingerprint === undefined ? {} : { system_fingerprint: fingerprint }),
        }),
      ).toEqual({ model: "moving-chat" });
    }
  });

  it("does not read modelVersion until a provider uses it", () => {
    expect(
      readBenchmarkInferenceObservedIdentity(
        { observedModelSource: "modelVersion" },
        { model: "gemini-2.5-pro", modelVersion: "gemini-2.5-pro" },
      ),
    ).toBeUndefined();
  });

  it("requires a pinned provider to report exactly the requested model", () => {
    expect(
      isAcceptedBenchmarkInferenceModel(openai, "gpt-4.1-2025-04-14", "gpt-4.1-2025-04-14"),
    ).toBe(true);
    for (const observed of ["gpt-4.1", "gpt-4.1-2025-04-15", "GPT-4.1-2025-04-14", "", null]) {
      expect(isAcceptedBenchmarkInferenceModel(openai, "gpt-4.1-2025-04-14", observed)).toBe(false);
    }
  });

  it("accepts any reported model for a provider-unpinned provider", () => {
    expect(isAcceptedBenchmarkInferenceModel(unpinned, "moving-chat", "moving-chat")).toBe(true);
    expect(isAcceptedBenchmarkInferenceModel(unpinned, "moving-chat", "moving-chat-0324")).toBe(
      true,
    );
    expect(isAcceptedBenchmarkInferenceModel(unpinned, "moving-chat", "")).toBe(false);
    expect(isAcceptedBenchmarkInferenceModel(unpinned, "moving-chat", null)).toBe(false);
  });

  it("accepts a pinned receipt only in its earlier shape with the requested model", () => {
    const receipt = (value: unknown) => benchmarkInferenceReceiptIdentitySchema.parse(value);
    expect(
      isAcceptedBenchmarkInferenceReceipt(
        openai,
        "gpt-4.1-2025-04-14",
        receipt({ observedModel: "gpt-4.1-2025-04-14" }),
      ),
    ).toBe(true);
    expect(
      isAcceptedBenchmarkInferenceReceipt(
        openai,
        "gpt-4.1-2025-04-14",
        receipt({ observedModel: "gpt-4.1-2025-08-07" }),
      ),
    ).toBe(false);
    expect(
      isAcceptedBenchmarkInferenceReceipt(
        openai,
        "gpt-4.1-2025-04-14",
        receipt({ observedModel: null }),
      ),
    ).toBe(false);
    expect(
      isAcceptedBenchmarkInferenceReceipt(
        openai,
        "gpt-4.1-2025-04-14",
        receipt({
          observedModel: "gpt-4.1-2025-04-14",
          modelPinning: "provider-unpinned",
          observedFingerprint: null,
          reportedIdentity: "single",
        }),
      ),
    ).toBe(false);
  });

  it("keeps a provider-unpinned receipt with a single or mixed identity", () => {
    const receipt = (value: unknown) => benchmarkInferenceReceiptIdentitySchema.parse(value);
    for (const value of [
      {
        observedModel: "moving-chat-0324",
        modelPinning: "provider-unpinned",
        observedFingerprint: "fp_a1b2",
        reportedIdentity: "single",
      },
      {
        observedModel: "moving-chat",
        modelPinning: "provider-unpinned",
        observedFingerprint: null,
        reportedIdentity: "single",
      },
      {
        observedModel: null,
        modelPinning: "provider-unpinned",
        observedFingerprint: null,
        reportedIdentity: "mixed",
      },
    ]) {
      expect(isAcceptedBenchmarkInferenceReceipt(unpinned, "moving-chat", receipt(value))).toBe(
        true,
      );
    }
    for (const value of [
      { observedModel: "moving-chat" },
      {
        observedModel: null,
        modelPinning: "provider-unpinned",
        observedFingerprint: null,
        reportedIdentity: "single",
      },
    ]) {
      expect(isAcceptedBenchmarkInferenceReceipt(unpinned, "moving-chat", receipt(value))).toBe(
        false,
      );
    }
    expect(
      benchmarkInferenceReceiptIdentitySchema.safeParse({
        observedModel: "moving-chat",
        modelPinning: "pinned",
      }).success,
    ).toBe(false);
  });
});

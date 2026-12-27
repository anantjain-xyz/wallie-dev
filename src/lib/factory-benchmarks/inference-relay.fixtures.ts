import { vi } from "vitest";

import type { BenchmarkInferenceRelayStore } from "./inference-relay";

/** A relay store that accepts everything and grants this permit for the next 30 seconds. */
export function relayStore(permit: { requestId: string; model: string; providerId?: string }) {
  return {
    bind: vi.fn<BenchmarkInferenceRelayStore["bind"]>().mockResolvedValue(true),
    begin: vi.fn<BenchmarkInferenceRelayStore["begin"]>().mockImplementation(async () => ({
      deadlineAt: new Date(Date.now() + 30_000).toISOString(),
      encryptedApiKey: "sealed-fixture",
      ...permit,
    })),
    finish: vi.fn<BenchmarkInferenceRelayStore["finish"]>().mockResolvedValue(true),
    isOpen: vi.fn<BenchmarkInferenceRelayStore["isOpen"]>().mockResolvedValue(true),
    recordModelConflict: vi
      .fn<BenchmarkInferenceRelayStore["recordModelConflict"]>()
      .mockResolvedValue(true),
  };
}

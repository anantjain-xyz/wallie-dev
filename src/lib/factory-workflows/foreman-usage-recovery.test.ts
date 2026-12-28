import { expect, it, vi } from "vitest";

import { retainForemanUsage } from "./foreman-usage-recovery";

vi.mock("@/lib/secrets/crypto", () => ({
  encryptSecretValue: (value: string) => value,
  decryptSecretValue: (value: string) => value,
}));

const id = (slot: number) => `67300000-0000-4000-8000-${String(slot).padStart(12, "0")}`;

it("retains usage under every receipt id the settlement accepts", async () => {
  const upload = vi.fn().mockResolvedValue({ error: null });
  const admin = { storage: { from: () => ({ upload }) } };
  const usage = { inputTokens: 10, outputTokens: 4, costUsd: null };

  await retainForemanUsage(
    admin as never,
    {
      p_root_session_id: id(1),
      p_workspace_id: id(2),
      p_factory_id: id(3),
      p_expected_generation: 1,
      p_ownership_token: id(4),
      occurrenceId: id(5),
      nodeId: "route",
      workflowDigest: "a".repeat(64),
    },
    id(6),
    id(7),
    { status: "accounting", usage, providerReceiptId: "gen:1765000000:foreman" },
  );

  expect(JSON.parse(upload.mock.calls[0][1]).outcome).toEqual({
    status: "accounting",
    usage,
    providerReceiptId: "gen:1765000000:foreman",
  });
});

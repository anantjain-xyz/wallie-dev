import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { drainFactoryAutomationOccurrences } from "./admission-service";

function id(value: number) {
  return `66000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

const now = "2026-11-23T17:30:00.000123+00:00";
const commonReceipt = {
  occurrenceId: id(1),
  workspaceId: id(2),
  factoryId: id(3),
  automationId: id(4),
  revisionId: id(5),
  status: "pending",
  reason: null,
  sessionId: null,
  mutationReceiptId: null,
  attemptCount: 0,
  nextAttemptAt: now,
  recordedAt: now,
  settledAt: null,
  replayed: false,
};
const admitted = {
  ...commonReceipt,
  status: "admitted",
  sessionId: id(6),
  mutationReceiptId: id(7),
  nextAttemptAt: null,
  settledAt: now,
  attemptCount: 1,
};
function fixture(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => responses.shift() ?? Response.json(null),
  );
  const admin = createClient<Database>("https://automation-fixture.invalid", "service-key", {
    auth: { persistSession: false },
    global: { fetch },
  });
  return { admin, fetch };
}

it("continues after a deferred occurrence and stops when no occurrence is due", async () => {
  const deferred = { ...commonReceipt, reason: "capacity", attemptCount: 1 };
  const { admin, fetch } = fixture(
    Response.json(deferred),
    Response.json(admitted),
    Response.json(null),
  );
  await drainFactoryAutomationOccurrences(admin);
  expect(fetch).toHaveBeenCalledTimes(3);
  const deadline = fetch.mock.calls[0][1]?.signal;
  expect(deadline).toBeInstanceOf(AbortSignal);
  for (const [url, request] of fetch.mock.calls) {
    expect(String(url)).toMatch(/\/admit_next_factory_automation_occurrence$/);
    expect(request?.signal).toBe(deadline);
  }
});

it("processes at most four occurrences per maintenance cycle", async () => {
  const { admin, fetch } = fixture(...Array.from({ length: 5 }, () => Response.json(admitted)));
  await drainFactoryAutomationOccurrences(admin);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it("reports an unavailable admission RPC and leaves the next cycle free to retry", async () => {
  const { admin, fetch } = fixture(
    Response.json({ code: "XX000", message: "Database temporarily unavailable" }, { status: 500 }),
    Response.json(admitted),
    Response.json(null),
  );
  await expect(drainFactoryAutomationOccurrences(admin)).rejects.toThrow(
    "Could not admit factory automation occurrences.",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(drainFactoryAutomationOccurrences(admin)).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(3);
});

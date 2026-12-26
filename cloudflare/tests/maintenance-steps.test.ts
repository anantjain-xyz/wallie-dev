import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { MaintenanceWorkflow, type Env } from "../index";
import { runMaintenanceStep } from "../maintenance-steps";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));

const RETRY_WARNING = "[cloudflare-maintenance] task will retry next cycle";
type Step = Parameters<typeof runMaintenanceStep>[0];
const inline = {
  do: (_name: string, _config: unknown, run: () => Promise<unknown>) => run(),
} as unknown as Step;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps a maintenance pass within ten billed steps, starting with checkpoint publication", async () => {
  const steps: string[] = [];
  await MaintenanceWorkflow.prototype.run.call(
    { env: env as unknown as Env } as unknown as MaintenanceWorkflow,
    { payload: { tick: 1 } } as Parameters<MaintenanceWorkflow["run"]>[0],
    { do: async (name: string) => void steps.push(name) } as unknown as Parameters<
      MaintenanceWorkflow["run"]
    >[1],
  );
  // One pass a minute: more than 11 steps would use up the 500,000 included each month.
  expect(steps.length).toBeLessThanOrEqual(10);
  expect(new Set(steps).size).toBe(steps.length);
  expect(steps[0]).toBe("publish checkpoints");
});

it("runs the rest of a group after one task fails and another hangs past five minutes", async () => {
  vi.useFakeTimers();
  const ran: string[] = [];
  const pass = runMaintenanceStep(inline, "group", [
    [
      "throws",
      () => {
        throw new Error("sync failure");
      },
    ],
    ["hangs", () => new Promise(() => undefined)],
    ["last", async () => void ran.push("last")],
  ]);
  await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
  expect(ran).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await pass;
  expect(ran).toEqual(["last"]);
  expect(warn.mock.calls).toEqual([
    [RETRY_WARNING, { task: "throws", error: "Error: sync failure" }],
    [RETRY_WARNING, { task: "hangs", error: "Error: Maintenance task timed out after 5 minutes." }],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it("gives the step more time than its tasks can use, and logs a step that is lost", async () => {
  const lost = vi.fn().mockRejectedValue(new Error("runtime reset"));
  await runMaintenanceStep({ do: lost } as unknown as Step, "group", [
    ["a", () => undefined],
    ["b", () => undefined],
  ]);
  expect(lost).toHaveBeenCalledExactlyOnceWith(
    "group",
    { timeout: "11 minutes", retries: { limit: 0, delay: "1 second" } },
    expect.any(Function),
  );
  expect(warn).toHaveBeenCalledExactlyOnceWith(RETRY_WARNING, {
    task: "group",
    error: "Error: runtime reset",
  });
});

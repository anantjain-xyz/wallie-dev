import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadWallieRunPage } from "@/features/wallie/server";
import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => null }));

const STATUSES = ["queued", "started", "running", "success", "error", "canceled"] as const;
const CODES = { credentials: "configuration", timeout: "timeout", budget: "budget" } as const;
const at = (index: number) => new Date(Date.UTC(2026, 8, 6, 12, 0, index)).toISOString();

type MessageRow = {
  agent_run_id: string;
  created_at: string;
  id: string;
  kind: string;
  message_md: string;
};

/** Answers the two REST reads from rows, applying the filters the loader sends. */
function database(runs: Record<string, unknown>[], messages: MessageRow[]) {
  return createClient<Database>("https://runs.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input instanceof Request ? input.url : input));
        if (url.pathname.endsWith("/agent_runs")) return Response.json(runs);
        const ids = url.searchParams.get("agent_run_id") ?? "";
        const kind = url.searchParams.get("kind")?.replace(/^eq\./, "");
        return Response.json(
          messages.filter(
            (row) => ids.includes(row.agent_run_id) && (kind === undefined || row.kind === kind),
          ),
        );
      },
    },
  });
}

describe("run page loader", () => {
  // Fix: 42bfc8c2 (#617)
  it("returns each failed run with its recorded failure, or none, although no activity is loaded", async () => {
    const run = fc.record({
      status: fc.oneof(fc.constant("error" as const), fc.constantFrom(...STATUSES)),
      recorded: fc.option(fc.constantFrom("credentials", "timeout", "budget"), { freq: 3 }),
      workerErrors: fc.nat(2),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(run, { minLength: 1, maxLength: 8 }), async (cases) => {
        const runs = cases.map(({ status }, index) => ({
          attempt_count: 1,
          branch_name: null,
          created_at: at(index),
          id: `run-${index}`,
          run_type: "code",
          stage_id: "build",
          status,
          total_cost_usd: null,
          triggered_by_member_id: null,
          updated_at: at(index),
          usage_finalized_at: null,
        }));
        const messages = cases.flatMap(({ status, recorded, workerErrors }, index) => {
          const row = (kind: string, message_md: string, n: number) => ({
            agent_run_id: `run-${index}`,
            created_at: at(index),
            id: `${kind}-${index}-${n}`,
            kind,
            message_md,
          });
          return [
            ...Array.from({ length: workerErrors }, (_, n) => row("worker_error", "exit 1", n)),
            ...(status === "error" && recorded
              ? [
                  row(
                    "run_failure",
                    JSON.stringify({ version: 1, category: CODES[recorded], code: recorded }),
                    0,
                  ),
                ]
              : []),
          ];
        });
        const page = await loadWallieRunPage({
          memberIndex: new Map(),
          sessionId: "session",
          supabase: database(runs, messages),
        });
        expect(
          Object.fromEntries(page.runs.map(({ id, failure }) => [id, failure?.code ?? null])),
        ).toEqual(
          Object.fromEntries(
            cases.map(({ status, recorded }, index) => [
              `run-${index}`,
              status === "error" ? recorded : null,
            ]),
          ),
        );
      }),
      { numRuns: 60 },
    );
  });
});

// @vitest-environment jsdom
import { createClient } from "@supabase/supabase-js";
import { render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
  loadWorkspaceRunCatalogPage,
  type CatalogRow,
  type WorkspaceRunCatalogItem,
} from "@/features/wallie/run-catalog";
import { RunInspector } from "@/features/wallie/run-inspector";
import { RunsList } from "@/features/wallie/runs-list";
import type { Database } from "@/lib/supabase/database.types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/features/wallie/run-catalog-recovery", () => ({
  loadRunCatalogRecovery: vi.fn(async () => new Map()),
}));

const workspaceId = "4b93c559-0000-4000-8000-000000000001";
const now = "2026-11-14T21:00:00.000Z";
const runIdOf = (index: number) =>
  `4b93c559-0000-4000-8000-${String(100 + index).padStart(12, "0")}`;

const runs = fc.array(
  fc.record({
    stageOrdinal: fc.integer({ min: 1, max: 40 }),
    jobAttempt: fc.integer({ min: 1, max: 9 }),
    status: fc.constantFrom("success" as const, "error" as const, "canceled" as const),
  }),
  { minLength: 1, maxLength: 4 },
);

// The rows as the database returns them, read through the real loader.
async function loadRuns(cases: { stageOrdinal: number; jobAttempt: number; status: string }[]) {
  const rows = cases.map(({ stageOrdinal, jobAttempt, status }, index) => ({
    run_id: runIdOf(index),
    factory_id: workspaceId,
    session_id: workspaceId,
    session_number: 42,
    session_title: `Session ${index}`,
    job_id: workspaceId,
    attempt_count: jobAttempt,
    stage_id: workspaceId,
    stage_name: "Build",
    stage_ordinal: stageOrdinal,
    newer_run_id: null,
    model_provider: "codex",
    model_name: "gpt-5.5",
    status: status as CatalogRow["status"],
    created_at: now,
    started_at: now,
    finished_at: now,
    last_activity_at: now,
    source_recovery_required: false,
    has_events: true,
    capture_ended: true,
    capture_interrupted: false,
    failure_receipt: null,
    input_tokens: null,
    output_tokens: null,
    total_cost_usd: null,
    token_provenance: "unavailable",
    cost_provenance: "unavailable",
    usage_finalized_at: now,
    transcript_expired_at: null,
  }));
  const supabase = createClient<Database>("https://catalog.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async () => Response.json(rows) },
  });
  const page = await loadWorkspaceRunCatalogPage({
    supabase,
    workspaceId,
    workspaceSlug: "acme",
    query: {},
  });
  return page.runs;
}

const listed = (items: WorkspaceRunCatalogItem[]) => (
  <RunsList
    initialNow={now}
    data={{
      workspaceId,
      workspaceSlug: "acme",
      query: {},
      state: { kind: "ready", page: { runs: items, nextCursor: null } },
    }}
  />
);
const inspected = (item: WorkspaceRunCatalogItem) => (
  <RunInspector
    artifact={{ kind: "none" }}
    initialNow={now}
    names={{ agents: {}, members: {}, principals: {}, promptRevisionNumber: null }}
    run={item}
    skills={{ kind: "unrecorded" }}
    transcript={null}
    workspaceId={workspaceId}
    workspaceSlug="acme"
  />
);

describe("run attempt labels", () => {
  // Fix: 4b93c559 (#819)
  it("number a run by its place among the stage's runs in the list and on its page, never by its job attempt", async () => {
    await fc.assert(
      fc.asyncProperty(runs, async (cases) => {
        const items = await loadRuns(cases);
        expect(items).toHaveLength(cases.length);
        for (const [index, { stageOrdinal }] of cases.entries()) {
          const list = render(listed(items));
          const link = list.container.querySelector(`a[href*="/runs/${runIdOf(index)}"]`);
          const label = link?.getAttribute("aria-label") ?? "";
          const row = link?.closest("tr")?.textContent ?? "";
          list.unmount();
          expect(label.split(", ").at(-1)).toBe(`attempt ${stageOrdinal}`);
          expect(row.match(/Attempt \d+/g)).toEqual([`Attempt ${stageOrdinal}`]);

          const page = render(inspected(items[index]));
          const heading = page.container.textContent ?? "";
          page.unmount();
          expect(heading.match(/Build · Attempt \d+/)?.[0]).toBe(`Build · Attempt ${stageOrdinal}`);
        }
      }),
      { numRuns: 12 },
    );
  });
});

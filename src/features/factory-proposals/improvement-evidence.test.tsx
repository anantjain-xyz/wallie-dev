import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { ImprovementEvidence } from "./improvement-evidence";

const id = (n: number) => `66000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const supabase = createClient<Database>("https://fixture.invalid", "test-key", {
  auth: { persistSession: false },
  global: { fetch: async () => Response.json([]) },
});

it("keeps one anchor per cited entry and puts each receipt link beside its run", async () => {
  const members = [1, 2].map((n) => ({
    member_id: id(10 + n),
    session_id: id(20 + n),
    run_id: id(30 + n),
    run_attempt_count: 1,
    stage_slug: "build",
    source_kind: "validation",
    evaluation_attempt_id: null,
  }));
  const diagnosis = {
    evidence_state: "available",
    support_count: 2,
    minimum_support: 2,
    agent_id: id(1),
    prompt_revision_id: id(2),
    finished_at: "2026-11-18T08:00:00Z",
    requested_at: "2026-11-18T07:00:00Z",
    result: {
      version: 1,
      summary: "Summary",
      uncertainty: "Uncertainty",
      claims: [
        { member_ids: [id(11), id(12)], inferred_cause: "Cause A", uncertainty: "A" },
        { member_ids: [id(11)], inferred_cause: "Cause B", uncertainty: "B" },
      ],
    },
    evidence: members,
  };
  const html = renderToStaticMarkup(
    await ImprovementEvidence({
      cohortId: null,
      diagnosis: diagnosis as never,
      diagnosisId: id(3),
      failureCount: 4,
      scope: { supabase, workspaceId: id(4), factoryId: id(5) } as never,
      workspaceSlug: "test",
    }),
  );
  // The number counts within one job; the Runs pages count the stage's attempts instead.
  expect(html).toContain("build · job attempt 1");
  expect(html.match(new RegExp(`id="evidence-${id(11)}"`, "g"))).toHaveLength(1);
  expect(html).toContain(`id="evidence-${id(12)}"`);
  // Each receipt link sits in the same list item as the run it belongs to.
  const items = html
    .split("<li")
    .slice(1)
    .filter((item) => item.includes("scroll-mt-24"));
  expect(items.filter((item) => item.includes("Open validation receipt"))).toHaveLength(3);
  for (const item of items) expect(item).toContain("/runs/");
});

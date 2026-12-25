import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  agentRunStatusValue,
  sessionPhaseStatusValue,
  Status,
  STATUS_VALUES,
  type StatusValue,
} from "@/components/ui/status";
import type { PipelinePhaseStatus } from "@/lib/pipeline/types";
import { Constants } from "@/lib/supabase/database.types";

const phases = Object.keys({
  approved: true,
  awaiting_review: true,
  in_progress: true,
  rejected: true,
} satisfies Record<PipelinePhaseStatus, true>) as PipelinePhaseStatus[];

const shown: [source: string, value: StatusValue][] = [
  ...STATUS_VALUES.map((value): [string, StatusValue] => [`status ${value}`, value]),
  ...phases.map((phase): [string, StatusValue] => [
    `session phase ${phase}`,
    sessionPhaseStatusValue(phase),
  ]),
  ...Constants.public.Enums.agent_run_status.map((run): [string, StatusValue] => [
    `run ${run}`,
    agentRunStatusValue(run),
  ]),
];

describe("status labels", () => {
  // Fix: f777cfce (#160)
  it.each([true, false])(
    "are words in sentence case, never a stored value, for every status, session phase and run status, compact: %s",
    (compact) => {
      for (const [source, value] of shown) {
        const text = renderToStaticMarkup(<Status compact={compact} value={value} />)
          .replace(/<[^>]*>/g, "")
          .trim();
        expect(text, source).toMatch(/^[A-Z][a-z]*(?: [a-z]+)*$/);
      }
    },
  );
});

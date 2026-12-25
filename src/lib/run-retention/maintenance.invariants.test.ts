import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { redactedLogError } from "@/lib/worker/log-error";

import { drainRunRetention } from "./maintenance";

type Admin = Parameters<typeof drainRunRetention>[0];

/** Each step, and the step whose answer it needs: a claim comes before its removal and receipt. */
const STEPS = {
  mark_expired_workspace_run_content: null,
  mark_expired_visual_proofs: null,
  purge_expired_run_transcripts: null,
  purge_expired_factory_memory_bodies: null,
  claim_run_evidence_purges: null,
  "remove evidence": "claim_run_evidence_purges",
  complete_run_evidence_purges: "remove evidence",
  claim_visual_proof_purges: null,
  "remove visual": "claim_visual_proof_purges",
  complete_visual_proof_purges: "remove visual",
} as const;
type Step = keyof typeof STEPS;
const steps = Object.keys(STEPS) as Step[];

/** A database and Storage with work in every queue, where the `failing` steps fail. */
function connect(failing: readonly Step[], how: "rejects" | "error result") {
  const done: Step[] = [];
  const answer = async (step: Step, data: unknown) => {
    done.push(step);
    if (!failing.includes(step)) return { data, error: null };
    const error = { code: "57014", message: `${step} timed out` };
    if (how === "rejects") throw error;
    return { data: null, error };
  };
  const rpc = (name: Step) => {
    if (name === "mark_expired_workspace_run_content")
      return answer(name, [{ transcripts_expired: 1, evidence_expired: 1 }]);
    if (name === "claim_run_evidence_purges")
      return answer(name, [{ storage_path: "evidence", claim_id: "claim-1" }]);
    if (name === "claim_visual_proof_purges")
      return answer(name, [{ storage_path: "visual", claim_id: "claim-2" }]);
    return answer(name, 1);
  };
  const remove = async (paths: string[]) => {
    const answers = await Promise.all(paths.map((path) => answer(`remove ${path}` as Step, [])));
    return answers.find(({ error }) => error) ?? { data: [], error: null };
  };
  return { admin: { rpc, storage: { from: () => ({ remove }) } } as unknown as Admin, done };
}

describe("run retention maintenance", () => {
  it("drains every queue whose own steps work, whichever others fail, and then reports every failure", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(steps),
        fc.constantFrom("rejects" as const, "error result" as const),
        async (failing, how) => {
          const { admin, done } = connect(failing, how);
          const outcome = await drainRunRetention(admin).then(
            (counts) => counts,
            (error: unknown) => ({ error: redactedLogError(error) }),
          );
          const reachable = (step: Step): boolean => {
            const needed = STEPS[step];
            return needed === null || (reachable(needed) && !failing.includes(needed));
          };
          expect([...done].sort()).toEqual(steps.filter(reachable).sort());
          const failures = failing.filter(reachable);
          if (failures.length === 0)
            expect(outcome).toEqual({
              transcriptsExpired: 1,
              evidenceExpired: 2,
              transcriptsPurged: 1,
              memoryBodiesPurged: 1,
              evidencePurged: 2,
            });
          // A log line is bounded, so only the first reasons are sure to fit.
          else
            for (const step of failures.slice(0, 3))
              expect(outcome).toEqual({
                error: expect.stringContaining(`${step} timed out`) as string,
              });
        },
      ),
      {
        numRuns: 200,
        examples: [
          [["purge_expired_run_transcripts"], "error result"],
          [["remove evidence"], "error result"],
        ],
      },
    );
  });
});

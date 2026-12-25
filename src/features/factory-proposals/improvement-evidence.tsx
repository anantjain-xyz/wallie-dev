import "server-only";

import Link from "next/link";
import type { z } from "zod/v4";

import { formatCount, formatUtcDay } from "@/components/insights/format";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { ContentSection } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import { runAttemptHref } from "@/features/factory-scorers/run-evaluation-governance";
import { browserEvidencePath } from "@/features/wallie/browser-evidence-contracts";
import {
  diagnosisReceiptSchema,
  type diagnosisMemberSchema,
} from "@/lib/factory-diagnosis/contracts";
import {
  workspaceAgentDetailPath,
  workspaceFailureGroupPath,
  workspaceRunDetailPath,
} from "@/lib/routes";

import type { loadImprovementScope } from "./improvement-scope";

type Diagnosis = z.infer<typeof diagnosisReceiptSchema>;
type DiagnosisMember = z.infer<typeof diagnosisMemberSchema>;
type Scope = NonNullable<Awaited<ReturnType<typeof loadImprovementScope>>>;

const link =
  "underline decoration-border-strong underline-offset-4 hover:text-accent [overflow-wrap:anywhere]";
const titleLink = "font-medium text-foreground hover:text-accent [overflow-wrap:anywhere]";

function evidenceLink(workspaceSlug: string, member: DiagnosisMember) {
  if (member.source_kind === "scorer" && member.evaluation_attempt_id) {
    return {
      href: runAttemptHref(workspaceSlug, member.run_id, member.evaluation_attempt_id),
      label: "Open evaluation",
    };
  }
  if (member.source_kind === "validation") {
    return {
      href: browserEvidencePath(member.session_id, { runId: member.run_id }),
      label: "Open validation receipt",
    };
  }
  return null;
}

/** One line for the collapsed adopted layout. */
export function evidenceSummary(diagnosis: Diagnosis | null) {
  if (diagnosis?.evidence_state !== "available") return "Evidence unavailable";
  return `${formatCount(diagnosis.support_count)} sessions with usable evidence, ${formatCount(diagnosis.minimum_support)} needed · diagnosed ${formatUtcDay(diagnosis.finished_at ?? diagnosis.requested_at)}`;
}

export async function ImprovementEvidence({
  cohortId,
  diagnosis,
  diagnosisId,
  failureCount,
  scope,
  sectionId = "evidence",
  workspaceSlug,
}: {
  cohortId: string | null;
  diagnosis: Diagnosis | null;
  diagnosisId: string;
  /** Failures in the source group, or null when the group could not be read. */
  failureCount: number | null;
  scope: Scope;
  sectionId?: string;
  workspaceSlug: string;
}) {
  const { supabase, workspaceId, factoryId } = scope;
  const visible = diagnosis?.evidence_state === "available";
  const claims = visible ? (diagnosis.result?.claims ?? []) : [];
  const citedIds = new Set(claims.flatMap(({ member_ids }) => member_ids));
  const evidence = visible
    ? (diagnosis.evidence ?? []).filter((member) => citedIds.has(member.member_id))
    : [];
  const [runs, prompt] = await Promise.all([
    evidence.length
      ? supabase
          .from("agent_runs")
          .select(
            "id, session_id, attempt_count, stage_name, stage_slug, session:sessions!agent_runs_session_id_fkey!inner(number,title,factory_id)",
          )
          .eq("workspace_id", workspaceId)
          .eq("session.factory_id", factoryId)
          .in("id", [...new Set(evidence.map(({ run_id }) => run_id))])
      : null,
    diagnosis
      ? supabase
          .from("factory_agent_prompt_revisions")
          .select("revision_number, factory_agents!inner(name)")
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factoryId)
          .eq("agent_id", diagnosis.agent_id)
          .eq("id", diagnosis.prompt_revision_id)
          .maybeSingle()
      : null,
  ]);
  const byRun = new Map(runs?.data?.map((run) => [run.id, run]));
  function runLabel(member: DiagnosisMember) {
    const found = byRun.get(member.run_id);
    const run =
      found?.session_id === member.session_id && found.attempt_count === member.run_attempt_count
        ? found
        : null;
    const session = run?.session;
    return {
      title: session ? `Session #${session.number}: ${session.title}` : "Run name unavailable",
      detail: [
        run?.stage_name || member.stage_slug || run?.stage_slug,
        `job attempt ${member.run_attempt_count}`,
      ]
        .filter(Boolean)
        .join(" · "),
    };
  }
  const citedRuns = new Set(evidence.map(({ run_id }) => run_id)).size;
  const anchored = new Set<string>();
  const enough = visible && diagnosis.support_count >= diagnosis.minimum_support;
  const groupHref = cohortId
    ? workspaceFailureGroupPath(workspaceSlug, cohortId, { factory: factoryId })
    : null;

  return (
    <ContentSection
      actions={
        groupHref ? (
          <Link className={`type-secondary ${link}`} href={groupHref} prefetch={false}>
            Open failure group
          </Link>
        ) : undefined
      }
      description="Why this change was proposed: the diagnosis of the failure group and the runs it cites."
      headingId={`${sectionId}-title`}
      id={sectionId}
      number={1}
      title="Evidence"
    >
      <div className="ui-sheet min-w-0">
        {!visible ? (
          <div className="space-y-2 p-4 sm:p-5">
            <Status compact value="blocked" label="Evidence unavailable" />
            <p className="type-secondary text-muted">
              The diagnosis evidence is no longer available. The saved proposal and its discussion
              remain available.
            </p>
          </div>
        ) : (
          <>
            <StatTiles label="Evidence">
              <StatTile
                label="Failures in group"
                note={failureCount === null ? "The failure group could not be read." : undefined}
                value={failureCount === null ? null : formatCount(failureCount)}
              />
              <StatTile
                label="Sessions with usable evidence"
                note={
                  <Status
                    compact
                    label={enough ? "Enough evidence" : "Not enough evidence"}
                    value={enough ? "complete" : "needs_attention"}
                  />
                }
                unit={`of ${formatCount(diagnosis.minimum_support)} needed`}
                value={formatCount(diagnosis.support_count)}
              />
              <StatTile
                label="Runs cited"
                note={`Across ${formatCount(claims.length)} likely ${claims.length === 1 ? "cause" : "causes"}`}
                value={formatCount(citedRuns)}
              />
            </StatTiles>
            {diagnosis.result ? (
              <div className="space-y-2 border-t border-border px-4 py-4 sm:px-5">
                <p className="type-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {diagnosis.result.summary}
                </p>
                <p className="type-secondary whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
                  {diagnosis.result.uncertainty}
                </p>
              </div>
            ) : null}
            {claims.length ? (
              <div className="relative overflow-x-auto border-t border-border">
                <table className="w-full min-w-[560px] text-left text-[13px] leading-5">
                  <caption className="sr-only">Likely causes and cited runs</caption>
                  <thead>
                    <tr className="type-annotation border-b border-border text-muted">
                      <th className="w-[46%] px-4 py-2 font-medium sm:pl-5" scope="col">
                        Likely cause
                      </th>
                      <th className="px-3 py-2 font-medium sm:pr-5" scope="col">
                        Cited runs and evidence
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {claims.map((claim, index) => {
                      const members = evidence.filter((member) =>
                        claim.member_ids.includes(member.member_id),
                      );
                      return (
                        <tr className="align-top" key={index}>
                          <td className="px-4 py-3 sm:pl-5">
                            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                              {claim.inferred_cause}
                            </p>
                            <p className="type-annotation mt-1 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
                              {claim.uncertainty}
                            </p>
                          </td>
                          <td className="px-3 py-3 sm:pr-5">
                            <ul className="space-y-2">
                              {members.map((member) => {
                                const label = runLabel(member);
                                const target = evidenceLink(workspaceSlug, member);
                                // Saved links target `#evidence-<member_id>`; a member cited by
                                // several causes keeps the id on its first row only.
                                const anchor = anchored.has(member.member_id)
                                  ? undefined
                                  : `evidence-${member.member_id}`;
                                anchored.add(member.member_id);
                                return (
                                  <li className="scroll-mt-24" id={anchor} key={member.member_id}>
                                    <Link
                                      className={titleLink}
                                      href={workspaceRunDetailPath(workspaceSlug, member.run_id, {
                                        attempt: member.run_attempt_count,
                                      })}
                                      prefetch={false}
                                    >
                                      {label.title}
                                    </Link>
                                    <span className="type-annotation block text-muted">
                                      {label.detail}
                                      {target ? (
                                        <>
                                          {" · "}
                                          <Link
                                            className={link}
                                            href={target.href}
                                            prefetch={false}
                                          >
                                            {target.label}
                                          </Link>
                                        </>
                                      ) : null}
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        )}
        {diagnosis ? (
          <div className="type-secondary flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border px-4 py-3 text-muted sm:px-5">
            <span>
              Diagnosed {formatUtcDay(diagnosis.finished_at ?? diagnosis.requested_at)} by{" "}
              <Link
                className={link}
                href={workspaceAgentDetailPath(workspaceSlug, diagnosis.agent_id, {
                  factory: factoryId,
                  revision: diagnosis.prompt_revision_id,
                })}
                prefetch={false}
              >
                {prompt?.data
                  ? `${prompt.data.factory_agents.name} · Prompt v${prompt.data.revision_number}`
                  : "Diagnosis agent or prompt name unavailable"}
              </Link>
            </span>
            <Link
              className={link}
              href={`/api/workspaces/${workspaceId}/factories/${factoryId}/diagnoses/${diagnosisId}`}
              prefetch={false}
            >
              Diagnosis receipt (JSON)
            </Link>
          </div>
        ) : null}
      </div>
    </ContentSection>
  );
}

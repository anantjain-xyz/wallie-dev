import Link from "next/link";
import type { ReactNode } from "react";

import { formatUtcDateTime } from "@/components/insights/format";
import { ContentSection } from "@/components/ui/page-sections";
import { Status, type StatusValue } from "@/components/ui/status";
import { CopyableValue } from "@/components/ui/copyable-value";
import type {
  FactoryImprovementAdoption,
  FactoryImprovementAdoptionCommand,
} from "@/lib/factory-proposals/adoption-contracts";
import type { FactoryImprovementPublication } from "@/lib/factory-proposals/publication-contracts";
import { workspaceBenchmarkComparisonPath } from "@/lib/routes";

import { ImprovementAdoptionAction } from "./improvement-adoption-action";
import {
  pullRequestLink,
  qualificationStates,
  type ActiveRelease,
  type QualificationState,
} from "./improvement-lifecycle";
import type { SuiteLabel } from "./improvement-receipts";

type Requirement = {
  label: string;
  status: { label: string; value: StatusValue };
  detail: ReactNode;
};

const pullRequestStates = {
  draft: { label: "Draft", value: "in_progress" },
  open: { label: "Open", value: "in_progress" },
  merged: { label: "Merged", value: "complete" },
  closed: { label: "Closed", value: "failed" },
} satisfies Record<string, Requirement["status"]>;

const link = "underline decoration-border-strong underline-offset-4 hover:text-accent";

export type AdoptionSectionProps = {
  sectionId?: string;
  canManage: boolean;
  workspaceOperator: boolean;
  workspaceId: string;
  workspaceSlug: string;
  factoryId: string;
  baseActivationNumber: number;
  qualification: QualificationState | null;
  publication: FactoryImprovementPublication | null | undefined;
  adoption: FactoryImprovementAdoption | null | undefined;
  activeRelease: ActiveRelease | null | undefined;
  suites: ReadonlyMap<string, SuiteLabel>;
  command: FactoryImprovementAdoptionCommand | null;
  endpoint: string;
  /** Why this revision can't move forward (earlier revision, dismissed, archived factory). */
  revisionBlocker: ReactNode;
};

/** One-line summary of an adoption, for the collapsed adopted layout. */
export function adoptionSummary(adoption: FactoryImprovementAdoption) {
  return `Release #${adoption.adopted.activationNumber} · adopted ${formatUtcDateTime(adoption.createdAt)} · Approved on GitHub by ${adoption.review.reviewerLogin}`;
}

export function ImprovementAdoption(props: AdoptionSectionProps) {
  const {
    activeRelease,
    adoption,
    baseActivationNumber,
    canManage,
    command,
    publication,
    revisionBlocker,
  } = props;
  const sectionId = props.sectionId ?? "adoption";
  const description =
    "A person approves and merges the pull request on GitHub. Then a workspace owner or admin adopts it for new sessions.";
  if (!canManage) {
    return (
      <ContentSection
        description={description}
        headingId={`${sectionId}-title`}
        id={sectionId}
        number={4}
        title="Adoption"
      >
        <p className="ui-sheet type-secondary p-4 text-muted sm:p-5">
          Factory managers can view adoption receipts. A workspace owner or admin can adopt a
          reviewed merge.
        </p>
      </ContentSection>
    );
  }

  const comparisons = adoption?.comparisons ?? publication?.comparisons;
  const comparisonLinks = comparisons
    ? (
        [
          ["Targeted comparison", comparisons.targeted],
          ["Held-out comparison", comparisons.holdout],
        ] as const
      ).map(([label, comparison], index) => {
        const suite = props.suites.get(comparison.suiteRevisionId);
        return (
          <span key={label}>
            {index ? ", " : ""}
            {suite ? (
              <Link
                className={link}
                href={workspaceBenchmarkComparisonPath(
                  props.workspaceSlug,
                  suite.suiteId,
                  comparison.experimentId,
                  { factory: props.factoryId },
                )}
                prefetch={false}
              >
                {label}
              </Link>
            ) : (
              `${label} unavailable`
            )}
          </span>
        );
      })
    : null;

  const qualified = Boolean(adoption || publication) || props.qualification === "qualified";
  const qualificationRow: Requirement = {
    label: "Benchmark qualification",
    status: qualified
      ? qualificationStates.qualified
      : props.qualification
        ? qualificationStates[props.qualification]
        : qualificationStates.unavailable,
    detail: comparisonLinks ? (
      <>Both comparisons met their thresholds: {comparisonLinks}.</>
    ) : qualified ? (
      "Both comparisons met their thresholds."
    ) : (
      "Adoption needs a qualified revision. See step 3."
    ),
  };

  const recordedPull = adoption
    ? { number: adoption.review.pullNumber, url: adoption.review.pullUrl, state: "merged" as const }
    : publication?.pullRequest;
  const pull = recordedPull ? pullRequestLink(recordedPull.number, recordedPull.url) : null;
  const target = publication?.target;
  const pullRow: Requirement = {
    label: "Pull request",
    status:
      publication === undefined && !adoption
        ? { label: "Unavailable", value: "blocked" }
        : recordedPull
          ? pullRequestStates[recordedPull.state]
          : publication
            ? { label: "Opening", value: "running" }
            : { label: "Not opened", value: "not_started" },
    detail:
      publication === undefined && !adoption ? (
        "Could not load the pull request record. Reload to retry."
      ) : recordedPull ? (
        <>
          {pull ? (
            <a className={link} href={pull.url}>
              GitHub pull request #{pull.number}
            </a>
          ) : (
            `Pull request #${recordedPull.number}`
          )}
          {target ? (
            <>
              {" "}
              in {target.repositoryFullName} into{" "}
              <span className="font-mono text-xs">{target.baseBranch}</span>
            </>
          ) : null}
          {publication ? `, recorded ${formatUtcDateTime(publication.createdAt)}` : null}
        </>
      ) : publication ? (
        "Wallie is opening the pull request on GitHub."
      ) : (
        "No pull request yet. Adoption needs one that a person approves and merges on GitHub."
      ),
  };

  const approvalRow: Requirement = adoption
    ? {
        label: "Approval by a person on GitHub",
        status: { label: "Verified", value: "complete" },
        detail: (
          <>
            Approved by {adoption.review.reviewerLogin} on{" "}
            {formatUtcDateTime(adoption.review.reviewedAt)}, merged as{" "}
            <CopyableValue
              className="align-middle"
              displayValue={adoption.review.mergeCommitSha.slice(0, 7)}
              label="merge commit SHA"
              value={adoption.review.mergeCommitSha}
            />
            .
          </>
        ),
      }
    : {
        label: "Approval by a person on GitHub",
        status: { label: "Checked when you adopt", value: "not_started" },
        detail:
          "Wallie verifies the approving review and the merge commit at the moment you confirm.",
      };

  const recordedBase = adoption?.baseline.activationNumber ?? publication?.base.activationNumber;
  const base = recordedBase ?? baseActivationNumber;
  const baseRow: Requirement = adoption
    ? {
        label: "Base release",
        status: { label: "Replaced", value: "complete" },
        detail: `Release #${adoption.adopted.activationNumber} replaced release #${adoption.baseline.activationNumber} for new sessions.`,
      }
    : activeRelease === undefined
      ? {
          label: "Base release",
          status: { label: "Unavailable", value: "blocked" },
          detail: "Could not verify the active configuration. Reload to retry.",
        }
      : activeRelease?.activationNumber === base &&
          (!publication ||
            (activeRelease.revisionId === publication.base.revisionId &&
              activeRelease.digest === publication.base.digest))
        ? {
            label: "Base release",
            status: { label: "Unchanged", value: "complete" },
            detail: `Release #${base} is still the active configuration, so the benchmark result still applies.`,
          }
        : {
            label: "Base release",
            status: { label: "Changed", value: "needs_attention" },
            detail: activeRelease
              ? `Release #${activeRelease.activationNumber} is now active; this revision was compared with release #${base}.`
              : `This revision was compared with release #${base}, which is no longer active.`,
          };

  const accessRow: Requirement = props.workspaceOperator
    ? {
        label: "Your access",
        status: { label: "Allowed", value: "complete" },
        detail: "Workspace owners and admins can adopt.",
      }
    : {
        label: "Your access",
        status: { label: "Owner or admin needed", value: "not_started" },
        detail: "A workspace owner or admin can adopt the reviewed merge.",
      };

  const requirements = [qualificationRow, pullRow, approvalRow, baseRow, accessRow];
  const waitingOnYou = Boolean(command);

  return (
    <ContentSection
      actions={
        adoption ? (
          <Status compact label="Adopted" value="complete" />
        ) : waitingOnYou ? (
          <Status compact label="Waiting on you" value="awaiting_review" />
        ) : null
      }
      description={description}
      headingId={`${sectionId}-title`}
      id={sectionId}
      number={4}
      title="Adoption"
    >
      <div className="ui-sheet min-w-0">
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[13px] leading-5">
            <caption className="sr-only">Adoption requirements</caption>
            <thead>
              <tr className="type-annotation border-b border-border text-muted">
                <th className="px-4 py-2 font-medium sm:pl-5" scope="col">
                  Requirement
                </th>
                <th className="px-3 py-2 font-medium" scope="col">
                  State
                </th>
                <th className="px-3 py-2 font-medium sm:pr-5" scope="col">
                  Detail
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {requirements.map((row) => (
                <tr className="align-top" key={row.label}>
                  <th className="px-4 py-3 font-medium sm:pl-5" scope="row">
                    {row.label}
                  </th>
                  <td className="px-3 py-3">
                    <Status compact {...row.status} />
                  </td>
                  <td className="px-3 py-3 [overflow-wrap:anywhere] sm:pr-5">{row.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="type-secondary flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-muted sm:px-5">
          {adoption ? (
            <>
              <span>Adopted {formatUtcDateTime(adoption.createdAt)}.</span>
              <a className={link} href={props.endpoint} rel="noreferrer" target="_blank">
                Adoption receipt (JSON)
              </a>
            </>
          ) : revisionBlocker ? (
            <span>{revisionBlocker}</span>
          ) : command ? (
            <>
              <span>
                Adopting creates a new release for new sessions. Sessions already running keep
                release #{base}.
              </span>
              <ImprovementAdoptionAction
                command={command}
                endpoint={props.endpoint}
                workspaceId={props.workspaceId}
              />
            </>
          ) : (
            <span>
              {!props.workspaceOperator && publication?.pullRequest
                ? "A workspace owner or admin can adopt the reviewed merge."
                : "Adoption becomes available once every requirement above is met."}
            </span>
          )}
        </div>
      </div>
    </ContentSection>
  );
}

import { Disclosure } from "@/components/ui/disclosure";
import type { WorkspaceMemberSummary } from "@/features/pipeline/editor-primitives";
import type { PipelineConfiguration } from "@/features/sessions/types";

/** Long prompts scroll inside their disclosure instead of stretching the page. */
const boundedTextClassName =
  "max-h-80 overflow-auto whitespace-pre-wrap rounded-content border border-border bg-control-muted/40 px-3 py-2 text-xs leading-5 text-muted [overflow-wrap:anywhere]";

export function PipelineReadView({
  pipeline,
  members,
  showName = true,
}: {
  pipeline: PipelineConfiguration | null;
  members: readonly WorkspaceMemberSummary[];
  /** Hide the name where a nearby "Open <name> pipeline" link already says it. */
  showName?: boolean;
}) {
  if (!pipeline)
    return <p className="type-secondary text-muted">No default pipeline is available.</p>;
  const archivedStages = pipeline.archivedStages ?? [];
  const names = new Map(
    members.map(({ id, fullName, email }) => [id, fullName?.trim() || email?.trim()]),
  );

  return (
    <div className="space-y-3">
      {showName ? (
        <p className="type-secondary font-medium [overflow-wrap:anywhere]">{pipeline.name}</p>
      ) : null}
      {pipeline.operatingRulesMd ? (
        <Disclosure summary="Operating rules">
          <pre
            aria-label="Operating rules"
            className={`${boundedTextClassName} font-sans`}
            role="region"
            tabIndex={0}
            translate="no"
          >
            {pipeline.operatingRulesMd}
          </pre>
        </Disclosure>
      ) : null}
      {pipeline.stages.length ? (
        <ol className="divide-y divide-border border-y border-border">
          {pipeline.stages.map((stage, index) => (
            <li className="min-w-0 space-y-1 py-3" key={stage.id}>
              <p className="flex min-w-0 items-baseline gap-2 text-sm font-medium text-foreground">
                <span className="shrink-0 tabular-nums text-muted">{index + 1}.</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{stage.name}</span>
              </p>
              {stage.description && stage.description !== stage.name ? (
                <p className="text-[13px] leading-5 text-muted [overflow-wrap:anywhere]">
                  {stage.description}
                </p>
              ) : null}
              <p className="text-xs leading-5 text-muted [overflow-wrap:anywhere]">
                <span className="font-medium">Approvers:</span>{" "}
                {stage.anyoneCanApprove
                  ? "Any eligible workspace member"
                  : stage.approverMemberIds.length
                    ? stage.approverMemberIds
                        .map((id) => names.get(id) ?? "Member details unavailable")
                        .join(", ")
                    : "Workspace owners and admins"}
              </p>
              {stage.promptTemplateMd ? (
                <Disclosure summary="Prompt" summaryClassName="text-xs">
                  <pre
                    aria-label={`${stage.name} prompt`}
                    className={`${boundedTextClassName} font-mono`}
                    role="region"
                    tabIndex={0}
                    translate="no"
                  >
                    {stage.promptTemplateMd}
                  </pre>
                </Disclosure>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="type-secondary text-muted">There are no active stages.</p>
      )}
      {archivedStages.length ? (
        <Disclosure
          meta={archivedStages.length}
          summary="Archived stages"
          summaryClassName="text-muted"
        >
          <ul className="list-disc space-y-1 pl-5 text-[13px] text-muted">
            {archivedStages.map(({ id, name }) => (
              <li className="[overflow-wrap:anywhere]" key={id}>
                {name}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </div>
  );
}

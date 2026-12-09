import type { WorkspaceMemberSummary } from "@/features/pipeline/editor-primitives";
import type { PipelineConfiguration } from "@/features/sessions/types";

export function PipelineReadView({
  pipeline,
  members,
}: {
  pipeline: PipelineConfiguration | null;
  members: readonly WorkspaceMemberSummary[];
}) {
  if (!pipeline)
    return <p className="type-secondary text-muted">No default pipeline is available.</p>;
  const archivedStages = pipeline.archivedStages ?? [];
  const names = new Map(
    members.map(({ id, fullName, email }) => [id, fullName?.trim() || email?.trim()]),
  );

  return (
    <div className="space-y-3">
      <p className="type-secondary font-medium">{pipeline.name}</p>
      {pipeline.operatingRulesMd ? (
        <details>
          <summary className="w-fit cursor-pointer text-sm font-medium">Operating rules</summary>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted">
            {pipeline.operatingRulesMd}
          </p>
        </details>
      ) : null}
      {pipeline.stages.length ? (
        <ol className="divide-y divide-border rounded-content border border-border">
          {pipeline.stages.map((stage, index) => (
            <li className="px-3 py-2" key={stage.id}>
              <details>
                <summary className="cursor-pointer break-words text-sm font-medium">
                  {index + 1}. {stage.name}
                </summary>
                <div className="mt-2 space-y-2 break-words text-sm text-muted">
                  {stage.description ? <p>{stage.description}</p> : null}
                  <p>
                    Approvers:{" "}
                    {stage.anyoneCanApprove
                      ? "Any eligible workspace member"
                      : stage.approverMemberIds.length
                        ? stage.approverMemberIds
                            .map((id) => names.get(id) ?? "Member details unavailable")
                            .join(", ")
                        : "Workspace owners and admins"}
                  </p>
                  {stage.promptTemplateMd ? (
                    <p className="whitespace-pre-wrap font-mono text-xs">
                      {stage.promptTemplateMd}
                    </p>
                  ) : null}
                </div>
              </details>
            </li>
          ))}
        </ol>
      ) : (
        <p className="type-secondary text-muted">There are no active stages.</p>
      )}
      {archivedStages.length ? (
        <details className="type-secondary text-muted">
          <summary className="w-fit cursor-pointer font-medium">
            Archived stages ({archivedStages.length})
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {archivedStages.map(({ id, name }) => (
              <li className="break-words" key={id}>
                {name}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

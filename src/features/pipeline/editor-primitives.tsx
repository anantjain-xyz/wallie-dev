"use client";

import { Disclosure } from "@/components/ui/disclosure";
import type { WorkspaceMemberSummary as MemberSummary } from "@/lib/workspace-members/contracts";

export type WorkspaceMemberSummary = MemberSummary & { avatarUrl: string | null };

export const PIPELINE_SESSION_VARIABLE_HELP = [
  "{{session.title}}",
  "{{session.prompt}}",
  "{{attempt.number}}",
  "{{attempt.feedback}}",
] as const;

export function previousStageArtifactVariable(slug: string): string {
  return `{{artifact.previousStages.${slug}}}`;
}

export function pipelineVariableHelpItems(priorStages: readonly { slug: string }[]): string[] {
  return [
    ...PIPELINE_SESSION_VARIABLE_HELP,
    ...priorStages.map((stage) => previousStageArtifactVariable(stage.slug)),
  ];
}

export function PipelineVariableHelp({
  priorStages,
}: {
  priorStages: readonly { slug: string }[];
}) {
  const variables = pipelineVariableHelpItems(priorStages);
  return (
    <Disclosure
      bodyClassName="text-xs text-muted"
      summary="Template variables"
      summaryClassName="text-xs"
    >
      <ul className="space-y-0.5 font-mono">
        {variables.map((variable) => (
          <li key={variable}>{variable}</li>
        ))}
      </ul>
      <p className="mt-2 leading-5">
        Use Mustache-style syntax: <code>{"{{var}}"}</code> for substitution and{" "}
        <code>{"{{#if var}}…{{/if}}"}</code> for conditional blocks.
        {priorStages.length > 0
          ? " Prior-stage artifacts are listed with each earlier stage’s slug."
          : null}
      </p>
    </Disclosure>
  );
}

export function PipelineTextField({
  description,
  disabled,
  error,
  id,
  label,
  maxLength,
  onChange,
  placeholder,
  value,
}: {
  description: string;
  disabled: boolean;
  error?: string;
  id: string;
  label: string;
  maxLength: number;
  onChange: (value: string) => void;
  placeholder: string;
  value: string;
}) {
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  return (
    <div className="min-w-0 space-y-1.5">
      <label className="text-[13px] font-medium text-foreground" htmlFor={id}>
        {label}
      </label>
      <input
        aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ""}`}
        aria-invalid={error ? true : undefined}
        className={`ui-input ${error ? "border-danger" : ""}`}
        disabled={disabled}
        id={id}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="text"
        value={value}
      />
      <p className="type-annotation text-muted" id={descriptionId}>
        {description}
      </p>
      {error ? (
        <p className="text-xs font-medium text-danger" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

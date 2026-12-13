"use client";

import { Disclosure } from "@/components/ui/disclosure";

export type WorkspaceMemberSummary = {
  avatarUrl: string | null;
  id: string;
  fullName: string | null;
  email: string | null;
  role: "owner" | "admin" | "member" | "agent";
};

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
  className,
  description,
  disabled,
  error,
  id,
  label,
  maxLength,
  onChange,
  placeholder,
  readOnly = false,
  value,
}: {
  className?: string;
  description: string;
  disabled: boolean;
  error?: string;
  id: string;
  label: string;
  maxLength: number;
  onChange: (value: string) => void;
  placeholder: string;
  readOnly?: boolean;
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
        aria-readonly={readOnly ? true : undefined}
        className={`ui-input ${className ?? ""} ${error ? "border-danger" : ""} ${readOnly ? "bg-control-muted" : ""}`}
        disabled={disabled}
        id={id}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        readOnly={readOnly}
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

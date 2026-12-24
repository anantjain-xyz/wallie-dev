import { useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { EditableCombobox } from "@/components/ui/editable-combobox";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { SelectField } from "@/components/ui/select";
import { DefinitionPanel } from "@/features/factory-definition/definition-sections";
import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import {
  routingConfigurationKey,
  type NamedReference,
} from "@/lib/factory-definitions/named-reference-contracts";
import {
  routingDecisionReasonLabels,
  routingPreviewRequestSchema,
  routingPreviewResponseSchema,
  type RoutingDecisionEvaluation,
} from "@/lib/model-routing/decision-contracts";

import {
  factoryEditorPost,
  FactoryEditorRequestError,
  fetchFactoryEditor,
} from "./editor-requests";
import { displayedReference, findReference } from "./named-references";

type PreviewState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "result"; decision: RoutingDecisionEvaluation | null };

const selectedLabels = {
  primary: "Primary configuration selected",
  rule_fallback: "Rule fallback selected",
  unmatched_fallback: "Unmatched-task fallback selected",
};

const staleMessage =
  "The draft or active definition changed. Reload the definition and preview again.";

/**
 * `stage` is the previewed stage under per-stage routing, where an escalated
 * stage runs unrouted instead of refusing admission, and a stage without a
 * rule records no decision at all.
 */
function PreviewDecision({
  decision,
  references,
  stage,
}: {
  decision: RoutingDecisionEvaluation | null;
  references: readonly NamedReference[];
  stage?: { name: string; slug: string };
}) {
  if (!decision) {
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">No routing policy</h4>
        <p className="type-secondary text-muted">
          Add a routing policy to the working definition and save it.
        </p>
      </div>
    );
  }
  const configuration = decision.configuration;
  const unruledStage =
    stage !== undefined &&
    decision.disposition === "escalated" &&
    (decision.reason === "unmatched_class" || decision.reason === "no_rule");
  return (
    <div className="space-y-3">
      <h4 className="text-sm font-medium">
        {decision.disposition === "selected"
          ? selectedLabels[decision.source]
          : unruledStage
            ? "No rule for this stage"
            : "Escalated"}
      </h4>
      {stage ? (
        <p className="type-secondary">
          {decision.disposition === "selected"
            ? `The ${stage.name} stage is routed by the rule for class ${stage.slug}.`
            : unruledStage
              ? `The ${stage.name} stage has no rule for class ${stage.slug}, so no routing decision is recorded. It runs unrouted on the definition agent.`
              : `The ${stage.name} stage's rule escalates, so the stage runs unrouted on the definition agent.`}
        </p>
      ) : null}
      <p className="type-secondary text-muted">{routingDecisionReasonLabels[decision.reason]}</p>
      {decision.initialReason ? (
        <p className="type-secondary text-muted">
          Fallback reason · {routingDecisionReasonLabels[decision.initialReason]}
        </p>
      ) : null}
      <MetadataList>
        {decision.taskClassSlug ? (
          <MetadataItem label="Task class slug" value={decision.taskClassSlug} />
        ) : null}
        {decision.ruleId ? (
          <MetadataItem label="Routing rule ID" value={decision.ruleId} monospace />
        ) : null}
        {configuration ? (
          <>
            <MetadataItem label="Model" value={configuration.modelKey} />
            <MetadataItem label="Harness" value={AGENT_PROVIDER_LABELS[configuration.harness]} />
            <MetadataItem
              label="Worker runtime"
              value={configuration.workerRuntime === "node" ? "Node.js" : "Cloudflare Workers"}
            />
            <MetadataItem
              label="Benchmark configuration"
              value={displayedReference(
                findReference(references, routingConfigurationKey(configuration)),
                `Definition revision ${configuration.definitionRevisionId.slice(0, 8)}`,
              )}
            />
          </>
        ) : null}
        {decision.benchmarkCandidateKey ? (
          <MetadataItem
            label="Benchmark candidate"
            value={decision.benchmarkCandidateKey.slice(0, 12)}
            monospace
          />
        ) : null}
      </MetadataList>
    </div>
  );
}

export function FactoryRoutingPreview({
  activationNumber,
  api,
  disabled,
  disabledReason,
  draft,
  references = [],
}: {
  activationNumber: number;
  api: string;
  disabled: boolean;
  disabledReason: string | null;
  draft: FactoryEditorDocument | null;
  /** Already loaded routing configuration references, to name a selected configuration. */
  references?: readonly NamedReference[];
}) {
  const [taskClassSlug, setTaskClassSlug] = useState(draft?.source.stages[0]?.slug ?? "");
  const [state, setState] = useState<PreviewState>({ kind: "idle" });
  const suggestions = new Set([
    ...(draft?.source.modelRouting?.taskClasses.map(({ slug }) => slug) ?? []),
    ...(draft?.source.stages.map(({ slug }) => slug) ?? []),
  ]);
  const query = taskClassSlug.trim().toLowerCase();
  const filter = suggestions.has(query) ? "" : query;
  const options = [...suggestions]
    .filter((slug) => slug.includes(filter))
    .map((slug) => ({ label: slug, value: slug }));
  const pending = state.kind === "loading";
  // Per-stage routing previews one stage of the draft by its slug.
  const stages = draft?.source.modelRouting?.version === 2 ? draft.source.stages : null;
  const previewedStage = stages?.find(({ slug }) => slug === taskClassSlug);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || disabled || pending) return;
    const request = routingPreviewRequestSchema.safeParse({
      expectedActivationNumber: activationNumber,
      draftId: draft.id,
      taskClassSlug: taskClassSlug.trim(),
    });
    if (!request.success) {
      setState({
        kind: "error",
        message: "Enter a task class slug using lowercase letters, numbers, and hyphens.",
      });
      return;
    }

    setState({ kind: "loading" });
    try {
      const response = await fetchFactoryEditor(
        api + "/routing-preview",
        routingPreviewResponseSchema,
        factoryEditorPost(request.data),
      );
      if (
        response.draftId !== draft.id ||
        response.draftDigest !== draft.digest ||
        (response.decision && response.decision.taskClassSlug !== request.data.taskClassSlug)
      ) {
        setState({ kind: "error", message: staleMessage });
        return;
      }
      setState({ kind: "result", decision: response.decision });
    } catch (error) {
      const message =
        error instanceof FactoryEditorRequestError
          ? error.status === 409
            ? staleMessage
            : error.status === 403
              ? "Workspace admin access is required to preview routing."
              : error.message
          : "Could not preview routing. Try again.";
      setState({ kind: "error", message });
    }
  }

  return (
    <div aria-label="Routing preview" role="region">
      <DefinitionPanel anchorId="routing-preview" title="Routing preview">
        {!draft ? (
          <p className="type-secondary text-muted">Save a draft to preview routing.</p>
        ) : (
          <div className="min-w-0 space-y-4 rounded-content border border-border bg-sheet p-4">
            <form
              className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
              onSubmit={(event) => void submit(event)}
            >
              {stages ? (
                <SelectField
                  disabled={disabled || pending}
                  emptyOption={{ label: "Choose a stage", value: "" }}
                  label="Stage to preview"
                  onValueChange={(value) => {
                    if (value === taskClassSlug) return;
                    setTaskClassSlug(value);
                    setState({ kind: "idle" });
                  }}
                  options={stages.map(({ name, slug }) => ({
                    label: `${name} (${slug})`,
                    value: slug,
                  }))}
                  value={previewedStage ? taskClassSlug : ""}
                  wrap
                />
              ) : (
                <label className="block min-w-0 space-y-1.5">
                  <span className="text-[13px] font-medium">Task class slug</span>
                  <EditableCombobox
                    disabled={disabled || pending}
                    listboxLabel="Task class suggestions"
                    maxLength={
                      routingPreviewRequestSchema.shape.taskClassSlug.maxLength ?? undefined
                    }
                    onValueChange={(value) => {
                      if (value === taskClassSlug) return;
                      setTaskClassSlug(value);
                      setState({ kind: "idle" });
                    }}
                    options={options}
                    required
                    selectedValue={taskClassSlug}
                    value={taskClassSlug}
                  />
                </label>
              )}
              <Button
                className="ui-button justify-self-start"
                disabled={disabled || pending}
                type="submit"
              >
                <ActionButtonLabel
                  idle="Preview routing"
                  pending={pending}
                  pendingLabel="Previewing routing…"
                />
              </Button>
            </form>
            {disabledReason ? <p className="type-secondary text-muted">{disabledReason}</p> : null}
            {state.kind === "error" && !disabled ? (
              <p className="text-sm text-danger" role="alert">
                {state.message}
              </p>
            ) : null}
            <div role="status">
              {state.kind === "result" && !disabled ? (
                <PreviewDecision
                  decision={state.decision}
                  references={references}
                  {...(previewedStage ? { stage: previewedStage } : {})}
                />
              ) : null}
            </div>
          </div>
        )}
      </DefinitionPanel>
    </div>
  );
}

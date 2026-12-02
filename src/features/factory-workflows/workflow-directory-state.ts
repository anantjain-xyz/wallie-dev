import {
  workflowTemplates,
  type WorkflowTemplateRevision,
} from "@/lib/factory-workflows/workflow-templates";
import type { loadWorkflowTemplatePrerequisites } from "@/lib/factory-workflows/reference-catalog";

export type WorkflowTemplatePrerequisites = Awaited<
  ReturnType<typeof loadWorkflowTemplatePrerequisites>
>;

export function workflowTemplateBlocker(
  prerequisites: WorkflowTemplatePrerequisites,
  templateId?: WorkflowTemplateRevision["id"],
) {
  if (templateId === "product-delivery") return null;
  if (prerequisites.state === "no-definition") {
    return templateId
      ? "Creating this workflow saves its name and template choice. Publish a factory definition before editing it."
      : "Creating this workflow saves its name. Publish a factory definition before editing it.";
  }
  if (!templateId) return null;
  if (prerequisites.state === "missing-references") {
    return "The active definition needs a named implementation agent, primary repository, credential, execution grant, and at least one stage.";
  }
  if (templateId !== "incident-analysis" && !prerequisites.hasRequiredEvidence) {
    return "Pin a delivery policy that requires validation evidence before configuring this template.";
  }
  return null;
}

export const workflowTemplateSummaries = {
  "product-delivery": "Approve a specification, route the work, then deliver and review it.",
  "scoped-fix": "Start with an agreed scope and run implementation, support, and review.",
  "incident-analysis": "Route an existing analysis for human review.",
} as const satisfies Record<WorkflowTemplateRevision["id"], string>;

export function workflowTemplateLabel(template: WorkflowTemplateRevision | null) {
  if (!template) return "Blank workflow";
  return `${workflowTemplates.find(({ id }) => id === template.id)?.label} · v${template.version}`;
}

export function workflowTemplateSummary(template: WorkflowTemplateRevision | null) {
  if (!template) return "Build a custom sequence of agents, reviews, and approval gates.";
  return workflowTemplateSummaries[template.id];
}

export function workflowCardPublishBlockers({
  published,
  draftSaved,
  runtimeMessages = [],
  graphMessages = [],
}: {
  published: boolean;
  draftSaved: boolean;
  runtimeMessages?: readonly string[];
  graphMessages?: readonly string[];
}) {
  if (published) return [];
  const graph =
    graphMessages.length > 2
      ? ["Open the draft to resolve its publishing blockers."]
      : graphMessages;
  return [
    ...new Set([
      ...(draftSaved ? [] : ["Save a draft before publishing."]),
      ...runtimeMessages,
      ...(draftSaved ? graph : []),
    ]),
  ];
}

export function workflowDirectoryEmptyMessage({ q, after }: { q?: string; after?: string }) {
  if (after) return "No more workflows.";
  if (q) return "No workflows match that name in this factory.";
  return "No workflows in this factory yet.";
}

export function workflowDirectoryAvailability(
  intake: "eligible" | "definition_changed" | "unavailable" | undefined,
  { isDefault, setupRequired }: { isDefault: boolean; setupRequired: boolean },
) {
  if (!intake)
    return { canLaunch: false, message: "Publish a draft to start sessions with this workflow." };
  if (intake === "definition_changed") {
    return {
      canLaunch: false,
      message: "The factory definition changed. Update and save the draft, then publish it again.",
    };
  }
  if (intake === "unavailable") {
    return {
      canLaunch: false,
      message: "This published version can’t start sessions with the current factory setup.",
    };
  }
  if (!isDefault) {
    return {
      canLaunch: false,
      message: "Start graph workflows in the workspace’s default factory.",
    };
  }
  if (setupRequired) {
    return { canLaunch: false, message: "Finish workspace setup before starting sessions." };
  }
  return { canLaunch: true, message: "Available in New session." };
}

/** The four starting points a new workflow can use, in the order New workflow lists them. */
export function workflowStartingPoints(prerequisites: WorkflowTemplatePrerequisites) {
  const blank = {
    id: "" as const,
    label: "Blank workflow",
    summary: workflowTemplateSummary(null),
  };
  return [
    ...workflowTemplates.map(({ id, label }) => ({
      id,
      label,
      summary: workflowTemplateSummaries[id],
    })),
    blank,
  ].map((point) => ({ ...point, note: startingPointNote(prerequisites, point.id) }));
}

function startingPointNote(
  prerequisites: WorkflowTemplatePrerequisites,
  templateId: WorkflowTemplateRevision["id"] | "",
): { tone: "muted" | "warning"; text: string } | null {
  if (prerequisites.state === "no-definition") {
    return templateId === "product-delivery"
      ? { tone: "muted", text: "You can draft it before the first release." }
      : { tone: "warning", text: "Opens for editing after the first release." };
  }
  if (!templateId || !workflowTemplateBlocker(prerequisites, templateId)) return null;
  return prerequisites.state === "missing-references"
    ? {
        tone: "warning",
        text: "Needs a named agent, repository, credential and execution grant in the release.",
      }
    : { tone: "warning", text: "Needs a delivery policy that requires validation evidence." };
}

type DirectoryPublication = { draftRevision: number; number: number } | null;

/** The one status pill on a directory row. */
export function workflowStatusLabel(
  publication: DirectoryPublication,
  draftRevision: number | null,
) {
  if (publication) return `Published v${publication.number}`;
  return draftRevision === null ? "Not saved yet" : `Draft ${draftRevision}`;
}

/** The row's next-step sentence: what a workflow can do now, or what to finish first. */
export function workflowNextStep({
  publication,
  draftRevision,
  template,
  availability,
  publishBlockers,
  released = true,
}: {
  publication: DirectoryPublication;
  draftRevision: number | null;
  template: WorkflowTemplateRevision | null;
  availability: { canLaunch: boolean; message: string };
  publishBlockers: readonly string[];
  /** False before the factory's first runtime release, when only Product delivery can be edited. */
  released?: boolean;
}): { tone: "default" | "warning"; text: string } {
  if (publication) {
    if (!availability.canLaunch) {
      const reason = availability.message;
      return {
        tone: "warning",
        text: `Can’t start sessions: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`,
      };
    }
    const newer =
      draftRevision !== null && draftRevision > publication.draftRevision
        ? ` Draft ${draftRevision} is saved but not published yet.`
        : "";
    return { tone: "default", text: `${availability.message}${newer}` };
  }
  if (!released && template?.id !== "product-delivery") {
    return { tone: "warning", text: "Opens for editing after the first release." };
  }
  if (draftRevision === null) {
    return {
      tone: "default",
      text: !template
        ? "Open the draft, add its steps and save it. Then it can be published."
        : template.id === "product-delivery"
          ? "Open the draft, check its steps and save it. Then it can be published."
          : "Open the draft, choose the template roles and save it. Then it can be published.",
    };
  }
  const blockers = publishBlockers.filter(
    (message) => message !== "Save a draft before publishing.",
  );
  return blockers.length
    ? { tone: "default", text: `Before publishing: ${blockers.join(" ")}` }
    : { tone: "default", text: `Draft ${draftRevision} is saved. Open it to publish.` };
}

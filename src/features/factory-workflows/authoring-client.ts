import { z } from "zod";

import {
  factoryEditorPost,
  fetchFactoryEditor,
} from "@/features/factory-definition/editor-requests";
import {
  workflowAuthoringEditorSchema,
  type workflowAuthoringReceiptCheckSchema,
  workflowAuthoringSnapshotSchema,
  workflowPublishReceiptSchema,
  workflowReferencePageSchema,
  workflowSaveReceiptSchema,
  type WorkflowAuthoringCommand,
  type WorkflowAuthoringSnapshot,
  type WorkflowBaseDefinition,
  type WorkflowReferenceCursor,
  type WorkflowReferenceKind,
} from "@/lib/factory-workflows/authoring-contracts";

const receiptSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), receipt: workflowSaveReceiptSchema }),
  z.object({ action: z.literal("publish"), receipt: workflowPublishReceiptSchema }),
]);
const receiptCheckSchema = z.object({ result: receiptSchema.nullable() });
export type WorkflowCommandReceipt = z.output<typeof receiptSchema>;

export function loadWorkflowAuthoringSnapshot(endpoint: string, draftId?: string) {
  return fetchFactoryEditor(
    draftId ? `${endpoint}?${new URLSearchParams({ draftId })}` : endpoint,
    workflowAuthoringSnapshotSchema,
  );
}

export function loadCurrentWorkflowEditor(endpoint: string) {
  return fetchFactoryEditor(`${endpoint}?includeChoices=true`, workflowAuthoringEditorSchema);
}

export async function loadMoreWorkflowReferences(
  endpoint: string,
  catalog: WorkflowReferenceKind,
  cursor: WorkflowReferenceCursor,
) {
  const query = new URLSearchParams({ catalog, afterId: cursor.id });
  if ("createdAt" in cursor) query.set("afterCreatedAt", cursor.createdAt);
  if ("baseActivationId" in cursor) query.set("baseActivationId", cursor.baseActivationId);
  const page = await fetchFactoryEditor(`${endpoint}?${query}`, workflowReferencePageSchema);
  if (page.catalog !== catalog) throw new Error("The workflow reference page could not be loaded.");
  return page;
}

export function sameWorkflowEditorBase(
  previous: WorkflowBaseDefinition | null,
  next: WorkflowBaseDefinition | null,
) {
  return (
    previous === next ||
    (previous?.activationId === next?.activationId &&
      previous?.revisionId === next?.revisionId &&
      previous?.digest === next?.digest)
  );
}

export function workflowDraftNeedsRebase(snapshot: WorkflowAuthoringSnapshot) {
  return Boolean(
    snapshot.draftId &&
    snapshot.draftBaseDefinition?.activationId !== snapshot.baseDefinition?.activationId,
  );
}

export function submitWorkflowAuthoringCommand(
  endpoint: string,
  command: WorkflowAuthoringCommand,
) {
  return fetchFactoryEditor(endpoint, receiptSchema, factoryEditorPost(command));
}

export async function checkWorkflowAuthoringCommand(
  endpoint: string,
  command: WorkflowAuthoringCommand,
) {
  const { result } = await fetchFactoryEditor(
    `${endpoint}?check=receipt`,
    receiptCheckSchema,
    factoryEditorPost({
      action: "check-receipt",
      command,
    } satisfies z.input<typeof workflowAuthoringReceiptCheckSchema>),
  );
  return result;
}

export async function reconcileWorkflowAuthoringCommand(
  endpoint: string,
  workflowId: string,
  command: WorkflowAuthoringCommand,
  result: WorkflowCommandReceipt,
) {
  if (result.action !== command.action) throw new Error("Unexpected workflow receipt.");
  const snapshot = await loadWorkflowAuthoringSnapshot(endpoint, result.receipt.draftId);
  if (
    result.action !== command.action ||
    snapshot.workflowId !== workflowId ||
    snapshot.selectedDraftId !== result.receipt.draftId ||
    snapshot.selectedDraftDigest !== result.receipt.digest
  ) {
    throw new Error("Could not reconcile the exact workflow revision with its receipt.");
  }
  const expectedActivationId =
    result.action === "publish" ? result.receipt.activationId : command.expected.activationId;
  const moved =
    snapshot.draftId !== result.receipt.draftId ||
    !sameWorkflowEditorBase(snapshot.baseDefinition, command.expected.baseDefinition) ||
    snapshot.activationId !== expectedActivationId;
  return { snapshot, moved };
}

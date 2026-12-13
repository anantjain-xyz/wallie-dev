import { z } from "zod";

import { workflowDraftGraphSchema } from "@/lib/factory-definitions/workflow-schema";
import { workflowTemplateRevisionSchema } from "./workflow-templates";

const id = z.string().uuid().toLowerCase();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const workflowBaseDefinitionSchema = z.strictObject({
  activationId: id,
  revisionId: id,
  digest,
});
const unavailableBaseSchema = z
  .strictObject({ activationId: z.null(), revisionId: z.null(), digest: z.null() })
  .transform(() => null);
const nullableWorkflowBaseSchema = z.union([
  workflowBaseDefinitionSchema,
  unavailableBaseSchema,
  z.null(),
]);
const workflowHeadSchema = z.strictObject({
  draftId: id.nullable(),
  activationId: id.nullable(),
});
const expectation = workflowHeadSchema.extend({ baseDefinition: workflowBaseDefinitionSchema });
const workflowIdentitySchema = z.strictObject({
  workflowId: id,
  displayName: z.string().trim().min(1).max(120),
});

export const workflowAuthoringGraphSchema = workflowDraftGraphSchema;
export type WorkflowAuthoringGraph = z.output<typeof workflowAuthoringGraphSchema>;

export const createWorkflowAuthoringSchema = workflowIdentitySchema.extend({
  template: workflowTemplateRevisionSchema.optional(),
});
export const workflowAuthoringPathSchema = z.object({
  workspaceId: id,
  factoryId: id,
  workflowId: id,
});
export const workflowAuthoringSnapshotSchema = workflowIdentitySchema
  .extend(workflowHeadSchema.shape)
  .extend({
    baseDefinition: nullableWorkflowBaseSchema,
    draftBaseDefinition: nullableWorkflowBaseSchema,
    graph: workflowAuthoringGraphSchema.nullable(),
    draftDigest: digest.nullable(),
    recentDrafts: z
      .strictObject({ id, revision: z.number().int().positive().safe() })
      .array()
      .max(20),
    publishedDraftId: id.nullable(),
    publishedGraphRevisionId: id.nullable(),
    template: workflowTemplateRevisionSchema.nullish(),
    selectedDraftId: id.nullable(),
    selectedDraftGraph: workflowAuthoringGraphSchema.nullable(),
    selectedDraftDigest: digest.nullable(),
    selectedDraftBaseDefinition: nullableWorkflowBaseSchema,
  });
export const workflowAuthoringListSchema = z.object({
  workflows: workflowIdentitySchema
    .extend(workflowHeadSchema.shape)
    .extend({
      publishedDraftId: id.nullable(),
    })
    .array()
    .max(51),
});
export const workflowAuthoringCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("save"),
    requestId: id,
    expected: expectation.extend({ baseDefinition: workflowBaseDefinitionSchema.nullable() }),
    graph: z.unknown(),
    rebase: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("publish"),
    requestId: id,
    expected: expectation.extend({ draftId: id }),
  }),
  z.strictObject({
    action: z.literal("delete"),
    requestId: id,
  }),
]);
export const workflowAuthoringReceiptCheckSchema = z.strictObject({
  action: z.literal("check-receipt"),
  command: workflowAuthoringCommandSchema,
});
export const workflowSaveReceiptSchema = z.strictObject({
  draftId: id,
  digest,
  created: z.boolean(),
});
export const workflowDeleteReceiptSchema = z.strictObject({
  workflowId: id,
  discarded: z.boolean(),
});
export const workflowPublishReceiptSchema = workflowSaveReceiptSchema.extend({
  activationId: id,
  graphRevisionId: id,
});

export const workflowReferencePageSize = 100;
const referenceTimestamp = z.string().max(64).datetime({ offset: true });
const memberReferenceCursor = z.strictObject({ id });
const datedReferenceCursor = memberReferenceCursor.extend({ createdAt: referenceTimestamp });
const writerReferenceCursor = memberReferenceCursor.extend({ baseActivationId: id });
export const workflowReferenceQuerySchema = z.union([
  z.strictObject({ catalog: z.literal("approvers"), afterId: id }),
  z.strictObject({ catalog: z.literal("writers"), afterId: id, baseActivationId: id }),
  z.strictObject({
    catalog: z.enum(["prompts", "profiles"]),
    afterId: id,
    afterCreatedAt: referenceTimestamp,
  }),
]);
const referenceChoice = z.strictObject({ id, label: z.string() });
const profileChoice = referenceChoice.extend({
  digest,
  templateRole: z.strictObject({ promptRevisionId: id, canRunForeman: z.boolean() }).optional(),
  agent: z.strictObject({ provider: z.string().max(64), model: z.string().max(200) }).optional(),
  /** Why this profile cannot run the foreman; absent when it can or when `agent` is absent. */
  foremanBlocker: z.string().max(200).optional(),
});
const writerChoice = referenceChoice.extend({
  repositoryId: id,
  version: z.number().int().positive().safe(),
});
const referenceChoices = referenceChoice.array().max(workflowReferencePageSize);
const profileChoices = profileChoice.array().max(workflowReferencePageSize);
const writerChoices = writerChoice.array().max(workflowReferencePageSize);
const productDeliveryPublishBlockerSchema = z.strictObject({
  code: z.enum([
    "definition",
    "repository",
    "implementation-agent",
    "execution-policy",
    "execution-grant",
    "service-credential",
    "specification-stage",
    "delivery-policy",
    "validation-evidence",
    "later-stage-approval",
  ]),
  message: z.string(),
});
export type ProductDeliveryPublishBlocker = z.output<typeof productDeliveryPublishBlockerSchema>;
export const workflowReferencePageSchema = z.discriminatedUnion("catalog", [
  z.strictObject({
    catalog: z.literal("prompts"),
    items: referenceChoices,
    nextCursor: datedReferenceCursor.nullable(),
  }),
  z.strictObject({
    catalog: z.literal("approvers"),
    items: referenceChoices,
    nextCursor: memberReferenceCursor.nullable(),
  }),
  z.strictObject({
    catalog: z.literal("profiles"),
    items: profileChoices,
    nextCursor: datedReferenceCursor.nullable(),
  }),
  z.strictObject({
    catalog: z.literal("writers"),
    items: writerChoices,
    nextCursor: writerReferenceCursor.nullable(),
  }),
]);
const workflowEditorChoicesSchema = z.strictObject({
  prompts: referenceChoice.array(),
  approvers: referenceChoice.array(),
  profiles: profileChoice.array(),
  writers: writerChoice.array(),
  grant: z.strictObject({ id, version: z.number().int().positive().safe() }).nullable(),
  grantRepository: z.string().optional(),
  productDeliveryPublishBlockers: productDeliveryPublishBlockerSchema.array().optional(),
  templateSource: z
    .strictObject({
      label: z.string(),
      anyoneCanApprove: z.boolean(),
      approverMemberIds: id.array(),
      hasRequiredEvidence: z.boolean(),
      canDraftProductScope: z.boolean(),
    })
    .optional(),
  nextCursors: z.strictObject({
    prompts: datedReferenceCursor.nullable(),
    approvers: memberReferenceCursor.nullable(),
    profiles: datedReferenceCursor.nullable(),
    writers: writerReferenceCursor.nullable(),
  }),
});
export const workflowAuthoringEditorSchema = z.strictObject({
  snapshot: workflowAuthoringSnapshotSchema,
  choices: workflowEditorChoicesSchema,
});
export type WorkflowAuthoringSnapshot = z.output<typeof workflowAuthoringSnapshotSchema>;
export type WorkflowAuthoringCommand = z.output<typeof workflowAuthoringCommandSchema>;
export type WorkflowBaseDefinition = z.output<typeof workflowBaseDefinitionSchema>;
export type WorkflowReferenceQuery = z.output<typeof workflowReferenceQuerySchema>;
export type WorkflowReferenceKind = WorkflowReferenceQuery["catalog"];
export type WorkflowDatedReferenceCursor = z.output<typeof datedReferenceCursor>;
export type WorkflowReferencePage = z.output<typeof workflowReferencePageSchema>;
export type WorkflowReferenceCursor = NonNullable<WorkflowReferencePage["nextCursor"]>;
export type WorkflowEditorCatalog = z.output<typeof workflowEditorChoicesSchema>;

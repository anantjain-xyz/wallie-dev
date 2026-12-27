import { z } from "zod/v4";

import { slackChannelIdSchema } from "@/lib/connectors/slack/contracts";

const uuid = z.uuid().toLowerCase();
const provider = z.enum(["github", "linear", "slack"]);
const revision = z.number().int().nonnegative();
const generation = revision.positive();
export const externalId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s\p{Cc}]+$/u);
const cursor = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\p{Cc}]+$/u);
const label = z.string().min(1).max(256);
const option = z.strictObject({ id: externalId, label });

export const connectorCatalogQuerySchema = z.union([
  z.strictObject({
    provider: z.literal("slack"),
    kind: z.literal("channel"),
    installationId: uuid,
    cursor: cursor.optional(),
  }),
  z.strictObject({
    provider: z.literal("github"),
    kind: z.literal("repository").default("repository"),
    cursor: uuid.optional(),
  }),
  z.strictObject({
    provider: z.literal("github"),
    kind: z.literal("label"),
    resourceId: uuid,
    cursor: z
      .string()
      .regex(/^[1-9][0-9]{0,7}$/)
      .transform(Number)
      .optional(),
  }),
  z.strictObject({
    provider: z.literal("linear"),
    kind: z.enum(["team", "project"]),
    cursor: cursor.optional(),
  }),
  z.strictObject({
    provider: z.literal("linear"),
    kind: z.enum(["team", "label"]),
    resourceId: uuid,
    cursor: cursor.optional(),
  }),
  z.strictObject({
    provider: z.literal("linear"),
    kind: z.literal("state"),
    resourceId: uuid,
    teamId: uuid.optional(),
    cursor: cursor.optional(),
  }),
  z.strictObject({
    provider: z.literal("linear"),
    kind: z.literal("resource"),
    resourceId: uuid,
  }),
  z.strictObject({
    provider: z.literal("slack"),
    kind: z.literal("resource"),
    resourceId: uuid,
  }),
]);

export const connectorCatalogResponseSchema = z.strictObject({
  provider,
  kind: z.enum(["repository", "label", "team", "project", "channel", "state", "resource"]),
  tenant: option,
  resources: z.array(
    option.extend({
      externalId: externalId.optional(),
      description: z.string().max(512).optional(),
      teamId: uuid.optional(),
    }),
  ),
  nextCursor: cursor.nullable(),
});

export const connectorSetupCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("connect"),
    provider: z.enum(["github", "linear"]),
    expectedTenantId: externalId,
    expectedGeneration: revision,
  }),
  z.strictObject({
    action: z.literal("map"),
    installationId: uuid,
    expectedGeneration: generation,
    expectedMappingRevision: revision,
    resource: z.union([
      z.strictObject({ kind: z.enum(["repository", "team", "project"]), id: uuid }),
      z.strictObject({ kind: z.literal("channel"), id: slackChannelIdSchema }),
    ]),
  }),
  z.strictObject({
    action: z.literal("disable"),
    resourceId: uuid,
    expectedGeneration: generation,
    expectedMappingRevision: generation,
  }),
  z.strictObject({
    action: z.literal("release"),
    resourceId: uuid,
    expectedGeneration: generation,
    expectedMappingRevision: generation,
  }),
  z.strictObject({
    action: z.literal("disconnect"),
    installationId: uuid,
    expectedGeneration: generation,
  }),
  z.strictObject({
    action: z.literal("github_request"),
    resourceId: uuid,
    sourceKind: z.enum(["issue", "pull_request"]),
    expectedRevision: revision,
    labelId: generation,
    labelName: label.regex(/^[^\p{Cc}]+$/u),
  }),
  z.strictObject({
    action: z.literal("disable_github_request"),
    resourceId: uuid,
    sourceKind: z.enum(["issue", "pull_request"]),
    expectedRevision: revision.positive(),
  }),
]);

export const connectorSetupResponseSchema = z.union([
  z.strictObject({ installationId: uuid, generation }),
  z.strictObject({ resourceId: uuid, mappingRevision: generation }),
  z.strictObject({ disconnected: z.literal(true) }),
  z.strictObject({ released: z.literal(true) }),
  z.strictObject({ revision: generation }),
]);

/** Setup refusals the UI explains by code; the server sends the same text. */
export const connectorSetupErrorCodes = {
  linear_admin_required:
    "Another workspace already uses this Linear organization. To connect it here too, save an API key from a Linear admin in Linear settings.",
} as const;

export type ConnectorCatalogResponse = z.output<typeof connectorCatalogResponseSchema>;
export type ConnectorCatalogOption = ConnectorCatalogResponse["resources"][number];
export type ConnectorSetupCommand = z.output<typeof connectorSetupCommandSchema>;
export type ConnectorSetupResponse = z.output<typeof connectorSetupResponseSchema>;

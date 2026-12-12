import { z } from "zod";

import { AGENT_EFFORT_LEVELS, AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { sandboxProviderSchema } from "@/lib/sandbox-connections/contracts";

const uuid = z.string().uuid();
const grantVersion = z.number().int().safe().positive();
const profileFields = z.object({
  provider: z.enum(AGENT_PROVIDERS),
  model: z.string().min(1),
  effort: z.enum(AGENT_EFFORT_LEVELS).nullable(),
});
/** Why a credential is not ready, so the UI can link to the place that fixes it. */
export const CREDENTIAL_READINESS_CODES = [
  "credential_not_connected",
  "credential_reconnect",
  "credential_owner_missing",
  "binding_missing",
  "binding_revoked",
  "grant_unavailable",
  "check_error",
] as const;

/** Why the sandbox is not ready: the workspace connection, then the capability check. */
export const SANDBOX_READINESS_CODES = [
  "sandbox_disabled",
  "sandbox_not_connected",
  "check_missing",
  "check_stale",
  "check_failed",
  "check_running",
] as const;

function readinessSchema<const Codes extends readonly [string, ...string[]]>(codes: Codes) {
  return z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready") }).strict(),
    z
      .object({
        status: z.literal("unavailable"),
        reason: z.string(),
        code: z.enum(codes).optional(),
      })
      .strict(),
  ]);
}
const credentialReadiness = readinessSchema(CREDENTIAL_READINESS_CODES);
const sandboxReadiness = readinessSchema(SANDBOX_READINESS_CODES);
const profileReadiness = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable"), reason: z.string() }).strict(),
  z
    .object({
      status: z.literal("checked"),
      credential: credentialReadiness,
      sandbox: sandboxReadiness,
    })
    .strict(),
]);

export type CredentialReadiness = z.infer<typeof credentialReadiness>;
export type SandboxReadiness = z.infer<typeof sandboxReadiness>;
export type ProfileReadiness = z.infer<typeof profileReadiness>;

export const factoryEditorExecutionProfileResponseSchema = z
  .object({
    profile: profileFields
      .extend({
        sandboxProvider: sandboxProviderSchema,
        credentialAuthority: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("human"), memberId: uuid.nullable() }).strict(),
          z
            .object({
              kind: z.literal("service"),
              grantId: uuid,
              grantVersion,
              bindingId: uuid.nullable(),
            })
            .strict(),
        ]),
      })
      .strict(),
    readiness: profileReadiness,
    /**
     * Runtimes that stages declare in place of the definition agent, each with
     * its own readiness. Present only when a stage has a runtime override.
     */
    stageRuntimes: profileFields
      .extend({ stageIds: z.array(uuid).min(1), readiness: profileReadiness })
      .strict()
      .array()
      .optional(),
  })
  .strict();

export type FactoryEditorExecutionProfileResponse = z.infer<
  typeof factoryEditorExecutionProfileResponseSchema
>;

export const recordedRunExecutionProfileSchema = profileFields
  .extend({
    /** Turn cap an older Claude Code run was launched with; null for uncapped runs. */
    maxTurns: z.number().int().positive().nullable(),
    sandboxProvider: sandboxProviderSchema.nullable(),
    sandboxConnectionRevision: uuid.nullable(),
    workerRuntime: z.enum(["node", "workerd"]),
    definitionRevisionId: uuid.nullable(),
    factoryId: uuid,
    agentId: uuid.nullable(),
    promptRevisionId: uuid.nullable(),
    invokingMemberId: uuid.nullable(),
    triggeredByMemberId: uuid.nullable(),
    authority: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("human"), memberId: uuid }).strict(),
      z
        .object({
          kind: z.literal("service"),
          grantId: uuid,
          grantVersion,
          bindingId: uuid,
          servicePrincipalId: uuid,
        })
        .strict(),
      z.object({ kind: z.literal("unavailable") }).strict(),
    ]),
  })
  .strict();

export type RecordedRunExecutionProfile = z.infer<typeof recordedRunExecutionProfileSchema>;

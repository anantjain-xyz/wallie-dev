import { z } from "zod";

import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { sandboxProviderSchema } from "@/lib/sandbox-connections/contracts";

import {
  CREDENTIAL_READINESS_CODES,
  SANDBOX_READINESS_CODES,
  type CredentialReadiness,
  type SandboxReadiness,
} from "./execution-profile-contracts";

const uuid = z.string().uuid();

/**
 * `ready`, a readiness code, or `profile_unavailable` when the runtime itself
 * cannot run (for example a model its agent does not support).
 */
const credentialStatusSchema = z.enum([
  "ready",
  ...CREDENTIAL_READINESS_CODES,
  "profile_unavailable",
]);
const sandboxStatusSchema = z.enum(["ready", ...SANDBOX_READINESS_CODES, "profile_unavailable"]);

export type EffectiveCredentialStatus = z.infer<typeof credentialStatusSchema>;
export type EffectiveSandboxStatus = z.infer<typeof sandboxStatusSchema>;

/** A credential readiness as one status; an uncoded failure reads as a failed check. */
export function credentialReadinessStatus(
  credential: CredentialReadiness,
): EffectiveCredentialStatus {
  return credential.status === "ready" ? "ready" : (credential.code ?? "check_error");
}

/** A sandbox readiness as one status; an uncoded failure reads as a check to rerun. */
export function sandboxReadinessStatus(sandbox: SandboxReadiness): EffectiveSandboxStatus {
  return sandbox.status === "ready" ? "ready" : (sandbox.code ?? "check_stale");
}

/**
 * What the live release of a factory runs with, as the signed-in member may
 * see it. Member-run status is the viewer's own provider access only; it never
 * describes another member. Service-run status is binding readiness only.
 * Sandbox status and the IDs links need are present for workspace managers.
 */
export const factoryEffectiveCredentialsResponseSchema = z
  .object({
    release: z
      .object({
        activationNumber: z.number().int().positive(),
        mode: z.enum(["member", "service"]),
        sandboxProvider: sandboxProviderSchema,
        /** The definition runtime first, then each stage runtime override. */
        runtimes: z
          .object({
            provider: z.enum(AGENT_PROVIDERS),
            model: z.string().min(1),
            credential: credentialStatusSchema,
            sandbox: sandboxStatusSchema.optional(),
          })
          .strict()
          .array()
          .min(1),
        manager: z.object({ revisionId: uuid, repositoryId: uuid }).strict().optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type FactoryEffectiveCredentialsResponse = z.infer<
  typeof factoryEffectiveCredentialsResponseSchema
>;
export type FactoryEffectiveCredentialsRelease = NonNullable<
  FactoryEffectiveCredentialsResponse["release"]
>;

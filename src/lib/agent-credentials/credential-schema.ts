import { z } from "zod";

/** A pasted provider credential, before any provider-specific prefix check. */
export const credentialSchema = z
  .string({ invalid_type_error: "Credential must be a string." })
  .trim()
  .min(20, "Credential is too short.")
  .max(4096, "Credential is too long.");

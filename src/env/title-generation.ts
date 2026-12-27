import { z } from "zod";

import { blankAsUnset } from "@/env/worker";

/**
 * Apart from `@/env/server`, so the bot workers can generate session titles
 * without loading the web app's whole environment schema.
 */
export const titleGenerationEnvSchema = z.object({
  OPENROUTER_API_KEY: z.preprocess(blankAsUnset, z.string().min(1).optional()),
  WALLIE_TITLE_MODEL: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z
      .string()
      .regex(/^[^\s/]+\/[^\s]+$/, "Use an explicit OpenRouter model ID.")
      .optional(),
  ),
});

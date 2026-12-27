import { z } from "zod";

/** Settings that only `next build` reads. */
export const buildEnvSchema = z.object({
  WALLIE_SKIP_BUILD_TYPECHECK: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z.enum(["0", "1"]).optional(),
  ),
});

/** `0` and unset both mean no; a mistyped value fails instead of being ignored. */
export const skipsBuildTypecheck = (input: Record<string, string | undefined> = process.env) =>
  buildEnvSchema.parse(input).WALLIE_SKIP_BUILD_TYPECHECK === "1";

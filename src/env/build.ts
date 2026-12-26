import { z } from "zod";

/** Settings that only `next build` reads. */
export const buildEnvSchema = z.object({
  WALLIE_SKIP_BUILD_TYPECHECK: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z.literal("1").optional(),
  ),
});

/** A mistyped value fails the build instead of being ignored. */
export const skipsBuildTypecheck = (input: Record<string, string | undefined> = process.env) =>
  buildEnvSchema.parse(input).WALLIE_SKIP_BUILD_TYPECHECK === "1";

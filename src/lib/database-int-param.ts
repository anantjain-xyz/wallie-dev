import { z } from "zod";

/** A URL parameter holding a positive Postgres `int4`, such as a revision or version number. */
export const databaseIntParam = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().max(2_147_483_647));

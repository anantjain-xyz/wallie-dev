import { z } from "zod";

const sessionIdSchema = z.string().uuid();

/** Whether a path value can name a session. Postgres refuses to compare any other text with an id. */
export function isSessionId(value: string) {
  return sessionIdSchema.safeParse(value).success;
}

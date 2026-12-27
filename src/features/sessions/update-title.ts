import { z } from "zod";

export const updateSessionTitlePayloadSchema = z.object({
  title: z.string().trim().min(1, "Title is required."),
});

export const updateSessionTitleClientInputSchema = updateSessionTitlePayloadSchema.extend({
  sessionId: z.string().uuid("Session id is invalid."),
});

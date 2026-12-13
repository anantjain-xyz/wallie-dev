import { z } from "zod";

import { addressSlugPattern, slugifyAddress } from "@/lib/slugs";

export const workspaceSlugPattern = addressSlugPattern;

export const createWorkspaceInputSchema = z.object({
  name: z.string().trim().min(1, "Workspace name is required.").max(80),
  slug: z
    .string()
    .trim()
    .max(63, "Workspace slugs must stay under 64 characters.")
    .regex(workspaceSlugPattern, "Use lowercase letters, numbers, and single hyphens only.")
    .optional()
    .or(z.literal("")),
});

/** The workspace address preview query: one complete, valid address. */
export const workspaceSlugPreviewQuerySchema = z
  .string()
  .max(63, "Workspace slugs must stay under 64 characters.")
  .regex(workspaceSlugPattern, "Use lowercase letters, numbers, and single hyphens only.");

export const workspaceIdParamsSchema = z.object({
  workspaceId: z.string().uuid("Workspace id is invalid."),
});

export const updateWorkspaceNamePayloadSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Workspace name is required.")
    .max(80, "Workspace names must stay under 81 characters."),
});

export const deleteWorkspacePayloadSchema = z.object({
  confirmation: z.string().min(1, "Type the workspace name to confirm deletion."),
});

export function normalizeWorkspaceSlug(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase();

  return normalized ? normalized : undefined;
}

/**
 * The address Wallie derives from a workspace name, capped at 63 characters
 * like the database allocator, so a long name previews the address it gets.
 */
export function slugifyWorkspaceName(value: string) {
  return slugifyAddress(value).slice(0, 63).replace(/-+$/, "") || "workspace";
}

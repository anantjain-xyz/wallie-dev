import { z } from "zod";

const vercelIdSchema = z
  .string()
  .trim()
  .min(1, "Vercel id is required.")
  .max(128, "Vercel ids must stay under 128 characters.");

export const upsertVercelSandboxConnectionSchema = z.object({
  projectId: vercelIdSchema,
  teamId: vercelIdSchema,
  token: z.string().trim().min(1, "Vercel token is required.").max(4000),
});

export type VercelSandboxConnectionStatus = "connected" | "error";

export type VercelSandboxCredentials = z.infer<typeof upsertVercelSandboxConnectionSchema>;

export type VercelProjectOption = { id: string; name: string };
export type VercelTeamOption = VercelProjectOption & { slug: string };

export type VercelSandboxConnectionPreview = {
  connectionRevision: string;
  lastValidationError: string | null;
  projectId: string;
  projectName: string | null;
  status: VercelSandboxConnectionStatus;
  teamId: string;
  tokenPreview: string | null;
  updatedAt: string;
  workspaceId: string;
};

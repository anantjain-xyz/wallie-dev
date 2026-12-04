import { z } from "zod";

import type { VercelSandboxConnectionPreview } from "@/lib/vercel-sandbox/contracts";
import { SANDBOX_PROVIDER_IDS, type SandboxProvider } from "@/lib/sandbox/types";

export const SANDBOX_PROVIDERS = SANDBOX_PROVIDER_IDS;
export const sandboxProviderSchema = z.enum(SANDBOX_PROVIDERS);
export const sandboxConnectionStatusSchema = z.enum(["connected", "error"]);

export const upsertE2BSandboxConnectionSchema = z.object({
  apiKey: z.string().trim().min(1, "E2B API key is required.").max(4000),
  // A template name (optionally `team/name` or `name:tag`) or a template ID.
  template: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._/:-]*$/,
      "E2B template must be a template name or ID, such as wallie-8gb.",
    )
    .optional(),
});

export const upsertDaytonaSandboxConnectionSchema = z.object({
  apiKey: z.string().trim().min(1, "Daytona API key is required.").max(4000),
  apiUrl: z.string().trim().max(2048).optional(),
  target: z.string().trim().min(1).max(128).optional(),
});

export const updateSandboxSettingsSchema = z.object({
  activeProvider: sandboxProviderSchema,
  expectedRevision: z.number().int().positive(),
});

export type SandboxConnectionStatus = z.infer<typeof sandboxConnectionStatusSchema>;

type ApiKeySandboxConnectionPreview = {
  apiKeyPreview: string | null;
  connectionRevision: string;
  lastValidatedAt: string | null;
  lastValidationError: string | null;
  status: SandboxConnectionStatus;
  updatedAt: string;
  workspaceId: string;
};

export type E2BSandboxConnectionPreview = ApiKeySandboxConnectionPreview & {
  template: string | null;
};

export type DaytonaSandboxConnectionPreview = ApiKeySandboxConnectionPreview & {
  apiUrl: string;
  target: string | null;
};

export type SandboxConnectionPreviews = {
  daytona: DaytonaSandboxConnectionPreview | null;
  e2b: E2BSandboxConnectionPreview | null;
  vercel: VercelSandboxConnectionPreview | null;
};

export type SandboxSettingsResponse = {
  activeProvider: SandboxProvider;
  connections: SandboxConnectionPreviews;
  enabledProviders: SandboxProvider[];
  revision: number;
  updatedAt: string | null;
};

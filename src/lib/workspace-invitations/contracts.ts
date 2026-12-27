import { z } from "zod";

import type { Enums, Tables } from "@/lib/supabase/database.types";
import { workspaceMemberFullNameSchema } from "@/lib/workspace-members/contracts";
import { workspaceIdParamsSchema } from "@/lib/workspaces";

export const WORKSPACE_INVITATION_EXPIRES_DAYS = 7;

export const workspaceInvitationRoleSchema = z.enum(["member", "admin"]);

export const workspaceInvitationActionParamsSchema = workspaceIdParamsSchema.extend({
  invitationId: z.string().uuid("Invitation id is invalid."),
});

export const createWorkspaceInvitationSchema = z.object({
  email: z
    .string()
    .trim()
    .email("Enter a valid email address.")
    .transform((email) => email.toLowerCase()),
  fullName: workspaceMemberFullNameSchema,
  role: workspaceInvitationRoleSchema.default("member"),
});

export type WorkspaceInvitationRole = z.infer<typeof workspaceInvitationRoleSchema>;
export type WorkspaceInvitationStatus = Enums<"workspace_invitation_status">;

export type WorkspaceInvitation = {
  createdAt: string;
  email: string;
  expiresAt: string;
  fullName: string | null;
  id: string;
  lastSentAt: string | null;
  role: WorkspaceInvitationRole;
  status: WorkspaceInvitationStatus;
  updatedAt: string;
  workspaceId: string;
};

export type WorkspaceInvitationRow = Pick<
  Tables<"workspace_invitations">,
  | "created_at"
  | "email"
  | "expires_at"
  | "full_name"
  | "id"
  | "last_sent_at"
  | "role"
  | "status"
  | "updated_at"
  | "workspace_id"
>;

export type WorkspaceInvitationResponse = {
  invitation: WorkspaceInvitation;
};

export function mapWorkspaceInvitationRow(row: WorkspaceInvitationRow): WorkspaceInvitation {
  return {
    createdAt: row.created_at,
    email: row.email,
    expiresAt: row.expires_at,
    fullName: row.full_name,
    id: row.id,
    lastSentAt: row.last_sent_at,
    role: workspaceInvitationRoleSchema.parse(row.role),
    status: row.status,
    updatedAt: row.updated_at,
    workspaceId: row.workspace_id,
  };
}

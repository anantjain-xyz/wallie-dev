import { NextResponse } from "next/server";

import { enforceRateLimit } from "@/lib/rate-limit";
import {
  sessionAttachmentExpiryMs,
  type SessionAttachmentMimeType,
  type SessionAttachmentUploadResponse,
} from "@/lib/storage/contracts";
import { normalizeImageFileName } from "@/lib/storage/image-upload";
import {
  createSessionAttachmentIdentity,
  sessionAttachmentBucket,
  validateSessionAttachmentFile,
} from "@/lib/storage/session-attachment";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { workspaceIdParamsSchema } from "@/lib/workspaces";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";
import { uploadWorkspaceObject } from "@/lib/workspaces/resource-operations";

type RouteContext = {
  params: Promise<{ workspaceId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const parsedParams = workspaceIdParamsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: parsedParams.error.issues[0]?.message ?? "Workspace id is invalid." },
      { status: 400 },
    );
  }

  const access = await requireWorkspaceAccessById(parsedParams.data.workspaceId);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const gated = await enforceRateLimit(
    "sessionAttachments",
    `${access.context.workspace.id}:${access.context.currentMember.id}`,
  );
  if (gated.response) {
    return gated.response;
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "Select an image before uploading a session attachment." },
      { status: 400 },
    );
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  try {
    validateSessionAttachmentFile(file, bytes);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Session image is invalid." },
      { status: 400 },
    );
  }

  const admin = createSupabaseAdminClient();
  const identity = createSessionAttachmentIdentity(access.context.workspace.id, file.type);
  const fileName = normalizeImageFileName(file.name, file.type);
  const { error: uploadError } = await uploadWorkspaceObject(admin, {
    bucket: sessionAttachmentBucket,
    bytes,
    contentType: file.type,
    path: identity.storagePath,
    workspaceId: access.context.workspace.id,
  });

  if (uploadError) {
    return NextResponse.json({ error: "Wallie could not store that image." }, { status: 500 });
  }

  const { error: insertError } = await admin.from("session_attachments").insert({
    content_type: file.type,
    expires_at: new Date(Date.now() + sessionAttachmentExpiryMs).toISOString(),
    id: identity.id,
    original_filename: fileName,
    size_bytes: bytes.length,
    status: "ready",
    storage_path: identity.storagePath,
    uploaded_by_member_id: access.context.currentMember.id,
    workspace_id: access.context.workspace.id,
  });

  if (insertError) {
    // best-effort: no attachment row references this object; the insert error
    // is reported either way.
    await admin.storage.from(sessionAttachmentBucket).remove([identity.storagePath]);
    return NextResponse.json(
      { error: "Wallie could not prepare that image for the session." },
      { status: 500 },
    );
  }

  return NextResponse.json<SessionAttachmentUploadResponse>(
    {
      contentType: file.type as SessionAttachmentMimeType,
      fileName,
      id: identity.id,
      sizeBytes: bytes.length,
    },
    { status: 201 },
  );
}

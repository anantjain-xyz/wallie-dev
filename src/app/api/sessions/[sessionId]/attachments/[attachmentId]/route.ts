import { NextResponse } from "next/server";

import { serverFailure } from "@/lib/http/server-failure";
import { sessionAttachmentReadParamsSchema } from "@/lib/storage/contracts";
import { inlineContentDisposition } from "@/lib/storage/image-upload";
import { sessionAttachmentBucket } from "@/lib/storage/session-attachment";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type RouteContext = {
  params: Promise<{ attachmentId: string; sessionId: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  const parsedParams = sessionAttachmentReadParamsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: parsedParams.error.issues[0]?.message ?? "Attachment input is invalid." },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Sign in before viewing session images." }, { status: 401 });
  }

  const { data: session, error: sessionError } = await supabase
    .from("sessions")
    .select("id, workspace_id")
    .eq("id", parsedParams.data.sessionId)
    .maybeSingle();
  if (sessionError) {
    return serverFailure(
      "session-attachment lookup",
      sessionError,
      "Wallie could not load that image.",
    );
  }
  if (!session) {
    return NextResponse.json({ error: "Session image not found." }, { status: 404 });
  }

  const admin = createSupabaseAdminClient();
  const { data: attachment, error: attachmentError } = await admin
    .from("session_attachments")
    .select("content_type, original_filename, storage_path")
    .eq("id", parsedParams.data.attachmentId)
    .eq("session_id", session.id)
    .eq("workspace_id", session.workspace_id)
    .eq("status", "attached")
    .maybeSingle();
  if (attachmentError) {
    return NextResponse.json({ error: "Wallie could not load that image." }, { status: 500 });
  }
  if (!attachment) {
    return NextResponse.json({ error: "Session image not found." }, { status: 404 });
  }

  const { data: image, error: downloadError } = await admin.storage
    .from(sessionAttachmentBucket)
    .download(attachment.storage_path);
  if (downloadError || !image) {
    return NextResponse.json({ error: "Wallie could not load that image." }, { status: 500 });
  }

  return new NextResponse(await image.arrayBuffer(), {
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": inlineContentDisposition(attachment.original_filename),
      "content-type": attachment.content_type,
      "x-content-type-options": "nosniff",
    },
    status: 200,
  });
}

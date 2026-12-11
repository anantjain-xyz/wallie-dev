import { NextResponse } from "next/server";

import {
  MAX_DICTATION_BYTES,
  isAllowedDictationMimeType,
  normalizeDictationMimeType,
} from "@/lib/dictation/contracts";
import {
  DictationTranscriptionError,
  isDictationConfigured,
  transcribeAudio,
} from "@/lib/dictation/server";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";
import { workspaceIdParamsSchema } from "@/lib/workspaces";

export const preferredRegion = "home";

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

  if (!isDictationConfigured()) {
    return NextResponse.json({ error: "Dictation is not configured." }, { status: 503 });
  }

  const gated = await enforceRateLimit(
    "dictation",
    `${access.context.workspace.id}:${access.context.currentMember.id}`,
  );
  if (gated.response) {
    return gated.response;
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "Select an audio recording to transcribe." },
      { status: 400 },
    );
  }

  if (file.size < 1) {
    return NextResponse.json({ error: "The recording was empty. Try again." }, { status: 400 });
  }

  if (file.size > MAX_DICTATION_BYTES) {
    return NextResponse.json(
      { error: "The recording is too large. Keep dictation under 4 MB." },
      { status: 413 },
    );
  }

  if (!isAllowedDictationMimeType(file.type)) {
    return NextResponse.json({ error: "That audio format is not supported." }, { status: 400 });
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { text } = await transcribeAudio({
      bytes,
      fileName: file.name,
      mimeType: normalizeDictationMimeType(file.type),
    });
    return NextResponse.json({ text }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const category = error instanceof DictationTranscriptionError ? error.category : "network";
    if (category === "configuration") {
      return NextResponse.json({ error: "Dictation is not configured." }, { status: 503 });
    }
    if (category === "timeout") {
      return NextResponse.json({ error: "Dictation timed out. Try again." }, { status: 504 });
    }
    return NextResponse.json(
      { error: "Dictation is temporarily unavailable. Try again." },
      { status: 502 },
    );
  }
}

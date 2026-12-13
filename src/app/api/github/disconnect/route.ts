import { NextResponse } from "next/server";
import { z } from "zod";

import { disconnectGitHubInstallationForWorkspace } from "@/features/github/service";
import { resolveAppOrigin } from "@/lib/app-url";
import { workspaceGitHubCallbackReturnPath } from "@/lib/routes";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const workspaceIdSchema = z.string().uuid();
const noStore = { "Cache-Control": "no-store" };

/**
 * Unlinks GitHub from one workspace. A plain same-origin form posts here, so the
 * settings page needs no extra client code. Other workspaces linked to the same
 * installation are untouched; uninstalling on GitHub is what removes them all.
 */
export async function POST(request: Request) {
  const appOrigin = resolveAppOrigin();
  if (request.headers.get("origin") !== appOrigin) {
    return NextResponse.json(
      { error: "Send this request from Wallie." },
      { status: 403, headers: noStore },
    );
  }

  const form = await request.formData().catch(() => null);
  const workspaceId = workspaceIdSchema.safeParse(form?.get("workspaceId"));
  if (!workspaceId.success) {
    return NextResponse.json(
      { error: "Workspace id is invalid." },
      { status: 400, headers: noStore },
    );
  }

  const access = await requireWorkspaceAccessById(workspaceId.data, { requireManager: true });
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status, headers: noStore });
  }

  await disconnectGitHubInstallationForWorkspace(access.context.workspace.id);

  return NextResponse.redirect(
    new URL(
      workspaceGitHubCallbackReturnPath(access.context.workspace.slug, "disconnected"),
      appOrigin,
    ),
    { status: 303, headers: noStore },
  );
}

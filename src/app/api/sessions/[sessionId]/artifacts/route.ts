import { NextResponse } from "next/server";
import { z } from "zod";

import {
  mayContainEvidenceLinks,
  renderMarkdownToHtml,
} from "@/components/shared/markdown-content.server";
import { loadPinnedFactoryExecution } from "@/lib/factory-definitions/runtime-definition";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { loadArtifactEvidenceLinks } from "@/lib/validation-evidence/artifact-links";

export const preferredRegion = "home";

type RouteContext = {
  params: Promise<{
    sessionId: string;
  }>;
};

const paramsSchema = z.object({
  sessionId: z.string().uuid("Session id is invalid."),
});

const artifactQuerySchema = z
  .object({
    stage: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    latest: z.literal("true").optional(),
    artifactId: z.string().uuid("Artifact id is invalid.").optional(),
    version: z.coerce.number().int().positive().optional(),
  })
  .refine(
    ({ artifactId, latest, version }) => [artifactId, latest, version].filter(Boolean).length <= 1,
    {
      message: "Choose one artifact id, latest, or version selector.",
    },
  );

function formatAuthorLabel(provider: string | null | undefined, model: string | null | undefined) {
  if (!provider && !model) return "Agent";
  if (provider === "claude-code") return model ? `Claude Code (${model})` : "Claude Code";
  if (provider === "codex") return model ? `Codex (${model})` : "Codex";
  if (provider === "cursor") return model ? `Cursor (${model})` : "Cursor";
  if (provider === "opencode") return model ? `OpenCode (${model})` : "OpenCode";
  if (provider === "pi") return model ? `Pi (${model})` : "Pi";
  if (provider && model) return `${provider} (${model})`;
  return provider ?? model ?? "Agent";
}

/**
 * Pair each artifact version with the successful run that produced it.
 *
 * `markRunSuccess` runs after `insertArtifact` + the awaiting_review pointer flip,
 * so a producing run's `finished_at` is always >= its artifact's `created_at`.
 * Pre-reset successful runs finish earlier and must not be reused — especially
 * during the window where the replacement artifact is visible but the new run
 * is not yet marked success (trailing-count mapping would pick an old author).
 */
function mapAuthorsByFinishedAt(
  artifactRows: Array<{ created_at: string; version: number }>,
  runRows: Array<{
    finished_at: string | null;
    model_name: string | null;
    model_provider: string | null;
  }>,
): Map<number, string> {
  const artifactsAsc = [...artifactRows].sort((left, right) => left.version - right.version);
  const runsAsc = runRows
    .filter(
      (run): run is typeof run & { finished_at: string } => typeof run.finished_at === "string",
    )
    .sort((left, right) => Date.parse(left.finished_at) - Date.parse(right.finished_at));

  const authorsByVersion = new Map<number, string>();
  let runIndex = 0;
  for (const artifact of artifactsAsc) {
    const artifactTime = Date.parse(artifact.created_at);
    while (runIndex < runsAsc.length) {
      const run = runsAsc[runIndex]!;
      runIndex += 1;
      if (Date.parse(run.finished_at) < artifactTime) continue;
      authorsByVersion.set(artifact.version, formatAuthorLabel(run.model_provider, run.model_name));
      break;
    }
  }
  return authorsByVersion;
}

export async function GET(request: Request, context: RouteContext) {
  const params = await context.params;
  const parsedParams = paramsSchema.safeParse(params);
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: parsedParams.error.issues[0]?.message ?? "Session id is invalid." },
      { status: 400 },
    );
  }

  const url = new URL(request.url);
  const parsedQuery = artifactQuerySchema.safeParse({
    latest: url.searchParams.get("latest") ?? undefined,
    artifactId: url.searchParams.get("artifactId") ?? undefined,
    stage: url.searchParams.get("stage") ?? undefined,
    version: url.searchParams.get("version") ?? undefined,
  });
  if (!parsedQuery.success) {
    return NextResponse.json(
      { error: parsedQuery.error.issues[0]?.message ?? "Artifact query is invalid." },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Sign in before viewing artifacts." }, { status: 401 });
  }

  const { data: sessionRow, error: sessionError } = await supabase
    .from("sessions")
    .select(
      "id, pipeline_id, workspace_id, current_stage_id, current_artifact_id, current_artifact_version, execute_pinned_definition, factory_definition_revision_id",
    )
    .eq("id", parsedParams.data.sessionId)
    .maybeSingle();

  if (sessionError) {
    return NextResponse.json({ error: sessionError.message }, { status: 500 });
  }
  if (!sessionRow) {
    return NextResponse.json({ error: "Session not found." }, { status: 404 });
  }

  const { artifactId, latest, stage, version } = parsedQuery.data;
  let selectedStage: { id: string; slug: string } | null = null;
  try {
    const pinned = await loadPinnedFactoryExecution(supabase, sessionRow);
    if (pinned) {
      selectedStage = pinned.stages.find(({ slug }) => slug === stage) ?? null;
    } else {
      const { data: selection, error } = await supabase
        .from("session_selected_stages")
        .select("stage:pipeline_stages!inner(id, slug, pipeline_id)")
        .eq("session_id", sessionRow.id)
        .eq("workspace_id", sessionRow.workspace_id)
        .eq("stage.pipeline_id", sessionRow.pipeline_id)
        .eq("stage.slug", stage)
        .maybeSingle();
      if (error) throw error;
      selectedStage = selection?.stage ?? null;
    }
  } catch {
    return NextResponse.json({ error: "Could not load the selected stage." }, { status: 500 });
  }
  if (!selectedStage) {
    return NextResponse.json({ error: "Selected stage not found." }, { status: 404 });
  }

  if (artifactId || latest || version) {
    const currentLatest = latest && selectedStage.id === sessionRow.current_stage_id;
    const exactArtifactId = artifactId ?? (currentLatest ? sessionRow.current_artifact_id : null);
    if (currentLatest && !exactArtifactId) {
      return NextResponse.json(
        {
          code: "review_artifact_unavailable",
          error:
            "The current review artifact is unavailable or ambiguous. Regenerate the stage or reconcile its history before reviewing.",
        },
        { status: 409 },
      );
    }
    let bodyQuery = supabase
      .from("session_artifacts")
      .select("artifact_json, created_at, id, stage_slug, version")
      .eq("session_id", parsedParams.data.sessionId)
      .eq("stage_id", selectedStage.id)
      .order("version", { ascending: false });

    if (exactArtifactId) bodyQuery = bodyQuery.eq("id", exactArtifactId);
    if (version) bodyQuery = bodyQuery.eq("version", version);
    if (currentLatest) bodyQuery = bodyQuery.eq("version", sessionRow.current_artifact_version);

    // Two candidates suffice to detect a repeated legacy version. Never turn
    // physical row order into authority for the review or historical body.
    const { data: candidates, error: artifactError } = await bodyQuery.limit(2);
    if (artifactError) {
      return NextResponse.json({ error: artifactError.message }, { status: 500 });
    }
    const artifactRow = candidates?.[0];
    if (!artifactRow) {
      if (currentLatest) {
        return NextResponse.json(
          {
            code: "review_artifact_unavailable",
            error:
              "The current review artifact is unavailable. Refresh or regenerate the stage before reviewing.",
          },
          { status: 409 },
        );
      }
      return NextResponse.json({ error: "Artifact not found." }, { status: 404 });
    }
    if (!exactArtifactId && candidates?.[1]?.version === artifactRow.version) {
      return NextResponse.json(
        {
          code: "artifact_version_ambiguous",
          error: "Multiple historical artifacts share this version. Select an artifact by its id.",
        },
        { status: 409 },
      );
    }

    const payload = artifactRow.artifact_json;
    const evidenceLinks =
      typeof payload === "string" && mayContainEvidenceLinks(payload)
        ? await loadArtifactEvidenceLinks({
            supabase,
            sessionId: sessionRow.id,
            workspaceId: sessionRow.workspace_id,
            artifactId: artifactRow.id,
          })
        : undefined;
    return NextResponse.json({
      artifact: {
        createdAt: artifactRow.created_at,
        id: artifactRow.id,
        payload,
        sanitizedHtml:
          typeof payload === "string" ? renderMarkdownToHtml(payload, true, evidenceLinks) : null,
        stageSlug: selectedStage.slug,
        version: artifactRow.version,
      },
    });
  }

  const { data: artifactRows, error: artifactError } = await supabase
    .from("session_artifacts")
    .select("created_at, id, stage_slug, version")
    .eq("session_id", parsedParams.data.sessionId)
    .eq("stage_id", selectedStage.id)
    .order("version", { ascending: false });

  if (artifactError) {
    return NextResponse.json({ error: artifactError.message }, { status: 500 });
  }

  const [{ data: feedbackRows, error: feedbackError }, { data: runRows, error: runError }] =
    await Promise.all([
      supabase
        .from("session_artifact_feedback")
        .select("created_at, feedback_text, target_version")
        .eq("session_id", parsedParams.data.sessionId)
        .eq("stage_id", selectedStage.id),
      supabase
        .from("agent_runs")
        .select("finished_at, model_name, model_provider, status")
        .eq("session_id", parsedParams.data.sessionId)
        .eq("stage_id", selectedStage.id)
        .eq("status", "success")
        .order("finished_at", { ascending: true }),
    ]);

  if (feedbackError) {
    return NextResponse.json({ error: feedbackError.message }, { status: 500 });
  }
  if (runError) {
    return NextResponse.json({ error: runError.message }, { status: 500 });
  }

  const rejectedVersions = new Set((feedbackRows ?? []).map((row) => row.target_version));
  const authorsByVersion = mapAuthorsByFinishedAt(artifactRows ?? [], runRows ?? []);
  // The newest request for changes on this stage: highest version, then newest entry.
  const [latestFeedback] = (feedbackRows ?? [])
    .filter((row) => row.feedback_text?.trim())
    .sort(
      (left, right) =>
        right.target_version - left.target_version ||
        Date.parse(right.created_at) - Date.parse(left.created_at),
    );
  return NextResponse.json({
    artifacts: (artifactRows ?? []).map((row) => ({
      attempt: row.version,
      authorLabel: authorsByVersion.get(row.version) ?? "Agent",
      changesRequested: rejectedVersions.has(row.version),
      createdAt: row.created_at,
      id: row.id,
      stageSlug: selectedStage.slug,
      version: row.version,
    })),
    latestFeedback: latestFeedback
      ? {
          createdAt: latestFeedback.created_at,
          text: latestFeedback.feedback_text,
          version: latestFeedback.target_version,
        }
      : null,
  });
}

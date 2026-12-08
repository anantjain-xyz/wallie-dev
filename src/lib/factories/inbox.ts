import "server-only";

import { compareNewestBrowseKeys, readFactoryPages } from "@/lib/factories/browse";
import {
  factoryInboxCountsRpcSchema,
  factoryInboxCursorSchema,
  factoryInboxProjectionSchema,
  type FactoryInbox,
  type FactoryInboxCounts,
  type FactoryInboxKind,
} from "./inbox-schema";
import type { WorkspaceAccessContext } from "@/lib/workspaces/access";

export class FactoryInboxCursorError extends Error {}

function parseCursor(cursor: string) {
  try {
    if (!/^[a-zA-Z0-9_-]{1,180}$/.test(cursor)) throw new FactoryInboxCursorError();
    return factoryInboxCursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
  } catch {
    throw new FactoryInboxCursorError("Invalid Inbox cursor.");
  }
}

export async function loadFactoryInbox({
  supabase,
  workspaceId,
  factoryIds,
  kind,
  cursor,
}: {
  supabase: WorkspaceAccessContext["supabase"];
  workspaceId: string;
  factoryIds: readonly string[];
  kind?: FactoryInboxKind;
  cursor?: string | null;
}): Promise<FactoryInbox | null> {
  const before = cursor == null ? null : parseCursor(cursor);
  const responses = await readFactoryPages(factoryIds, (factoryId) =>
    supabase.rpc("get_factory_inbox", {
      p_workspace_id: workspaceId,
      p_factory_id: factoryId,
      p_before_at: before?.occurredAt,
      p_before_artifact_id: before?.artifactId,
      ...(kind && { p_kind: kind }),
    }),
  );
  const pages = responses.flatMap(({ data, error }) => {
    if (error) throw error;
    return data === null ? [] : [factoryInboxProjectionSchema.parse(data)];
  });
  if (factoryIds.length && !pages.length) return null;

  const pageSize = 25;
  const candidates = pages
    .flatMap(({ items }) => items)
    .sort((left, right) =>
      compareNewestBrowseKeys(left.occurredAt, left.artifactId, right.occurredAt, right.artifactId),
    );
  const items = candidates.slice(0, pageSize);
  const counts = pages.reduce(
    (total, page) => ({
      review: total.review + page.counts.review,
      clarification: total.clarification + page.counts.clarification,
    }),
    { review: 0, clarification: 0 },
  );
  const last = items.at(-1);
  const next =
    last && (candidates.length > pageSize || pages.some((page) => page.next))
      ? { occurredAt: last.occurredAt, artifactId: last.artifactId }
      : null;
  return {
    items,
    counts,
    nextCursor: next ? Buffer.from(JSON.stringify(next)).toString("base64url") : null,
  };
}

export async function loadFactoryInboxCounts({
  supabase,
  workspaceId,
  factoryId,
}: {
  supabase: WorkspaceAccessContext["supabase"];
  workspaceId: string;
  factoryId?: string | null;
}): Promise<FactoryInboxCounts | null> {
  const { data, error } = await supabase.rpc("get_factory_inbox_counts", {
    p_workspace_id: workspaceId,
    ...(factoryId ? { p_factory_id: factoryId } : {}),
  });
  if (error) throw error;
  if (data === null) return null;
  const counts = factoryInboxCountsRpcSchema.parse(data);
  return { counts, total: counts.review + counts.clarification };
}

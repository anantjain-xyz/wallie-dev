import "server-only";

import { createHash } from "node:crypto";

import type { WorkspaceAccessContext } from "@/lib/workspaces/access";

export type BrowseFactory = { readonly id: string; readonly name: string };

export function browseFactoryScopeKey(factoryIds: readonly string[]) {
  return createHash("sha256")
    .update([...factoryIds].sort().join(","))
    .digest("base64url");
}

export async function readActiveBrowseFactories(
  supabase: WorkspaceAccessContext["supabase"],
  workspaceId: string,
  factoryId?: string | null,
): Promise<BrowseFactory[]> {
  const factories: BrowseFactory[] = [];
  const size = 250;
  for (let start = 0; ; start += size) {
    let query = supabase
      .from("factories")
      .select("id, name")
      .eq("workspace_id", workspaceId)
      .eq("status", "active");
    if (factoryId != null) query = query.eq("id", factoryId);
    const { data, error } = await query
      .order("is_default", { ascending: false })
      .order("name")
      .order("id")
      .range(start, start + size - 1);
    if (error) throw error;
    factories.push(...data);
    if (data.length < size) return factories;
  }
}

export async function readFactoryPages<T>(
  factoryIds: readonly string[],
  readPage: (factoryId: string) => PromiseLike<T>,
) {
  const pages: T[] = [];
  const concurrency = 8;
  for (let start = 0; start < factoryIds.length; start += concurrency) {
    pages.push(...(await Promise.all(factoryIds.slice(start, start + concurrency).map(readPage))));
  }
  return pages;
}

export function compareNewestBrowseKeys(
  leftAt: string,
  leftId: string,
  rightAt: string,
  rightId: string,
) {
  const micros = (timestamp: string) =>
    Number(/\.\d{3}(\d{1,3})/u.exec(timestamp)?.[1]?.padEnd(3, "0") ?? 0);
  return (
    Date.parse(rightAt) - Date.parse(leftAt) ||
    micros(rightAt) - micros(leftAt) ||
    (leftId < rightId ? 1 : leftId > rightId ? -1 : 0)
  );
}

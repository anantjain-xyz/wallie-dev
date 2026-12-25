import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";

import { untrustedPromptValue, type UntrustedPromptValue } from "./prompt-safety";

type RepositorySetupRow = Pick<
  Tables<"workspace_repository_profiles">,
  | "package_manager"
  | "install_command"
  | "build_command"
  | "test_command"
  | "env_key_suggestions"
  | "setup_notes"
>;

// The save route enforces the first two limits, but workspace managers can also
// write the row directly, so the prompt bounds every field again.
export const MAX_SETUP_COMMAND_CHARS = 500;
export const MAX_SETUP_NOTES_CHARS = 5_000;
export const MAX_SETUP_ENV_NAMES_CHARS = 4_000;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The setup a workspace saved for this session's own repository, as prompt data
 * for the agent, or undefined when nothing is saved. Each attempt reads the
 * current settings. Wallie never executes the commands.
 */
export async function loadRepositorySetup(
  admin: SupabaseClient<Database>,
  scope: { workspaceId: string; repositoryId: string },
): Promise<UntrustedPromptValue | undefined> {
  const { data, error } = await admin
    .from("workspace_repository_profiles")
    .select(
      "package_manager, install_command, build_command, test_command, env_key_suggestions, setup_notes",
    )
    .eq("workspace_id", scope.workspaceId)
    .eq("github_repository_id", scope.repositoryId)
    .maybeSingle();
  if (error) throw error;
  const body = data ? formatRepositorySetup(data) : "";
  return body ? untrustedPromptValue("repo.setupProfile", body) : undefined;
}

export function formatRepositorySetup(row: RepositorySetupRow): string {
  const notes = row.setup_notes.trim();
  return [
    ...setupLine("Package manager", row.package_manager),
    ...setupLine("Install command", row.install_command),
    ...setupLine("Build command", row.build_command),
    ...setupLine("Test command", row.test_command),
    ...environmentNames(row.env_key_suggestions),
    ...(notes
      ? [
          `Setup notes:\n${
            notes.length > MAX_SETUP_NOTES_CHARS
              ? `${notes.slice(0, MAX_SETUP_NOTES_CHARS).replace(/[\uD800-\uDBFF]$/, "")}\n[Notes shortened]`
              : notes
          }`,
        ]
      : []),
  ].join("\n");
}

function setupLine(label: string, value: string | null): string[] {
  const text = value?.trim();
  if (!text) return [];
  // Part of a command could do something else than the whole, so never cut one.
  return [
    `${label}: ${text.length > MAX_SETUP_COMMAND_CHARS ? `[Left out: longer than ${MAX_SETUP_COMMAND_CHARS} characters]` : text}`,
  ];
}

/**
 * Names only: an entry that is not a plain name, such as `KEY=value`, is dropped.
 * A direct write can also store NULL elements or nested arrays, which the
 * generated column type does not show.
 */
function environmentNames(values: readonly unknown[]): string[] {
  const names = [
    ...new Set(values.flatMap((value) => (typeof value === "string" ? [value.trim()] : []))),
  ].filter((name) => ENV_NAME.test(name));
  const listed: string[] = [];
  let length = 0;
  for (const name of names) {
    length += name.length + 2;
    if (length > MAX_SETUP_ENV_NAMES_CHARS) break;
    listed.push(name);
  }
  if (!names.length) return [];
  const more = names.length - listed.length;
  return [
    `Environment variable names: ${[...listed, ...(more ? [`[${more} more]`] : [])].join(", ")}`,
  ];
}

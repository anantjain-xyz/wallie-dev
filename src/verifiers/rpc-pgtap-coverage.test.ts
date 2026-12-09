import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));

/**
 * RPCs the application calls that no pgTAP file under supabase/tests names
 * yet. Remove a name once a test covers it; never add one.
 */
const untestedRpcs = new Set([
  "begin_codex_device_auth_flow",
  "begin_sandbox_connection_mutation",
  "claim_factory_actions_dispatch",
  "claim_factory_workflow_join_conflict_cleanup",
  "claim_visual_proof_purges",
  "complete_cursor_auth_flow",
  "complete_visual_proof_purges",
  "defer_factory_actions_dispatch",
  "get_factory_judge_profile",
  "is_factory_workflow_exact_review_active",
  "is_factory_workflow_join_attempt_active",
  "is_factory_workflow_repository_validation_active",
  "list_factory_actions_dispatches",
  "list_factory_monitoring_bindings",
  "load_workspace_onboarding_secret_previews",
  "mark_codex_auth_reconnect_required",
  "persist_codex_auth_json",
  "pin_factory_workflow_branch_repository_base",
  "prepare_factory_actions_delivery_command",
  "prepare_factory_delivery_command",
  "read_factory_delivery_command",
  "read_factory_workflow_join",
  "read_factory_workflow_repository_bundle",
  "read_factory_workflow_repository_delivery",
  "release_run_export",
  "reserve_factory_actions_observations",
  "set_active_sandbox_provider",
  "settle_factory_actions_dispatch",
  "settle_factory_actions_observation",
]);

function listFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

function calledRpcs(): Map<string, string> {
  const called = new Map<string, string>();
  const sources = [...listFiles(join(root, "src")), ...listFiles(join(root, "cloudflare"))].filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test(?:-d)?\.tsx?$/.test(file) &&
      !file.endsWith("database.types.ts"),
  );
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\.rpc(?:<[^>()]*>)?\(\s*["'`]([a-z0-9_]+)["'`]/g)) {
      const name = match[1] as string;
      if (!called.has(name)) called.set(name, relative(root, file));
    }
  }
  return called;
}

function pgTapText(): string {
  return listFiles(join(root, "supabase/tests"))
    .filter((file) => file.endsWith(".sql"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

describe("RPC pgTAP coverage", () => {
  const called = calledRpcs();
  const sql = pgTapText();
  const referenced = (name: string) => new RegExp(`\\b${name}\\b`).test(sql);

  it("finds the application's RPC calls", () => {
    expect(called.size).toBeGreaterThan(400);
  });

  it("references every newly called RPC from a pgTAP test", () => {
    const missing = [...called]
      .filter(([name]) => !untestedRpcs.has(name) && !referenced(name))
      .map(([name, file]) => `${name} (${file})`);
    expect(missing, "Add a supabase/tests/*.sql test that exercises these RPCs").toEqual([]);
  });

  it("keeps the untested allowlist current", () => {
    const stale = [...untestedRpcs].filter((name) => !called.has(name) || referenced(name));
    expect(stale, "Remove these names from untestedRpcs").toEqual([]);
  });
});

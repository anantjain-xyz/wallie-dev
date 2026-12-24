import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const read = (directory: string) =>
  readdirSync(join(root, directory))
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(root, directory, name), "utf8") }));
const suite = read("supabase/tests");

const quoted = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\$(\w*)\$[\s\S]*?\$\1\$/g;
/** Blanks comments, strings and dollar-quoted bodies, keeping every offset. */
const mask = (sql: string) => sql.replace(quoted, (text) => "_".repeat(text.length));

/** Splits at semicolons outside quotes. */
function statements(sql: string): string[] {
  const masked = mask(sql);
  const result: string[] = [];
  let start = 0;
  for (let end = masked.indexOf(";"); end >= 0; end = masked.indexOf(";", start)) {
    result.push(sql.slice(start, end));
    start = end + 1;
  }
  return [...result, sql.slice(start)];
}

/** Every statement, including those inside dollar-quoted bodies. */
function allStatements(sql: string): string[] {
  return statements(sql).flatMap((statement) => [
    statement,
    ...[...statement.matchAll(quoted)]
      .filter(([text]) => text.startsWith("$"))
      .flatMap(([text, tag]) =>
        allStatements(text.slice(tag.length + 2, text.length - tag.length - 2)),
      ),
  ]);
}

/** The arguments of every call whose name matches, wherever the call is nested. */
function calls(sql: string, name: string): { args: string[]; name: string }[] {
  const masked = mask(sql);
  return [...masked.matchAll(new RegExp(`(?<![\\w.])(${name})\\s*\\(`, "gi"))].map((match) => {
    const args: string[] = [];
    let depth = 0;
    let start = match.index + match[0].length;
    for (let at = start; at < masked.length; at++) {
      if (masked[at] === "(" || masked[at] === "[") depth++;
      else if (depth > 0 && (masked[at] === ")" || masked[at] === "]")) depth--;
      else if (depth === 0 && (masked[at] === "," || masked[at] === ")")) {
        args.push(sql.slice(start, at).trim());
        start = at + 1;
        if (masked[at] === ")") break;
      }
    }
    return { args, name: match[1].toLowerCase() };
  });
}

/** Function bodies by qualified name; a later definition replaces an earlier one. */
function functionBodies(sources: readonly string[], schema: string) {
  const bodies = new Map<string, string>();
  for (const sql of sources) {
    for (const statement of statements(sql)) {
      const name = new RegExp(
        `^\\s*create\\s+(?:or\\s+replace\\s+)?function\\s+"?(${schema})"?\\."?(\\w+)"?`,
        "i",
      ).exec(statement.replace(/^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))+/, ""));
      const body = [...statement.matchAll(quoted)].findLast(([text]) => text.startsWith("$"));
      if (name && body) bodies.set(`${name[1]}.${name[2]}`.toLowerCase(), body[0]);
    }
  }
  return bodies;
}
const productFunctions = functionBodies(
  read("supabase/migrations").map(({ sql }) => sql),
  "public|internal",
);
const productCalls = (sql: string) =>
  [...sql.matchAll(/\b(?:public|internal)\.\w+(?=\s*\()/gi)]
    .map(([name]) => name.toLowerCase())
    .filter((name) => productFunctions.has(name));

describe("pgTAP suite", () => {
  // Fix: 786dae2b (#1224)
  it("deletes every session it created before a committed file rewinds the seeded session counter", () => {
    const rewinding = suite.filter(({ sql }) => {
      const list = statements(sql).map((statement) => mask(statement).trim());
      const rewind = list.findIndex((statement) =>
        /^_*\s*update internal\.workspace_issue_counters set last_issue_number = \(select last_issue_number/i.test(
          statement.replace(/\s+/g, " "),
        ),
      );
      return rewind >= 0 && list.slice(rewind).some((statement) => /^commit$/i.test(statement));
    });
    expect(rewinding.length).toBeGreaterThan(1);
    // Any other write of the counter in a committing file must follow the highest session number.
    const unclassified = suite.flatMap(({ name, sql }) => {
      if (!statements(sql).some((statement) => /^commit$/i.test(mask(statement).trim()))) return [];
      if (rewinding.some((file) => file.name === name)) return [];
      return allStatements(sql).filter(
        (statement) =>
          /\b(?:update|insert\s+into|delete\s+from)\s+internal\.workspace_issue_counters\b/i.test(
            mask(statement),
          ) && !/\bmax\((?:session\.)?number\)/i.test(mask(statement)),
      );
    });
    expect(unclassified).toEqual([]);
    // Holds the result of replaying the request behind original_creation.
    const replays = new Set(["session_creation_idempotency.sql replayed_creation"]);
    for (const { name, sql } of rewinding) {
      const list = statements(sql);
      const deletes = list.filter((text) =>
        /^\s*delete from public\.sessions\b/i.test(uncommented(text)),
      );
      const created = list.flatMap((statement) => {
        const table = /^\s*create temp table (\w+)/i.exec(uncommented(statement));
        if (!table) return [];
        const createsSessions = /public\.create_session\w*\s*\(/i.test(mask(statement));
        const receivesSessions = /\(\s*session_id uuid\b/i.test(mask(statement));
        if (replays.has(`${name} ${table[1]}`)) return [];
        return createsSessions || receivesSessions ? [table[1]] : [];
      });
      expect(created.length, name).toBeGreaterThan(0);
      // A session created without recording its id could not be deleted by it.
      const unrecorded = list.filter(
        (statement) =>
          /public\.create_session\w*\s*\(/i.test(mask(statement)) &&
          !/^\s*create temp table\b/i.test(uncommented(statement)),
      );
      expect(unrecorded, name).toEqual([]);
      for (const table of created) {
        expect(
          deletes.some((statement) =>
            new RegExp(`\\bselect session_id from ${table}\\b`).test(statement),
          ),
          `${name} rewinds the counter but keeps the sessions of ${table}`,
        ).toBe(true);
      }
    }
  });

  // Fix: 1643f1be (#1025)
  it("never reads a table in the same assertion or JSON value as a product RPC call that writes it, outside two named places", () => {
    const exceptions = new Set([
      // Reads last_message_sequence; mark_bot_read writes only the read marker.
      "bot_session_events.sql public.mark_bot_read public.bots",
      // pinned_fingerprint_refused() has the defect this rule describes.
      "benchmark_model_identity_policy.sql public.finish_factory_benchmark_inference_request internal.factory_benchmark_inference_requests 'untouched'",
    ]);
    const written = (rpc: string) =>
      new Set(
        [
          ...productFunctions
            .get(rpc)!
            .matchAll(
              /\b(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?((?:"?\w+"?\.)"?\w+"?)/gi,
            ),
        ].map(([, table]) => table.replaceAll('"', "").toLowerCase()),
      );
    let checked = 0;
    const violations = new Set<string>();
    for (const { name, sql } of suite) {
      for (const statement of allStatements(sql)) {
        for (const { args } of calls(
          statement,
          "jsonb_build_(?:object|array)|is|isnt|ok|is_deeply",
        )) {
          for (const [index, argument] of args.entries()) {
            for (const rpc of productCalls(mask(argument))) {
              checked++;
              for (const table of written(rpc)) {
                const readsTable = new RegExp(
                  `\\b(?:from|join)\\s+${table.replace(".", "\\.")}\\b(?!\\s*\\()`,
                  "i",
                );
                args.forEach((sibling, at) => {
                  if (at === index || !readsTable.test(mask(sibling))) return;
                  const site = `${name} ${rpc} ${table}`;
                  const key = args[at - 1];
                  if (!exceptions.has(site) && !exceptions.has(`${site} ${key}`))
                    violations.add(`${site} ${key}`);
                });
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect([...violations]).toEqual([]);
  });

  // Fix: ac2dabca (#1020)
  it("takes the expected arm of every canary-stage assertion in stage_routing_admission.sql from the recorded arm or bucket", () => {
    const { sql } = suite.find(({ name }) => name === "stage_routing_admission.sql")!;
    const assertions = statements(sql).filter(
      (statement) =>
        /^\s*select (?:is|isnt|ok|matches)\s*\(/i.test(uncommented(statement)) &&
        // Stage 901 is the canary stage; the label names a session under a canary.
        /pg_temp\.\w+\((?:'canary-[^']*'|label), 901\)/.test(statement),
    );
    expect(assertions.length).toBeGreaterThan(3);
    for (const statement of assertions) {
      expect(statement).toMatch(
        /\bcase\s+when\s+\(pg_temp\.decision\([^)]*\)\)\.canary_(?:arm|bucket)\b/,
      );
    }
  });

  // Fix: ac2dabca (#1020)
  it("names the arm of every parity comparison stage_routing_admission.sql makes while a canary is active", () => {
    const { sql } = suite.find(({ name }) => name === "stage_routing_admission.sql")!;
    let canary = false;
    let compared = 0;
    for (const statement of statements(sql).map((text) => uncommented(text).trim())) {
      if (/^select pg_temp\.(?:review|activate)\(/.test(statement)) canary = false;
      if (/^select pg_temp\.canary\(/.test(statement)) canary = true;
      if (!canary || !/^select pg_temp\.parity\(/.test(statement)) continue;
      compared++;
      expect(calls(statement, "pg_temp\\.parity")[0].args.at(-1)).toMatch(
        /^(?:p_arm\s*=>\s*)?'(?:candidate|baseline)'$/,
      );
    }
    expect(compared).toBeGreaterThan(1);
  });

  // Fix: 3a1fa312 (#1011)
  it("gives the expected message in throws_ok when the called RPC raises that SQLSTATE from several checks, beyond the frozen per-file counts", () => {
    const messages = (body: string, code: string) =>
      new Set(
        statements(body.replace(/^\$\w*\$|\$\w*\$$/g, ""))
          .filter(
            (statement) => /\braise\b/i.test(mask(statement)) && statement.includes(`'${code}'`),
          )
          .map((statement) => statement.slice(statement.search(/\braise\b/i)).replace(/\s+/g, " ")),
      ).size;
    const counts: Record<string, number> = {};
    let specific = 0;
    for (const { name, sql } of suite) {
      const helpers = functionBodies([sql], "pg_temp");
      for (const { args } of calls(sql, "(?:extensions\\.)?throws_ok")) {
        const [query, code, message] = args;
        const sqlstate = /^'([0-9A-Z]{5})'$/.exec(code ?? "")?.[1];
        if (!sqlstate) continue;
        const reached = [
          query,
          ...[...query.matchAll(/pg_temp\.\w+/g)].map(([helper]) => helpers.get(helper) ?? ""),
        ].flatMap(productCalls);
        const ambiguous = reached.some((rpc) => messages(productFunctions.get(rpc)!, sqlstate) > 1);
        if (!ambiguous) continue;
        if (/^null(?:::\w+)?$/i.test(message ?? "null")) counts[name] = (counts[name] ?? 0) + 1;
        else specific++;
      }
    }
    expect(specific).toBeGreaterThan(100);
    const added = Object.entries(counts).filter(
      ([name, count]) => count > (frozenUnspecificErrors[name] ?? 0),
    );
    expect(added).toEqual([]);
  });
});

/** Drops leading comments, so a statement starts with its keyword. */
function uncommented(statement: string) {
  return statement.replace(/^(?:\s*--[^\n]*\n)+/, "");
}

// Assertions written before this rule. Only lower these counts.
const frozenUnspecificErrors: Record<string, number> = {
  "bot_action_cards.sql": 2,
  "bot_management.sql": 5,
  "bot_memory.sql": 2,
  "bot_model.sql": 4,
  "bot_settings.sql": 5,
  "bot_spend.sql": 7,
  "bot_text_cards.sql": 2,
  "bot_thread_summary.sql": 3,
  "connector_installation_shared_linear.sql": 2,
  "connector_installation_shared_slack.sql": 1,
  "connector_installation_shared_workspaces.sql": 5,
  "default_pipeline_repair.sql": 4,
  "factory_benchmark_comparisons.sql": 7,
  "factory_benchmark_frontier.sql": 6,
  "factory_benchmark_live_trials.sql": 5,
  "factory_benchmark_replay_policy.sql": 2,
  "factory_benchmark_run_capture.sql": 4,
  "factory_benchmark_schedules.sql": 3,
  "factory_benchmark_trials.sql": 3,
  "factory_benchmarks.sql": 2,
  "factory_browser_recordings.sql": 3,
  "factory_connector_actor_identities.sql": 18,
  "factory_connector_installations.sql": 13,
  "factory_context_sources.test.sql": 5,
  "factory_definition_activation.sql": 5,
  "factory_diagnoses.sql": 2,
  "factory_github_connector_conversations.sql": 2,
  "factory_improvement_outcomes.sql": 1,
  "factory_improvement_proposals.sql": 12,
  "factory_improvement_publication.sql": 5,
  "factory_improvement_review_workbench.sql": 4,
  "factory_linear_automation_spans.sql": 2,
  "factory_linear_connector_linked_outcomes.sql": 4,
  "factory_linear_issue_discovery.sql": 5,
  "factory_linear_stage_routing.sql": 2,
  "factory_machine_session_creation.sql": 1,
  "factory_mcp_manifests.sql": 9,
  "factory_memory_revisions.sql": 2,
  "factory_oauth_clients.sql": 8,
  "factory_revert_outcomes.sql": 6,
  "factory_scorer_sampling.sql": 10,
  "factory_secret_bindings.sql": 12,
  "factory_serial_setup.sql": 2,
  "factory_slack_connector_events.sql": 1,
  "factory_slack_connector_installations.sql": 5,
  "factory_stage_runtime_overrides.sql": 1,
  "factory_workflow_triage_scope.sql": 1,
  "pinned_factory_stage_transitions.sql": 1,
  "workspace_bot_model.sql": 3,
};

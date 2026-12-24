import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AGENT_MODEL_RECOMMENDATIONS } from "@/lib/agent-config/model-recommendations";
import { trustedPromptValue, verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";

import { createOpenAiReadOnlyInference } from "./foreman-openai";
import { FOREMAN_MODELS, foremanProfileBlocker, isForemanModel } from "./foreman-provider-route";

const migrations = join(process.cwd(), "supabase/migrations");

/** The rows migrations leave in a foreman model table, or an error for a write it cannot replay. */
function replayModels(table: string, columns: string) {
  const rows = new Set<string>();
  const writes = new RegExp(
    String.raw`\b(?:insert\s+into|update|delete\s+from|truncate(?:\s+table)?|merge\s+into|copy|drop\s+table(?:\s+if\s+exists)?)\s+(?:only\s+)?"?internal"?\."?${table}"?(?![\w])[^;]*;`,
    "gi",
  );
  for (const file of readdirSync(migrations).sort()) {
    const sql = readFileSync(join(migrations, file), "utf8");
    if (!sql.includes(table)) continue;
    for (const [statement] of sql.replace(/--.*$/gm, "").matchAll(writes)) {
      const text = statement.replace(/\s+/g, " ");
      const insert = new RegExp(
        `^insert into internal\\.${table} \\(${columns}\\) values (.*?)(?: on conflict .*do nothing)?;$`,
        "i",
      ).exec(text);
      const removed = /^delete from \S+ where agent_provider = '([^']*)';$/i.exec(text);
      const tuples = insert?.[1]?.match(/\('[^']*'(?:, ?'[^']*')*\)/g);
      if (tuples && tuples.join(",") === insert?.[1]?.replace(/\), \(/g, "),(")) {
        for (const tuple of tuples)
          rows.add([...tuple.matchAll(/'([^']*)'/g)].map(([, value]) => value).join(":"));
      } else if (removed) {
        for (const row of rows) if (row.startsWith(`${removed[1]}:`)) rows.delete(row);
      } else {
        throw new Error(`${file} writes ${table} in a way this test cannot replay: ${text}`);
      }
    }
  }
  return rows;
}

/** Whether the OpenAI transport has a rate for the model, that is, whether it sends a paid call. */
async function hasRate(model: string) {
  let paidCalls = 0;
  const infer = createOpenAiReadOnlyInference({
    permit: {
      model,
      encryptedCredential: "synthetic-ciphertext",
      reservedTokens: 6000,
      reservedCostUsd: 1,
      deadlineAt: "2099-01-01T00:00:00.000Z",
      maxInputBytes: 49_152,
      maxOutputTokens: 1024,
    },
    decrypt: () => "sk-proj-foreman_minted_key_fixture_only",
    fetcher: async (url) => {
      if (String(url).endsWith("/input_tokens"))
        return Response.json({ object: "response.input_tokens", input_tokens: 400 });
      paidCalls += 1;
      return Response.json({});
    },
  });
  const content = verifyPromptBoundary(trustedPromptValue("wallie.foremanInstructions", "Route."));
  await infer({
    messages: [
      { role: "system", content },
      { role: "user", content },
    ],
    maxOutputTokens: 1024,
    signal: new AbortController().signal,
  });
  return paidCalls === 1;
}

describe("foreman model invariants", () => {
  // Fix: 7942ae52 (#1279)
  it("runs the recommended model of every provider the foreman supports, and lists the same Codex models in TypeScript, the rate table and the database", async () => {
    const registry = replayModels("factory_workflow_foreman_models", "agent_provider, model");
    const denied = replayModels("factory_workflow_foreman_model_denylist", "model, reason");
    const supported = Object.entries(AGENT_MODEL_RECOMMENDATIONS).filter(
      ([provider]) =>
        foremanProfileBlocker({ provider, model: "" }) !==
        "agent provider not supported by the foreman",
    );
    expect(supported.map(([provider]) => provider)).toContain("codex");

    for (const [provider, { id: model }] of supported) {
      expect({ provider, model, accepted: isForemanModel(provider, model) }).toEqual({
        provider,
        model,
        accepted: true,
      });
      expect([...denied].filter((row) => row.startsWith(`${model}:`))).toEqual([]);
    }

    const codex = new Set<string>([
      ...FOREMAN_MODELS.codex,
      ...[...registry].map((row) => row.replace(/^codex:/, "")),
      AGENT_MODEL_RECOMMENDATIONS.codex.id,
    ]);
    for (const model of codex) {
      expect({
        model,
        listed: isForemanModel("codex", model),
        rated: await hasRate(model),
        registered: registry.has(`codex:${model}`),
      }).toEqual({ model, listed: true, rated: true, registered: true });
    }
    expect(await hasRate("gpt-unlisted")).toBe(false);
  });
});

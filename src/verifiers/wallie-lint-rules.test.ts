import { RuleTester, type Rule } from "eslint";
import nextTs from "eslint-config-next/typescript";
import { describe, it } from "vitest";

import wallieDisciplinePlugin from "../../eslint-rules/wallie-discipline.mjs";
import wallieSupabasePlugin from "../../eslint-rules/wallie-supabase.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const parser = nextTs.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;
if (!parser) throw new Error("eslint-config-next/typescript no longer provides a parser.");

const ruleTester = new RuleTester({ languageOptions: { parser } });

function rule(plugin: typeof wallieSupabasePlugin, name: string): Rule.RuleModule {
  const found = plugin.rules?.[name];
  if (!found) throw new Error(`Missing rule ${name}`);
  return found as Rule.RuleModule;
}

const declarations =
  'import type { SupabaseClient } from "@supabase/supabase-js";\n' +
  "declare const client: SupabaseClient;\n";

ruleTester.run(
  "wallie-supabase/no-ignored-query-error",
  rule(wallieSupabasePlugin, "no-ignored-query-error"),
  {
    valid: [
      `${declarations}async function f() { const { data, error } = await client.from("t").select("id"); if (error) throw error; return data; }`,
      `${declarations}async function f() { const { error: insertError } = await client.from("t").insert({}); return insertError; }`,
      `${declarations}async function f() { const result = await client.rpc("x"); return result; }`,
      `${declarations}async function f() { return client.from("t").select("id"); }`,
      `${declarations}async function f() { await client.from("t").update({}).eq("id", 1).throwOnError(); }`,
      `${declarations}async function f() { const { data } = await client.rpc("x").throwOnError(); return data; }`,
      `${declarations}async function f() { await Promise.all([client.from("t").insert({}).throwOnError()]); }`,
      `${declarations}function f(ok: () => void, fail: (e: unknown) => void) { client.rpc("x").throwOnError().then(ok, fail); }`,
      `${declarations}function f(fail: (e: unknown) => void) { void client.from("t").insert({}).throwOnError().catch(fail); }`,
      `${declarations}async function f(log: (e: unknown) => void) { await client.from("t").insert({}).throwOnError().catch(log); }`,
      `${declarations}async function f(log: (e: unknown) => void) { const { error } = await client.rpc("x").catch(log); return error; }`,
      `${declarations}function f(log: (e: unknown) => void) {\n  // best-effort: telemetry write\n  void client.from("t").insert({}).catch(log);\n}`,
      `${declarations}async function f() {\n  // best-effort: cleanup after an error that is reported anyway\n  await client.storage.from("b").remove(["p"]);\n}`,
      `${declarations}async function f() { const [{ data: a, error }] = await Promise.all([client.from("t").select("id")]); return { a, error }; }`,
      `${declarations}async function f() { return (await client.rpc("x")).error; }`,
      `${declarations}async function f() { await client.from("t").select("id").then(({ data }) => data); }`,
      "async function f(rows: number[]) { return Array.from(rows).map(String); }",
      'async function f() { const { data } = await Buffer.from("x").toString(); return data; }',
    ],
    invalid: [
      {
        code: `${declarations}async function f() { await client.from("t").update({}).eq("id", 1); }`,
        errors: [{ messageId: "discarded" }],
      },
      {
        code: `${declarations}async function f() { await client.rpc("x"); }`,
        errors: [{ messageId: "discarded" }],
      },
      {
        code: `${declarations}async function f() {\n  // removes the object\n  await client.storage.from("b").remove(["p"]);\n}`,
        errors: [{ messageId: "discarded" }],
      },
      {
        code: `${declarations}async function f() { const { data } = await client.from("t").select("id").maybeSingle(); return data; }`,
        errors: [{ messageId: "unchecked" }],
      },
      {
        code: `${declarations}async function f() { let data; ({ data } = await client.rpc("x")); return data; }`,
        errors: [{ messageId: "unchecked" }],
      },
      {
        code: `${declarations}async function f() { return (await client.from("t").select("id")).data; }`,
        errors: [{ messageId: "unchecked" }],
      },
      {
        code: `${declarations}async function f() { const [{ data: a }, b] = await Promise.all([client.from("t").select("id"), client.rpc("x")]); return { a, b }; }`,
        errors: [{ messageId: "unchecked" }],
      },
      {
        code: `${declarations}async function f() { await Promise.all([client.from("t").delete().eq("id", 1)]); }`,
        errors: [{ messageId: "discarded" }],
      },
      {
        code: `${declarations}function f() { client.from("t").insert({}); }`,
        errors: [{ messageId: "notAwaited" }],
      },
      {
        code: `${declarations}async function f(log: (e: unknown) => void) { await client.from("t").update({}).eq("id", 1).catch(log); }`,
        errors: [{ messageId: "discarded" }],
      },
      {
        code: `${declarations}async function f() { const { data } = await client.rpc("x").finally(() => {}); return data; }`,
        errors: [{ messageId: "unchecked" }],
      },
      {
        code: `${declarations}function f(log: (e: unknown) => void) { void client.from("t").insert({}).catch(log); }`,
        errors: [{ messageId: "discarded" }],
      },
      {
        code: `${declarations}function f() { client.from("t").insert({}).throwOnError(); }`,
        errors: [{ messageId: "notAwaited" }],
      },
      {
        code: `${declarations}function f() { void client.rpc("x").throwOnError(); }`,
        errors: [{ messageId: "notAwaited" }],
      },
      {
        code: `${declarations}function f() { void client.rpc("x"); }`,
        errors: [{ messageId: "notAwaited" }],
      },
    ],
  },
);

ruleTester.run(
  "wallie-discipline/no-direct-env-access",
  rule(wallieDisciplinePlugin, "no-direct-env-access"),
  {
    valid: [
      'export const development = process.env.NODE_ENV === "development";',
      "export const env = parseServerEnv(process.env);",
      "export const child = { env: process.env };",
      "export const copy = { ...process.env };",
      "export function f(input = process.env) { return input === process.env; }",
    ],
    invalid: [
      {
        code: "export const value = process.env.WALLIE_SETTING;",
        errors: [{ messageId: "read", data: { key: "WALLIE_SETTING" } }],
      },
      {
        code: 'export const value = process.env["WALLIE_SETTING"];',
        errors: [{ messageId: "read" }],
      },
      {
        code: "export const read = (key: string) => process.env[key];",
        errors: [{ messageId: "read", data: { key: "[dynamic]" } }],
      },
      {
        code: "const { WALLIE_SETTING } = process.env;",
        errors: [{ messageId: "read", data: { key: "*" } }],
      },
      {
        code: "const input = process.env;",
        errors: [{ messageId: "read", data: { key: "*" } }],
      },
    ],
  },
);

ruleTester.run(
  "wallie-discipline/intentional-bare-catch",
  rule(wallieDisciplinePlugin, "intentional-bare-catch"),
  {
    valid: [
      "try { f(); } catch (error) { log(error); }",
      "try { f(); } catch {\n  // intentional: a missing file means there is nothing to clean up\n}",
      "try { f(); } catch {\n  /* intentional: the probe is optional */ return null;\n}",
    ],
    invalid: [
      { code: "try { f(); } catch {}", errors: [{ messageId: "unexplained" }] },
      {
        code: "try { f(); } catch {\n  // ignore\n  return null;\n}",
        errors: [{ messageId: "unexplained" }],
      },
    ],
  },
);

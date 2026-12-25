import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const RULE = "wallie-supabase/no-unbound-client-methods";
const buffer = fileURLToPath(
  new URL("../../test/eslint-fixtures/virtual-supabase-rpc-forms.ts", import.meta.url),
);

/** Every place JavaScript takes a pattern, around a pattern that reads one `Client` value. */
const FORMS: Record<string, (pattern: string) => string> = {
  "array element": (p) => `{ const [${p}] = clients; void rpc; }`,
  "arrow parameter": (p) => `export const arrow = (${p}: Client) => rpc;`,
  "assignment expression": (p) => `{ let rpc; (${p} = client); void rpc; }`,
  "awaited declaration": (p) =>
    `export async function later() { const ${p} = await promise; void rpc; }`,
  "callback parameter": (p) => `clients.forEach((${p}) => void rpc);`,
  "const declaration": (p) => `{ const ${p} = client; void rpc; }`,
  "declaration with a type assertion": (p) => `{ const ${p} = unknown as Client; void rpc; }`,
  "defaulted parameter": (p) => `export function defaulted(${p}: Client = client) { return rpc; }`,
  "for loop initializer": (p) => `for (let ${p} = client; ; ) { void rpc; break; }`,
  "for-await loop assignment": (p) =>
    `export async function reused() { let rpc; for await (${p} of clients) void rpc; }`,
  "for-await loop": (p) =>
    `export async function stream() { for await (const ${p} of clients) void rpc; }`,
  "for-of loop": (p) => `for (const ${p} of clients) void rpc;`,
  "for-of loop assignment": (p) => `{ let rpc; for (${p} of clients) void rpc; }`,
  "for-of loop over entries": (p) => `for (const [, ${p}] of clients.entries()) void rpc;`,
  "function parameter": (p) => `export function parameter(${p}: Client) { return rpc; }`,
  "nested in an object": (p) => `{ const { inner: ${p} } = { inner: client }; void rpc; }`,
  "rest parameter": (p) => `export function rest(...[${p}]: Client[]) { return rpc; }`,
};
const KEYS = ["{ rpc }", "{ rpc: rpc }", '{ "rpc": rpc }', '{ ["rpc"]: rpc }', "{ from, rpc }"];

const CASES = Object.entries(FORMS).flatMap(([form, write]) =>
  KEYS.map((key) => ({ code: `{ let from; void from; } ${write(key)}`, name: `${form}: ${key}` })),
);

describe("no-unbound-client-methods", () => {
  // Fix: 54a0e99c (#1062)
  it("taking rpc off a Supabase client by an identifier, quoted or computed key is reported in every parameter, declaration, assignment expression and loop, and never for another object", async () => {
    const eslint = new ESLint({
      cwd: process.cwd(),
      ignore: false,
      ruleFilter: ({ ruleId }) => ruleId === RULE,
    });
    const reportedFor = async (type: string) => {
      const header = [
        'import type { SupabaseClient } from "@supabase/supabase-js";',
        "type Other = { from: string; rpc: () => number };",
        `type Client = ${type};`,
        "declare const client: Client; declare const clients: Client[];",
        "declare const promise: Promise<Client>; declare const unknown: unknown;",
      ];
      const source = [...header, ...CASES.map(({ code }) => code), ""].join("\n");
      const [result] = await eslint.lintText(source, { filePath: buffer });
      expect(result!.fatalErrorCount, JSON.stringify(result!.messages[0])).toBe(0);
      const lines = new Set(result!.messages.map(({ line }) => line));
      return CASES.filter((_, index) => lines.has(index + header.length + 1)).map((c) => c.name);
    };
    const reported = await reportedFor("SupabaseClient");
    expect(CASES.map(({ name }) => name).filter((name) => !reported.includes(name))).toEqual([]);
    expect(await reportedFor("Other")).toEqual([]);
  }, 30_000);
});

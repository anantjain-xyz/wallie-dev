import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = join(process.cwd(), "supabase/migrations");

/** Functions and operator classes each extension installs (gen_random_uuid is also core). */
const extensionObjects: Record<string, { functions: string[]; operatorClasses: string[] }> = {
  pg_trgm: {
    functions: (
      "set_limit show_limit show_trgm similarity similarity_dist similarity_op word_similarity " +
      "word_similarity_op word_similarity_dist_op strict_word_similarity strict_word_similarity_op"
    ).split(" "),
    operatorClasses: ["gin_trgm_ops", "gist_trgm_ops"],
  },
  pgcrypto: {
    functions: (
      "armor crypt dearmor decrypt decrypt_iv digest encrypt encrypt_iv gen_random_bytes gen_salt " +
      "hmac pgp_armor_headers pgp_key_id pgp_pub_decrypt pgp_pub_decrypt_bytea pgp_pub_encrypt " +
      "pgp_pub_encrypt_bytea pgp_sym_decrypt pgp_sym_decrypt_bytea pgp_sym_encrypt pgp_sym_encrypt_bytea"
    ).split(" "),
    operatorClasses: [],
  },
};

/** Blank out comments and string literals, keeping offsets and line numbers. */
const maskText = (sql: string) =>
  sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, (text) => text.replace(/[^\n]/g, " "));

const migrations = readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => ({ file, sql: maskText(readFileSync(join(migrationsDir, file), "utf8")) }));

const installedSchemas = new Map(
  migrations.flatMap(({ sql }) =>
    [
      ...sql.matchAll(
        /create\s+extension\s+(?:if\s+not\s+exists\s+)?"?([\w-]+)"?(?:\s+with)?(?:\s+schema\s+"?(\w+)"?)?/gi,
      ),
    ].map((match) => [match[1]!.toLowerCase(), match[2]?.toLowerCase() ?? null] as const),
  ),
);

/** Every reference to an object of `extension`, with the schema it is written with. */
function findReferences(extension: string) {
  const { functions, operatorClasses } = extensionObjects[extension]!;
  const names = [
    `(?:${functions.join("|")})(?="?\\s*\\()`,
    ...operatorClasses.map((name) => `${name}\\b`),
  ].join("|");
  const pattern = new RegExp(`(?<![\\w$"])(?:"?(\\w+)"?\\s*\\.\\s*)?"?(${names})`, "gi");
  return migrations.flatMap(({ file, sql }) =>
    [...sql.matchAll(pattern)]
      // `from f(...) digest(value)` names a table alias; a call never follows ")".
      .filter((match) => match[1] || !/\)\s*$/.test(sql.slice(0, match.index).slice(-200)))
      .map((match) => ({
        at: `${file}:${sql.slice(0, match.index).split("\n").length}`,
        name: match[2]!,
        schema: match[1]?.toLowerCase() ?? null,
      })),
  );
}

describe("migration references to extension objects", () => {
  it("knows the objects of every extension a migration creates", () => {
    expect([...installedSchemas.keys()].filter((name) => !(name in extensionObjects))).toEqual([]);
  });

  // Fix: aef8031c
  it("writes every extension function and operator class with the schema the extension is installed in", () => {
    let references = 0;
    const unqualified: string[] = [];
    for (const [extension, schema] of installedSchemas) {
      for (const reference of findReferences(extension)) {
        references += 1;
        if (reference.schema !== schema)
          unqualified.push(
            `${reference.at} ${reference.schema ?? "(none)"}.${reference.name}, expected ${schema}`,
          );
      }
    }
    expect(references).toBeGreaterThan(0);
    expect(unqualified).toEqual([]);
  });
});

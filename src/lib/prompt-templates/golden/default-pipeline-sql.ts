import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Test support: reads the default stage prompts and operating rules from the
 * latest migration that defines them, so prompt goldens track what new
 * workspaces actually receive. The pgTAP digest check in
 * `supabase/tests/default_pipeline.sql` pins the database functions to the
 * same text, which also proves this evaluator reads the SQL correctly.
 *
 * Only the shape those functions use is supported: `values` rows (or one
 * `select` expression) made of integers and `||`-joined string literals. Any
 * other syntax throws, so a migration that changes the shape fails loudly.
 */

const migrationsDir = fileURLToPath(new URL("../../../../supabase/migrations", import.meta.url));

export type DefaultPipelineStage = {
  position: number;
  slug: string;
  name: string;
  description: string;
  promptTemplateMd: string;
};

export type DefaultPipelinePrompts = {
  stages: DefaultPipelineStage[];
  operatingRulesMd: string;
  /** Migration files the definitions were read from, for failure messages. */
  sources: { stages: string; operatingRules: string };
};

export function loadDefaultPipelinePrompts(): DefaultPipelinePrompts {
  const stages = latestFunctionBody("internal.default_pipeline_stages");
  const rules = latestFunctionBody("internal.default_pipeline_operating_rules");
  return {
    stages: parseStageRows(stages.body, stages.file),
    operatingRulesMd: parseSelectExpression(rules.body, rules.file),
    sources: { stages: stages.file, operatingRules: rules.file },
  };
}

// Matches the pg_dump baseline (`CREATE FUNCTION name() ... AS $$`, or `$_$`
// when the body contains `$$`) and hand-written later migrations
// (`create or replace function name() ... as $$`).
function latestFunctionBody(name: string): { file: string; body: string } {
  const header = new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?function\\s+${name.replace(".", "\\.")}\\s*\\(\\s*\\)`,
    "gi",
  );
  let latest: { file: string; body: string } | undefined;
  for (const file of readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    for (const match of sql.matchAll(header)) {
      const quote = /\bas\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(match.index));
      const start = quote ? match.index + quote.index + quote[0].length : -1;
      const end = quote ? sql.indexOf(quote[1], start) : -1;
      if (start < 0 || end < 0) throw new Error(`${file}: ${name} has no dollar-quoted body.`);
      latest = { file, body: sql.slice(start, end) };
    }
  }
  if (!latest) throw new Error(`No migration defines ${name}().`);
  return latest;
}

type Token =
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "word"; value: string }
  | { kind: "punct"; value: "(" | ")" | "," | ";" | "||" };

function tokenize(sql: string, file: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const fail = (message: string): never => {
    throw new Error(`${file}: ${message} at offset ${index} of the default prompt function.`);
  };
  while (index < sql.length) {
    const char = sql[index]!;
    if (/\s/.test(char)) {
      index += 1;
    } else if (sql.startsWith("--", index)) {
      const newline = sql.indexOf("\n", index);
      index = newline < 0 ? sql.length : newline + 1;
    } else if (sql.startsWith("||", index)) {
      tokens.push({ kind: "punct", value: "||" });
      index += 2;
    } else if (char === "(" || char === ")" || char === "," || char === ";") {
      tokens.push({ kind: "punct", value: char });
      index += 1;
    } else if ((char === "E" || char === "e") && sql[index + 1] === "'") {
      index += 2;
      let value = "";
      for (;;) {
        const next = sql[index];
        if (next === undefined) fail("unterminated E'' string");
        if (next === "'" && sql[index + 1] === "'") {
          value += "'";
          index += 2;
        } else if (next === "'") {
          index += 1;
          break;
        } else if (next === "\\") {
          const escaped = sql[index + 1];
          const map: Record<string, string> = { n: "\n", t: "\t", "\\": "\\", "'": "'" };
          if (escaped === undefined || !(escaped in map)) fail(`unsupported escape \\${escaped}`);
          value += map[escaped!];
          index += 2;
        } else {
          value += next;
          index += 1;
        }
      }
      tokens.push({ kind: "string", value });
    } else if (char === "'") {
      index += 1;
      let value = "";
      for (;;) {
        const next = sql[index];
        if (next === undefined) fail("unterminated string");
        if (next === "'" && sql[index + 1] === "'") {
          value += "'";
          index += 2;
        } else if (next === "'") {
          index += 1;
          break;
        } else {
          value += next;
          index += 1;
        }
      }
      tokens.push({ kind: "string", value });
    } else if (/[0-9]/.test(char)) {
      const digits = /^[0-9]+/.exec(sql.slice(index))![0];
      tokens.push({ kind: "number", value: Number(digits) });
      index += digits.length;
    } else if (/[a-z]/i.test(char)) {
      const word = /^[a-z_]+/i.exec(sql.slice(index))![0];
      tokens.push({ kind: "word", value: word.toLowerCase() });
      index += word.length;
    } else {
      fail(`unsupported character ${JSON.stringify(char)}`);
    }
  }
  return tokens;
}

class Cursor {
  private index = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly file: string,
  ) {}

  peek(): Token | undefined {
    return this.tokens[this.index];
  }

  fail(message: string): never {
    throw new Error(`${this.file}: ${message} in the default prompt function.`);
  }

  expectPunct(value: string) {
    const token = this.tokens[this.index];
    if (token?.kind !== "punct" || token.value !== value) this.fail(`expected ${value}`);
    this.index += 1;
  }

  expectWord(value: string) {
    const token = this.tokens[this.index];
    if (token?.kind !== "word" || token.value !== value) this.fail(`expected ${value}`);
    this.index += 1;
  }

  acceptPunct(value: string): boolean {
    const token = this.tokens[this.index];
    if (token?.kind === "punct" && token.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  number(): number {
    const token = this.tokens[this.index];
    if (token?.kind !== "number") this.fail("expected an integer");
    this.index += 1;
    return token.value;
  }

  /** A string literal, or several joined with `||`. */
  text(): string {
    let value = "";
    do {
      const token = this.tokens[this.index];
      if (token?.kind !== "string") this.fail("expected a string literal");
      value += token.value;
      this.index += 1;
    } while (this.acceptPunct("||"));
    return value;
  }

  end() {
    this.acceptPunct(";");
    if (this.index !== this.tokens.length) this.fail("unexpected trailing syntax");
  }
}

function parseStageRows(body: string, file: string): DefaultPipelineStage[] {
  const cursor = new Cursor(tokenize(body, file), file);
  cursor.expectWord("values");
  const stages: DefaultPipelineStage[] = [];
  do {
    cursor.expectPunct("(");
    const position = cursor.number();
    cursor.expectPunct(",");
    const slug = cursor.text();
    cursor.expectPunct(",");
    const name = cursor.text();
    cursor.expectPunct(",");
    const description = cursor.text();
    cursor.expectPunct(",");
    const promptTemplateMd = cursor.text();
    cursor.expectPunct(")");
    stages.push({ position, slug, name, description, promptTemplateMd });
  } while (cursor.acceptPunct(","));
  cursor.end();
  return stages;
}

function parseSelectExpression(body: string, file: string): string {
  const cursor = new Cursor(tokenize(body, file), file);
  cursor.expectWord("select");
  const value = cursor.text();
  cursor.end();
  return value;
}

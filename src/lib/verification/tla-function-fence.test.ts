import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  compareFence,
  describeFenceFailure,
  formatManifest,
  type FunctionDefinition,
  functionListPath,
  hashFunctionDefinition,
  manifestPath,
  normalizeFunctionSource,
  parseFunctionList,
  parseManifest,
} from "./tla-function-fence";

const definition: FunctionDefinition = {
  signature: "internal.clear_session_pending_review(uuid)",
  identityArguments: "p_session_id uuid",
  result: "void",
  language: "sql",
  securityDefiner: true,
  config: ['search_path=""'],
  volatility: "v",
  source: [
    "",
    "  update public.session_pr_sync set pending_review_artifact_id=null,",
    "    updated_at=clock_timestamp() where session_id=p_session_id",
    "    and status <> 'synced';",
    "",
  ].join("\n"),
  sqlBody: null,
};

const hashA = "a".repeat(64);
const hashB = "b".repeat(64);
const hashC = "c".repeat(64);

describe("normalizeFunctionSource", () => {
  it("ignores indentation, line endings, and spacing around punctuation", () => {
    const reformatted = [
      "update public.session_pr_sync",
      "\tset pending_review_artifact_id = null ,",
      "\t    updated_at = clock_timestamp ( )",
      "  where session_id = p_session_id\r",
      "    and status  <>  'synced' ;   ",
    ].join("\r\n");
    expect(normalizeFunctionSource(reformatted)).toBe(normalizeFunctionSource(definition.source));
    expect(normalizeFunctionSource(definition.source)).toBe(
      "update public.session_pr_sync set pending_review_artifact_id=null,updated_at=clock_timestamp()where session_id=p_session_id and status<>'synced';",
    );
  });

  it("keeps the space between two words", () => {
    expect(normalizeFunctionSource("is not null")).not.toBe(normalizeFunctionSource("is notnull"));
    expect(normalizeFunctionSource("select a from b")).toBe("select a from b");
  });

  it("keeps every token change", () => {
    const flipped = definition.source.replace("<> 'synced'", "= 'synced'");
    expect(normalizeFunctionSource(flipped)).not.toBe(normalizeFunctionSource(definition.source));
    expect(normalizeFunctionSource("a < b")).not.toBe(normalizeFunctionSource("a <= b"));
  });
});

describe("hashFunctionDefinition", () => {
  const baseline = hashFunctionDefinition(definition);

  it("is a SHA-256 hex digest that ignores whitespace-only changes", () => {
    expect(baseline).toMatch(/^[0-9a-f]{64}$/);
    expect(
      hashFunctionDefinition({
        ...definition,
        source: definition.source.replace(/\n/g, "\r\n").replace(/ {4}/g, "\t"),
      }),
    ).toBe(baseline);
  });

  it("changes when a guard in the body changes", () => {
    expect(
      hashFunctionDefinition({
        ...definition,
        source: definition.source.replace("<> 'synced'", "= 'synced'"),
      }),
    ).not.toBe(baseline);
  });

  it.each<[string, Partial<FunctionDefinition>]>([
    ["identity arguments", { identityArguments: "target_session_id uuid" }],
    ["return type", { result: "boolean" }],
    ["language", { language: "plpgsql" }],
    ["security definer", { securityDefiner: false }],
    ["configuration", { config: ["search_path=public, pg_temp"] }],
    ["missing configuration", { config: null }],
    ["volatility", { volatility: "s" }],
    ["SQL-standard body", { sqlBody: "BEGIN ATOMIC SELECT 1; END" }],
  ])("changes when the %s changes", (_label, change) => {
    expect(hashFunctionDefinition({ ...definition, ...change })).not.toBe(baseline);
  });

  it("does not depend on the signature, which is the manifest key", () => {
    expect(hashFunctionDefinition({ ...definition, signature: "internal.other(uuid)" })).toBe(
      baseline,
    );
  });
});

describe("parseFunctionList", () => {
  it("reads signatures and skips comments and blank lines", () => {
    expect(
      parseFunctionList(
        "# heading\n\npublic.claim_next_agent_job(integer)\r\n  internal.runtime_invariant_violations()  \n",
      ),
    ).toEqual(["public.claim_next_agent_job(integer)", "internal.runtime_invariant_violations()"]);
  });

  it("rejects unqualified names, duplicates, and an empty list", () => {
    expect(() => parseFunctionList("claim_next_agent_job(integer)")).toThrow(
      `${functionListPath}:1: "claim_next_agent_job(integer)" is not a schema.name(argtypes) signature.`,
    );
    expect(() => parseFunctionList("public.f()\npublic.f()")).toThrow(
      `${functionListPath}:2: public.f() is listed twice.`,
    );
    expect(() => parseFunctionList("# nothing\n")).toThrow("lists no functions");
  });

  it("parses the checked-in list", () => {
    const text = readFileSync(
      fileURLToPath(new URL(`../../../${functionListPath}`, import.meta.url)),
      "utf8",
    );
    const listed = parseFunctionList(text);
    expect(listed).toContain(
      "internal.start_session_job_attempt_before_release(uuid,integer,uuid,integer,text,text,text,text)",
    );
    expect(listed).toContain(
      "public.approve_session_stage(uuid,uuid,uuid,uuid,integer,uuid,text,text,text,bigint)",
    );
  });
});

describe("manifest", () => {
  const entries = [
    { signature: "public.f(integer)", hash: hashA },
    { signature: "internal.g()", hash: hashB },
  ];

  it("round-trips through formatManifest and parseManifest", () => {
    const text = formatManifest(entries);
    expect(text.endsWith(`${hashB}  internal.g()\n`)).toBe(true);
    expect(text.startsWith("# Generated by `pnpm check:tla-fence --write`")).toBe(true);
    expect(parseManifest(text)).toEqual(entries);
    expect(parseManifest(text.replace(/\n/g, "\r\n"))).toEqual(entries);
  });

  it("rejects malformed and duplicate lines", () => {
    expect(() => parseManifest(`${hashA} public.f(integer)`)).toThrow(
      `${manifestPath}:1: expected "<sha256>  <signature>".`,
    );
    expect(() => parseManifest(`${hashA}  public.f()\n${hashB}  public.f()`)).toThrow(
      `${manifestPath}:2: public.f() is listed twice.`,
    );
  });

  it("matches the checked-in list in order", () => {
    const read = (path: string) =>
      readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
    const listed = parseFunctionList(read(functionListPath));
    expect(parseManifest(read(manifestPath)).map(({ signature }) => signature)).toEqual(listed);
  });
});

describe("compareFence", () => {
  const listed = ["public.f(integer)", "internal.g()"];
  const manifest = [
    { signature: "public.f(integer)", hash: hashA },
    { signature: "internal.g()", hash: hashB },
  ];

  it("passes when every listed hash matches", () => {
    const actual = new Map([
      ["public.f(integer)", hashA],
      ["internal.g()", hashB],
    ]);
    expect(compareFence({ listed, actual, manifest })).toEqual([]);
  });

  it("reports changed, missing, unhashed, and stale functions", () => {
    expect(
      compareFence({
        listed: ["public.f(integer)", "internal.g()", "public.h()"],
        actual: new Map([
          ["public.f(integer)", hashC],
          ["public.h()", hashA],
        ]),
        manifest: [...manifest, { signature: "public.old()", hash: hashA }],
      }),
    ).toEqual([
      { kind: "changed", signature: "public.f(integer)" },
      { kind: "missing-function", signature: "internal.g()" },
      { kind: "unhashed", signature: "public.h()" },
      { kind: "stale", signature: "public.old()" },
    ]);
  });

  it("reports a manifest whose order differs from the list", () => {
    const actual = new Map([
      ["public.f(integer)", hashA],
      ["internal.g()", hashB],
    ]);
    expect(compareFence({ listed, actual, manifest: [...manifest].reverse() })).toEqual([
      { kind: "out-of-order", signature: "public.f(integer)" },
    ]);
  });
});

describe("describeFenceFailure", () => {
  it("says to re-read the spec, record the model impact, and regenerate", () => {
    const message = describeFenceFailure([{ kind: "changed", signature: "public.f(integer)" }]);
    expect(message).toContain("public.f(integer): definition changed");
    expect(message).toContain("Re-read docs/architecture/tla/SessionLifecycle.tla");
    expect(message).toContain('"no model impact"');
    expect(message).toContain("`pnpm check:tla-fence --write`");
    expect(message).toContain("printed on stdout");
    expect(message).not.toContain("renamed, re-signed, or dropped");
  });

  it("explains a missing function", () => {
    expect(
      describeFenceFailure([{ kind: "missing-function", signature: "public.f(integer)" }]),
    ).toContain(`Update ${functionListPath}`);
  });
});

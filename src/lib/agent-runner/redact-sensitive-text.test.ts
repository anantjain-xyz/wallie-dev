import fc from "fast-check";
import { describe, expect, it } from "vitest";

import * as legacy from "../../../test/support/legacy-run-redaction";
import { redactRunSensitiveText, redactRunToolText } from "./redact-sensitive-text";

const SECRET = "s3cr3tVALUE_0123456789abcdef";

const redactors = [
  ["redactRunSensitiveText", redactRunSensitiveText],
  ["redactRunToolText", (message: string) => redactRunToolText(message)],
] as const;

const legacyRedactors = {
  redactRunSensitiveText: legacy.redactRunSensitiveText,
  redactRunToolText: (message: string) => legacy.redactRunToolText(message),
};

describe.each(redactors)("%s", (_name, redact) => {
  it.each([
    `gh api --token ${SECRET} /user`,
    `mysql --password ${SECRET} -h db`,
    `gh auth login --with-token ${SECRET}`,
    `cli --client-secret "${SECRET}" --verbose`,
    `cli --api-key '${SECRET}'`,
    `aws configure set --secret-access-key ${SECRET}`,
    `cli --token=${SECRET}`,
    `mysql -u root -p${SECRET} app`,
    `sshpass -p ${SECRET} ssh deploy@host`,
    `Authorization: token ${SECRET}`,
    `Authorization: Bearer ${SECRET}`,
    `curl -H "Authorization: CustomScheme ${SECRET}" https://api.example.com`,
    `Authorization: ${SECRET}`,
    `Proxy-Authorization: Basic ${SECRET}`,
    `{"headers": {"Authorization": "token ${SECRET}"}}`,
    `API_KEY=${SECRET}`,
    `{\\"password\\": \\"${SECRET}\\"}`,
    `log {\\"auth\\":{\\"token\\":\\"${SECRET}\\"}} end`,
    `{\\\\\\"api_key\\\\\\": \\\\\\"${SECRET}\\\\\\"}`,
    `it's {"password": "${SECRET}"} isn't it`,
  ])("redacts the secret in %j", (input) => {
    const output = redact(input);

    expect(output).not.toContain(SECRET);
    expect(output).toContain("[redacted]");
  });

  it.each([
    "docker login --password-stdin -u ci registry.example.com",
    "cli --token-file /run/secrets/token",
    "openai --max-tokens 512",
    "psql --no-password -h db",
    "ssh -p 2222 deploy@host",
    "mkdir -p build/output",
    "docker run -p 8080:80 nginx",
    "gh auth login --with-token < token.txt",
  ])("leaves the non-secret option in %j intact", (input) => {
    expect(redact(input)).toBe(input);
  });

  it("keeps well-known authorization schemes readable", () => {
    expect(redact(`Authorization: token ${SECRET}`)).toBe("Authorization: token [redacted]");
    expect(redact(`-H "Authorization: Bearer ${SECRET}"`)).toBe(
      '-H "Authorization: Bearer [redacted]"',
    );
  });

  it("redacts both the scheme and value of unknown authorization schemes", () => {
    expect(redact(`Authorization: Custom ${SECRET}`)).toBe("Authorization: [redacted]");
  });

  it("keeps escaped JSON structure while redacting the value", () => {
    expect(redact(`body={\\"password\\": \\"${SECRET}\\", \\"user\\": \\"ann\\"}`)).toBe(
      'body={\\"password\\": \\"[redacted]\\", \\"user\\": \\"ann\\"}',
    );
  });

  it("scans long backslash runs in linear time", () => {
    // Quadratic matching took several seconds on this input; linear takes milliseconds.
    const input = "\\".repeat(200_000);
    const started = performance.now();
    expect(redact(input)).toBe(input);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  // Each input took the previous implementation seconds (quadratic, cubic or
  // exponential matching); every pass now runs in linear time.
  it.each([
    ["escaped quotes", '\\"'.repeat(40_000)],
    ["unclosed escaped keys", '\\"password\\": \\"'.repeat(5_000)],
    ["a quote before dotted text", `"${"a.".repeat(40_000)}`],
    ["hyphenated words", "a-".repeat(20_000)],
    ["repeated secret words", "token-".repeat(800)],
    ["an unclosed value ending in backslashes", `token="${"\\".repeat(40)}`],
    ["unterminated PEM headers", "-----BEGIN X-----".repeat(20_000)],
    ["hyphenated JWT prefixes", "eyJ-".repeat(20_000)],
    [
      "keys escaped to many depths",
      Array.from({ length: 1_000 }, (_, depth) => {
        const slashes = "\\".repeat(depth);
        return `${slashes}"k${slashes}": ${slashes}"`;
      }).join(" "),
    ],
  ])("redacts %s in well under a second", (_label, input) => {
    const started = performance.now();
    redact(input);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("CLI option values", () => {
  it("treats a following word that starts with a dash as the next option", () => {
    expect(redactRunSensitiveText("cli --token -v")).toBe("cli --token -v");
  });

  it("redacts only the option value, not later arguments", () => {
    expect(redactRunSensitiveText(`cli --token ${SECRET} --verbose run`)).toBe(
      "cli --token [redacted] --verbose run",
    );
  });
});

// Secrets start with an alphanumeric character: a separate CLI value that
// starts with "-" is read as the next option (documented in the module).
const alphanumeric = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const alphabets = {
  hex: "0123456789abcdef",
  alphanumeric,
  base64url: `${alphanumeric}-_`,
  base64: `${alphanumeric}+/`,
};
const urlSafeAlphabets = [alphabets.hex, alphabets.alphanumeric, alphabets.base64url];

function tokenFrom(alphabetChoices: readonly string[]) {
  return fc
    .constantFrom(...alphabetChoices)
    .chain((alphabet) =>
      fc.tuple(
        fc.constantFrom(...alphanumeric),
        fc.string({ unit: fc.constantFrom(...alphabet), minLength: 11, maxLength: 48 }),
        fc.constantFrom("", "ghp_", "sk-", "xoxb-", "glpat-", "lin_api_"),
      ),
    )
    .map(([first, rest, prefix]) => `${prefix}${first}${rest}`);
}

const secretArbitrary = fc.oneof(
  tokenFrom(Object.values(alphabets)),
  tokenFrom([alphabets.base64]).map((token) => `${token}==`),
);
const urlSecretArbitrary = tokenFrom(urlSafeAlphabets);

const secretKeyNames = [
  "password",
  "token",
  "api_key",
  "apiKey",
  "client_secret",
  "access_token",
  "private_key",
  "secret",
  "GITHUB_TOKEN",
  "DB_PASSWORD",
] as const;
const cliOptions = [
  "--token",
  "--password",
  "--with-token",
  "--api-key",
  "--client-secret",
  "--access-token",
  "--github-token",
  "--secret",
  "--secret-access-key",
] as const;
const authorizationSchemes = ["Bearer", "Basic", "token", "Token", "Digest", "ApiKey", "Bot"];
const plainKey = fc.string({
  unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz_"),
  minLength: 1,
  maxLength: 8,
});

function nestJson(key: string, secret: string, depth: number, siblings: string[]) {
  let value: unknown = { [key]: secret, ...Object.fromEntries(siblings.map((name) => [name, 1])) };
  for (let level = 0; level < depth; level += 1) {
    value = { [`level${level}`]: value, note: "plain" };
  }
  return value;
}

const jsonContext = fc
  .record({
    key: fc.constantFrom(...secretKeyNames),
    depth: fc.integer({ min: 0, max: 2 }),
    siblings: fc.array(plainKey, { maxLength: 2 }),
    indent: fc.constantFrom(0, 2),
  })
  .map(
    ({ key, depth, siblings, indent }) =>
      (secret: string) =>
        JSON.stringify(nestJson(key, secret, depth, siblings), null, indent),
  );

const contextArbitrary: fc.Arbitrary<{
  secret: fc.Arbitrary<string>;
  render: (secret: string) => string;
}> = fc.oneof(
  // CLI options with separate, quoted and attached values.
  fc
    .tuple(
      fc.constantFrom(...cliOptions),
      fc.constantFrom(" ", "  ", "\t", "="),
      fc.constantFrom("", '"', "'"),
    )
    .map(([option, separator, quote]) => ({
      secret: secretArbitrary,
      render: (secret: string) => `tool run ${option}${separator}${quote}${secret}${quote} --next`,
    })),
  fc.constant({
    secret: secretArbitrary,
    render: (secret: string) => `mysql -u root -p${secret} app`,
  }),
  fc.constant({
    secret: secretArbitrary,
    render: (secret: string) => `sshpass -p ${secret} ssh deploy@host`,
  }),
  // Authorization headers with known, arbitrary or no scheme.
  fc
    .tuple(
      fc.oneof(
        fc.constantFrom(...authorizationSchemes),
        fc.string({ unit: fc.constantFrom(..."ABCXYZabcxyz-"), minLength: 1, maxLength: 12 }),
      ),
      fc.constantFrom("Authorization", "authorization", "Proxy-Authorization"),
      fc.constantFrom("plain", "curl", "json"),
    )
    .map(([scheme, header, form]) => ({
      secret: secretArbitrary,
      render: (secret: string) => {
        if (form === "curl") return `curl -H "${header}: ${scheme} ${secret}" https://x.test`;
        if (form === "json")
          return JSON.stringify({ headers: { [header]: `${scheme} ${secret}` } });
        return `${header}: ${scheme} ${secret}`;
      },
    })),
  fc.constant({
    secret: secretArbitrary,
    render: (secret: string) => `Authorization: ${secret}`,
  }),
  fc.constantFrom("X-Api-Key", "Private-Token", "X-Auth-Token").map((header) => ({
    secret: secretArbitrary,
    render: (secret: string) => `${header}: ${secret}`,
  })),
  // Environment assignments.
  fc
    .tuple(
      fc.constantFrom("API_KEY", "GITHUB_TOKEN", "DB_PASSWORD", "AWS_SECRET_ACCESS_KEY"),
      fc.constantFrom("", "export "),
      fc.constantFrom("", '"', "'"),
    )
    .map(([name, prefix, quote]) => ({
      secret: secretArbitrary,
      render: (secret: string) => `${prefix}${name}=${quote}${secret}${quote}`,
    })),
  // URL credentials.
  fc.constantFrom("https", "postgres", "redis").map((scheme) => ({
    secret: urlSecretArbitrary,
    render: (secret: string) => `${scheme}://user:${secret}@host.example.com/path`,
  })),
  fc.constantFrom("access_token", "api_key", "token", "password").map((param) => ({
    secret: urlSecretArbitrary,
    render: (secret: string) => `https://api.example.com/v1?page=2&${param}=${secret}&x=1`,
  })),
  // JSON at depth 0-2, raw and escaped once or twice inside other text.
  fc.tuple(jsonContext, fc.integer({ min: 0, max: 2 })).map(([json, escapes]) => ({
    secret: secretArbitrary,
    render: (secret: string) => {
      let text = json(secret);
      for (let level = 0; level < escapes; level += 1) {
        text = JSON.stringify(text).slice(1, -1);
      }
      return escapes === 0 ? text : `payload="${text}"`;
    },
  })),
);

const surroundingText = fc.string({ maxLength: 24 });

const contextCase = contextArbitrary.chain(({ secret, render }) =>
  fc.record({
    secret,
    render: fc.constant(render),
    before: surroundingText,
    after: surroundingText,
  }),
);

describe.each(redactors)("%s properties", (_name, redact) => {
  it("never outputs a secret from a recognized context", () => {
    fc.assert(
      fc.property(contextCase, ({ secret, render, before, after }) => {
        const bare = render(secret);
        expect(redact(bare)).not.toContain(secret);
        expect(redact(`${before}\n${bare}\n${after}`)).not.toContain(secret);
      }),
      { numRuns: 500 },
    );
  });

  it("is idempotent on recognized contexts", () => {
    fc.assert(
      fc.property(contextCase, ({ secret, render, before, after }) => {
        const once = redact(`${before}\n${render(secret)}\n${after}`);
        expect(redact(once)).toBe(once);
      }),
      { numRuns: 300 },
    );
  });

  it("is idempotent on arbitrary strings", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (input) => {
        const once = redact(input);
        expect(redact(once)).toBe(once);
      }),
      { numRuns: 500 },
    );
  });

  it("never throws on arbitrary strings", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: "grapheme" }), fc.json()), (input) => {
        expect(() => redact(input)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });
});

// Fragments that steer the quote, escape, key, separator and token matching
// of every pass, mixed with arbitrary short strings.
const redactionFragments = [
  ...['"', "'", "\\", "\\\\", '\\"', "\\'", '\\\\\\"', ":", "=", " ", "\t", "\n", "\r\n", " "],
  ...["-", ".", "_", "+", "/", "@", ",", ";", "{", "}", "[", "]", "?", "&", "|"],
  ...["a", "x", "Z", "1", "eyJ", "abcdefghij", "ABCDEFGHIJKLMNOP", "0123456789"],
  ...["password", "token", "api_key", "Api-Key", "secret", "PRIVATE_KEY", "DB_PASSWORD", "token-"],
  ...["--token ", "--no-token ", "--api-key=", "sk-", "sb_", "ghp_", "github_pat_", "xoxb-"],
  ...["-----BEGIN RSA KEY-----", "-----END RSA KEY-----", "-----END", "://", "user:pass@", "a.b"],
  ...["?token=", "&key=", "Authorization: ", "Proxy-Authorization", "Bearer ", "Basic ", "token "],
  ...["mysql ", " -p", "sshpass ", '"password": ', '"k": ', "'k': ", '\\"token\\": \\"', '{"a":'],
];

const redactionInput = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom(...redactionFragments) },
      { weight: 1, arbitrary: fc.string({ maxLength: 3 }) },
    ),
    { maxLength: 400 },
  )
  .map((parts) => parts.join("").slice(0, 2_048));

describe.each(redactors)("%s compared with the previous implementation", (name, redact) => {
  it("produces the same output", () => {
    fc.assert(
      fc.property(redactionInput, (input) => {
        expect(redact(input)).toBe(legacyRedactors[name](input));
      }),
      { numRuns: 1_000 },
    );
  });
});

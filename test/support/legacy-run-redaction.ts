/**
 * Run-log redaction as it was before its passes were made linear-time, kept
 * only as a test oracle: the current implementation must produce the same
 * output. Some inputs take this version quadratic or exponential time, so only
 * feed it short text.
 */

const REDACTED = "[redacted]";
const SECRET_KEY_SOURCE = String.raw`(?:access[_-]?key|access[_-]?token|api[_-]?key|client[_-]?secret|credential|password|private[_-]?key|secret|token)`;
const SECRET_KEY_PATTERN = new RegExp(SECRET_KEY_SOURCE, "i");
const AUTHORIZATION_FIELD_PATTERN = /^(?:proxy[_-]?)?authorization$/i;

/** Decoded JSON field names whose whole value is a credential. */
function isSecretFieldName(name: string): boolean {
  return SECRET_KEY_PATTERN.test(name) || AUTHORIZATION_FIELD_PATTERN.test(name);
}

const QUOTED_SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`\b([A-Z0-9_-]*(?:${SECRET_KEY_SOURCE})[A-Z0-9_-]*\s*[:=]\s*)(["'])(?:\\.|(?!\2)[\s\S])*?\2`,
  "gi",
);

const UNQUOTED_SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`\b([A-Z0-9_-]*(?:${SECRET_KEY_SOURCE})[A-Z0-9_-]*\s*[:=]\s*)(?!["'])[^\r\n;,]+`,
  "gi",
);

/**
 * Long CLI options whose name ends with a secret-key word (optionally followed
 * by `-key`, as in `--secret-key`), followed by a separate value: `--token S`,
 * `--with-token S`, `--client-secret "S"`.
 * Requiring the name to end with the word keeps option families such as
 * `--password-stdin` and `--token-file` intact, and `--no-*` negations take no
 * value. A following word that starts with `-` is read as the next option, and
 * shell operators (`<`, `>`, `|`, `&`, `;`) as redirection, not as a value.
 * The `--flag=value` form is covered by the assignment patterns.
 */
const CLI_SECRET_OPTION_PATTERN = new RegExp(
  String.raw`((?<![\w-])--(?!no-)[A-Z0-9_-]*${SECRET_KEY_SOURCE}(?:[_-]key)?[ \t]+)(?![-<>|&;])(?:\\*"[^"\r\n]*"|\\*'[^'\r\n]*'|[^\s"'\\]+)`,
  "gi",
);

/**
 * Short `-p` password options are redacted only for clients where `-p` takes
 * the password: MySQL/MariaDB's attached `-pS` (their `-p S` prompts and reads
 * `S` as a database name) and `sshpass -p S`. Elsewhere `-p` usually means
 * port, parents or publish, so it is left alone. The option must follow the
 * command name within 200 characters on the same command line.
 */
const SHORT_PASSWORD_OPTION_PATTERN =
  /(\b(?:mysql|mysqladmin|mysqldump|mariadb|mariadb-admin|mariadb-dump)\b[^\r\n|;&]{0,200}?[ \t]-p|\bsshpass\b[^\r\n|;&]{0,200}?[ \t]-p[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'\\]+)/gi;

const AUTHORIZATION_SCHEME_SOURCE = String.raw`(?:aws4-hmac-sha256|api-?key|basic|bearer|bot|digest|dpop|genie-?key|hoba|key|mac|mutual|negotiate|ntlm|oauth|scram-sha-(?:1|256)|ssws|splunk|token|vapid)`;

/**
 * `Authorization` and `Proxy-Authorization` values are credentials whatever
 * the scheme. A well-known scheme name is kept for readability; everything
 * else up to the end of the header value (line end, a closing quote, or the
 * backslash of an escaped quote) is redacted. Unknown schemes are redacted
 * along with their credentials.
 */
const AUTHORIZATION_HEADER_PATTERN = new RegExp(
  String.raw`(\bauthorization(?:\\*["'])?[ \t]*[:=][ \t]*(?:\\*["'])?[ \t]*)(?:(${AUTHORIZATION_SCHEME_SOURCE})[ \t]+)?[^\s"'\\][^\r\n"'\\]*`,
  "gi",
);

/**
 * Quoted secret keys and their values, matched pair by pair. This covers JSON
 * whose quotes are backslash-escaped inside other text, such as a document
 * logged as a string (`{\"password\": \"S\"}`, at any escaping depth): the
 * value ends at a quote escaped with the same number of backslashes as the
 * key's quotes. Without backslashes it backs up the JSON field scanner when
 * stray quotes or apostrophes in surrounding prose throw off its quote
 * pairing. Object and array values are left to their own secret fields.
 * Every quoted key is matched and the secret-key check runs on the captured
 * name, which keeps matching linear on long unquoted runs. A match may only
 * start at the beginning of a backslash run (`(?<!\\)`): otherwise the leading
 * `\\*` is retried from every position inside a long run of backslashes,
 * which is quadratic.
 */
const QUOTED_KEY_FIELD_PATTERN =
  /(?<!\\)((\\*)(["'])([^"'\\\s]+)\2\3[ \t]*:[ \t]*)(?:\2\3[^\r\n]*?(?<!\\)\2\3|(?![{[])[^\s,}\]\\]+)/g;

function redactQuotedKeySecretFields(message: string): string {
  return message.replace(
    QUOTED_KEY_FIELD_PATTERN,
    (field: string, prefix: string, slashes: string, quote: string, name: string) =>
      SECRET_KEY_PATTERN.test(name)
        ? `${prefix}${slashes}${quote}${REDACTED}${slashes}${quote}`
        : field,
  );
}

function redactJsonSecretFields(message: string): string {
  let redacted = "";
  let lastWritten = 0;
  let index = 0;

  while (index < message.length) {
    const key = readQuotedValue(message, index);
    if (!key) {
      index += 1;
      continue;
    }

    let cursor = skipWhitespace(message, key.end);
    if (message[cursor] !== ":") {
      index = key.end;
      continue;
    }

    if (!SECRET_KEY_PATTERN.test(key.value)) {
      index = key.end;
      continue;
    }

    cursor += 1;
    const valueStart = skipWhitespace(message, cursor);
    const valueEnd = findJsonValueEnd(message, valueStart);
    const redactionQuote = message[valueStart] === "'" ? "'" : `"`;

    redacted += message.slice(lastWritten, cursor);
    redacted += ` ${redactionQuote}${REDACTED}${redactionQuote}`;
    lastWritten = valueEnd;
    index = valueEnd;
  }

  return redacted + message.slice(lastWritten);
}

function readQuotedValue(
  message: string,
  start: number,
): { end: number; quote: `"` | "'"; value: string } | null {
  const quote = message[start];
  if (quote !== `"` && quote !== "'") return null;

  let value = "";
  for (let index = start + 1; index < message.length; index += 1) {
    const char = message[index]!;
    if (char === "\\") {
      const escaped = message[index + 1];
      if (escaped) {
        value += escaped;
        index += 1;
      }
      continue;
    }
    if (char === quote) {
      return { end: index + 1, quote, value };
    }
    value += char;
  }

  return null;
}

function skipWhitespace(message: string, start: number): number {
  let index = start;
  while (index < message.length && /\s/.test(message[index]!)) {
    index += 1;
  }
  return index;
}

function findJsonValueEnd(message: string, start: number): number {
  const first = message[start];
  if (first === `"` || first === "'") {
    return readQuotedValue(message, start)?.end ?? message.length;
  }

  if (first === "{" || first === "[") {
    const stack = [first === "{" ? "}" : "]"];
    let index = start + 1;
    while (index < message.length) {
      const char = message[index]!;
      if (char === `"` || char === "'") {
        index = readQuotedValue(message, index)?.end ?? message.length;
        continue;
      }
      if (char === "{" || char === "[") {
        stack.push(char === "{" ? "}" : "]");
      } else if (char === stack.at(-1)) {
        stack.pop();
        if (stack.length === 0) {
          return index + 1;
        }
      }
      index += 1;
    }
    return message.length;
  }

  let index = start;
  while (index < message.length && !/[\r\n,}\]]/.test(message[index]!)) {
    index += 1;
  }
  return index;
}

export function redactRunSensitiveText(message: string): string {
  return redactQuotedKeySecretFields(redactJsonSecretFields(message))
    .replace(AUTHORIZATION_HEADER_PATTERN, (_header: string, prefix: string, scheme?: string) =>
      scheme ? `${prefix}${scheme} ${REDACTED}` : `${prefix}${REDACTED}`,
    )
    .replace(CLI_SECRET_OPTION_PATTERN, `$1${REDACTED}`)
    .replace(SHORT_PASSWORD_OPTION_PATTERN, `$1${REDACTED}`)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`)
    .replace(
      /([?&](?:access[_-]?token|api[_-]?key|auth|code|credential|key|password|secret|token)=)[^&\s]+/gi,
      `$1${REDACTED}`,
    )
    .replace(QUOTED_SECRET_ASSIGNMENT_PATTERN, `$1$2${REDACTED}$2`)
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, REDACTED)
    .replace(UNQUOTED_SECRET_ASSIGNMENT_PATTERN, `$1${REDACTED}`)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{10,}/gi, `$1 ${REDACTED}`)
    .replace(
      /\b(?:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|sb_[A-Za-z0-9_-]{16,}|vca_[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/g,
      REDACTED,
    );
}

const QUOTED_JSON_FIELD = /("(?:\\.|[^"\\])*"\s*:\s*)("(?:\\.|[^"\\])*")/g;

function redactToolString(message: string, encodedDepth: number): string {
  // Shell arguments can contain JSON fragments even when the whole string isn't JSON.
  const sanitized = message.replace(
    QUOTED_JSON_FIELD,
    (field: string, key: string, value: string) => {
      try {
        const name: string = JSON.parse(key.trimEnd().slice(0, -1));
        const decoded: string = JSON.parse(value);
        if (isSecretFieldName(name)) return `${key}${JSON.stringify(REDACTED)}`;
        const redacted = redactRunToolText(decoded, encodedDepth + 1);
        return redacted === decoded ? field : `${key}${JSON.stringify(redacted)}`;
      } catch {
        return field;
      }
    },
  );
  return redactRunSensitiveText(sanitized);
}

/** Redact decoded tool fields before their JSON escapes can hide credentials. */
export function redactRunToolText(message: string, encodedDepth = 0): string {
  if (encodedDepth >= 8) return REDACTED;
  const first = message.trimStart()[0];
  if (first !== "{" && first !== "[" && first !== '"')
    return redactToolString(message, encodedDepth);
  let decoded: unknown;
  try {
    decoded = JSON.parse(message);
  } catch {
    return redactToolString(message, encodedDepth);
  }
  try {
    return JSON.stringify(decoded, (key: string, value: unknown) => {
      if (isSecretFieldName(key)) return REDACTED;
      return typeof value === "string" ? redactRunToolText(value, encodedDepth + 1) : value;
    });
  } catch {
    // Deep provider data may exceed the serializer stack. Keep no raw fallback.
    return REDACTED;
  }
}

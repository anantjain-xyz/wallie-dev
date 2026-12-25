/*
 * Every pass below runs in linear (or n log n) time, so adversarial tool
 * output cannot stall the worker. Patterns that could restart or backtrack on
 * the same text are either anchored to a single start per run of key
 * characters, or driven by a scanner that skips starts proven to fail the
 * same way as an earlier one. Each such place documents why the skipped starts
 * could not have matched, which keeps the output identical to a plain global
 * `replace` with the documented pattern.
 */

const REDACTED = "[redacted]";
const SECRET_KEY_SOURCE = String.raw`(?:access[_-]?key|access[_-]?token|api[_-]?key|client[_-]?secret|credential|password|private[_-]?key|secret|token)`;
const SECRET_KEY_PATTERN = new RegExp(SECRET_KEY_SOURCE, "i");
const AUTHORIZATION_FIELD_PATTERN = /^(?:proxy[_-]?)?authorization$/i;

/** Decoded JSON field names whose whole value is a credential. */
function isSecretFieldName(name: string): boolean {
  return SECRET_KEY_PATTERN.test(name) || AUTHORIZATION_FIELD_PATTERN.test(name);
}

/**
 * The key of an assignment such as `DB_PASSWORD = ` or `api-key: `: a run of
 * `[A-Z0-9_-]` that contains a secret-key word, then `[:=]` with optional
 * whitespace around it. Group 1 is the key and separator.
 *
 * Every start inside one run of key characters reaches the same separator and
 * value, and later starts see a suffix of the run, so only the run's first
 * word boundary (its first word character, `(?<![A-Z0-9_]-*)`) can match
 * first. The run is consumed atomically (`(?=(...))\2`) after a lookahead
 * found the secret word, which keeps a run with many secret words linear.
 */
const SECRET_ASSIGNMENT_KEY_SOURCE = String.raw`\b(?<![A-Z0-9_]-*)(?=[A-Z0-9_-]*?${SECRET_KEY_SOURCE})((?=([A-Z0-9_-]*))\2\s*[:=]\s*)`;

/**
 * A secret assignment with a quoted value. The value ends at the first quote
 * not escaped by a backslash; when there is none, it ends at the last matching
 * quote. (That is what the lazy `(?:\\.|(?!\3)[\s\S])*?\3` finds, but that form
 * backtracks exponentially over unclosed runs of backslashes.)
 */
const QUOTED_SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`${SECRET_ASSIGNMENT_KEY_SOURCE}(["'])(?:(?:\\[\s\S]|(?!\3)[^\\])*|[\s\S]*)\3`,
  "gi",
);

const UNQUOTED_SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`${SECRET_ASSIGNMENT_KEY_SOURCE}(?!["'])[^\r\n;,]+`,
  "gi",
);

/**
 * Credentials in URLs (`scheme://user:password@`). Every start inside one run
 * of scheme characters reaches the same `://`, so only the run's first
 * possible start is tried: a letter at a word boundary with no such letter
 * earlier in the run.
 */
const URL_CREDENTIALS_PATTERN =
  /\b(?=[a-z])(?<!\b[a-z][a-z0-9+.-]*?)([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;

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
 *
 * Fields are matched as by a global replace of
 * `(?<!\\)((\\*)(["'])([^"'\\\s]+)\2\3[ \t]*:[ \t]*)(?:\2\3[^\r\n]*?(?<!\\)\2\3|(?![{[])[^\s,}\]\\]+)`,
 * with the quoted value's closing quote looked up in an index instead of
 * scanned for: keys escaped to many different depths on one line would each
 * scan to the line end. A key may only start at the beginning of a backslash
 * run (`(?<!\\)`): otherwise the leading `\\*` is retried from every position
 * inside a long run of backslashes, which is quadratic.
 */
const QUOTED_KEY_PATTERN = /(?<!\\)(\\*)(["'])([^"'\\\s]+)\1\2[ \t]*:[ \t]*/g;
const BARE_VALUE_PATTERN = /(?![{[])[^\s,}\]\\]+/y;

function redactQuotedKeySecretFields(message: string): string {
  const keys = new RegExp(QUOTED_KEY_PATTERN);
  let closes: QuotedValueCloses | undefined;
  let redacted = "";
  let lastWritten = 0;

  for (let key = keys.exec(message); key; key = keys.exec(message)) {
    const [prefix, slashes = "", quote = "", name = ""] = key;
    const valueStart = key.index + prefix.length;
    let valueEnd = -1;
    if (message.startsWith(slashes + quote, valueStart)) {
      closes ??= indexQuotedValueCloses(message);
      valueEnd = closes.find(valueStart, slashes.length, quote);
    }
    if (valueEnd < 0) {
      BARE_VALUE_PATTERN.lastIndex = valueStart;
      if (BARE_VALUE_PATTERN.test(message)) valueEnd = BARE_VALUE_PATTERN.lastIndex;
    }
    if (valueEnd < 0) {
      keys.lastIndex = key.index + 1;
      continue;
    }
    if (SECRET_KEY_PATTERN.test(name)) {
      redacted += message.slice(lastWritten, key.index);
      redacted += `${prefix}${slashes}${quote}${REDACTED}${slashes}${quote}`;
      lastWritten = valueEnd;
    }
    keys.lastIndex = valueEnd;
  }

  return redacted + message.slice(lastWritten);
}

interface QuotedValueCloses {
  /**
   * End of the quoted value opened at `valueStart` by `depth` backslashes and
   * `quote`: just past the first later `quote` preceded by exactly `depth`
   * backslashes on the same line, or -1 when there is none.
   */
  find(valueStart: number, depth: number, quote: string): number;
}

function indexQuotedValueCloses(message: string): QuotedValueCloses {
  const quotesByDepth = new Map<string, number[]>();
  const lineBreaks: number[] = [];
  let backslashes = 0;
  for (let index = 0; index < message.length; index += 1) {
    const char = message[index]!;
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    if (char === `"` || char === "'") {
      const kind = `${char}${backslashes}`;
      const positions = quotesByDepth.get(kind);
      if (positions) positions.push(index);
      else quotesByDepth.set(kind, [index]);
    } else if (char === "\r" || char === "\n") {
      lineBreaks.push(index);
    }
    backslashes = 0;
  }

  return {
    find(valueStart, depth, quote) {
      const positions = quotesByDepth.get(`${quote}${depth}`);
      if (!positions) return -1;
      const close = positions[firstAtLeast(positions, valueStart + 2 * depth + 1)];
      if (close === undefined) return -1;
      const lineEnd = lineBreaks[firstAtLeast(lineBreaks, valueStart + depth + 1)] ?? Infinity;
      return close < lineEnd ? close + 1 : -1;
    },
  };
}

/** Index of the first element of the ascending `values` that is at least `min`. */
function firstAtLeast(values: readonly number[], min: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! < min) low = middle + 1;
    else high = middle;
  }
  return low;
}

function redactJsonSecretFields(message: string): string {
  let redacted = "";
  let lastWritten = 0;
  let index = 0;
  // Where a quoted string of each kind first ran to the end of the message
  // unclosed. Every later quote of that kind sits inside that string as an
  // escaped character, so a string opened by it retraces the same tail and
  // stays unclosed too: skip it rather than scanning the tail again.
  const unclosedFrom = { [`"`]: Infinity, "'": Infinity };

  while (index < message.length) {
    const quote = message[index];
    if ((quote !== `"` && quote !== "'") || index > unclosedFrom[quote]) {
      index += 1;
      continue;
    }
    const key = readQuotedValue(message, index);
    if (!key) {
      unclosedFrom[quote] = index;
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

const PEM_BEGIN_PATTERN = /-----BEGIN [A-Z0-9 ]+-----/g;
const PEM_END_PATTERN = /-----END [A-Z0-9 ]+-----/g;

/**
 * Replaces each `begin` match through the first `end` match after it. Both
 * patterns must be global. Once a header has no footer after it, no later
 * header has one either, so the search stops instead of rescanning the tail
 * from every later header.
 */
export function redactDelimitedBlocks(
  message: string,
  beginPattern: RegExp,
  endPattern: RegExp,
  replacement: string,
): string {
  const begin = new RegExp(beginPattern);
  const end = new RegExp(endPattern);
  let redacted = "";
  let lastWritten = 0;

  for (let header = begin.exec(message); header; header = begin.exec(message)) {
    end.lastIndex = begin.lastIndex;
    if (!end.exec(message)) break;
    redacted += message.slice(lastWritten, header.index) + replacement;
    lastWritten = begin.lastIndex = end.lastIndex;
  }

  return redacted + message.slice(lastWritten);
}

const KNOWN_TOKEN_PATTERN =
  /\b(?:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|sb_[A-Za-z0-9_-]{16,}|vca_[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/y;
const KNOWN_TOKEN_START_PATTERN = /\b(?=eyJ|gh[pousr]_|github_pat_|sk-|sb_|vca_|xox[baprs]-)/g;
const JWT_SEGMENT_CHAR = /[A-Za-z0-9_-]/;

/**
 * Replaces well-known token formats as a global replace with
 * `KNOWN_TOKEN_PATTERN` would. A JWT's first segment runs to the end of its run
 * of segment characters, so when one `eyJ` in a run fails to match, every
 * later `eyJ` in the run (with a shorter first segment and the same rest)
 * fails too and is skipped rather than rescanned.
 */
function redactKnownTokens(message: string): string {
  const starts = new RegExp(KNOWN_TOKEN_START_PATTERN);
  let failedJwtRunEnd = -1;
  let redacted = "";
  let lastWritten = 0;

  for (let start = starts.exec(message); start; start = starts.exec(message)) {
    const index = start.index;
    const jwt = message.startsWith("eyJ", index);
    starts.lastIndex = index + 1;
    if (jwt && index < failedJwtRunEnd) continue;

    KNOWN_TOKEN_PATTERN.lastIndex = index;
    if (KNOWN_TOKEN_PATTERN.test(message)) {
      redacted += message.slice(lastWritten, index) + REDACTED;
      lastWritten = starts.lastIndex = KNOWN_TOKEN_PATTERN.lastIndex;
    } else if (jwt) {
      failedJwtRunEnd = index;
      while (failedJwtRunEnd < message.length && JWT_SEGMENT_CHAR.test(message[failedJwtRunEnd]!)) {
        failedJwtRunEnd += 1;
      }
    }
  }

  return redacted + message.slice(lastWritten);
}

export function redactRunSensitiveText(message: string): string {
  const redacted = redactQuotedKeySecretFields(redactJsonSecretFields(message))
    .replace(AUTHORIZATION_HEADER_PATTERN, (_header: string, prefix: string, scheme?: string) =>
      scheme ? `${prefix}${scheme} ${REDACTED}` : `${prefix}${REDACTED}`,
    )
    .replace(CLI_SECRET_OPTION_PATTERN, `$1${REDACTED}`)
    .replace(SHORT_PASSWORD_OPTION_PATTERN, `$1${REDACTED}`)
    .replace(URL_CREDENTIALS_PATTERN, `$1${REDACTED}@`)
    .replace(
      /([?&](?:access[_-]?token|api[_-]?key|auth|code|credential|key|password|secret|token)=)[^&\s]+/gi,
      `$1${REDACTED}`,
    )
    .replace(QUOTED_SECRET_ASSIGNMENT_PATTERN, `$1$3${REDACTED}$3`);
  return redactKnownTokens(
    redactDelimitedBlocks(redacted, PEM_BEGIN_PATTERN, PEM_END_PATTERN, REDACTED)
      .replace(UNQUOTED_SECRET_ASSIGNMENT_PATTERN, `$1${REDACTED}`)
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{10,}/gi, `$1 ${REDACTED}`),
  );
}

/**
 * End of the JSON-style string opened by the `"` at `start`, as the pattern
 * `"(?:\\.|[^"\\])*"` reads it: `closed` with `end` just past the closing
 * quote, or not closed with `end` where the scan stopped (a backslash before a
 * line terminator, or the end of the message).
 */
function scanDoubleQuotedString(message: string, start: number): { closed: boolean; end: number } {
  for (let index = start + 1; index < message.length; index += 1) {
    const char = message[index];
    if (char === `"`) return { closed: true, end: index + 1 };
    if (char === "\\") {
      const escaped = message[index + 1];
      if (escaped === undefined || /[\n\r\u2028\u2029]/.test(escaped)) {
        return { closed: false, end: index };
      }
      index += 1;
    }
  }
  return { closed: false, end: message.length };
}

/**
 * Replaces each `"key"\s*:\s*"value"` pair as a global replace with
 * `("(?:\\.|[^"\\])*"\s*:\s*)("(?:\\.|[^"\\])*")` would. Quotes inside a key
 * that was already scanned are escaped there, so a key opened by one of them
 * ends at the same place and the field fails the same way: the search resumes
 * at the key's closing quote (or where an unclosed key stopped) instead.
 */
function replaceQuotedJsonFields(
  message: string,
  replaceField: (field: string, key: string, value: string) => string,
): string {
  let redacted = "";
  let lastWritten = 0;
  let searchFrom = 0;

  for (;;) {
    const start = message.indexOf(`"`, searchFrom);
    if (start < 0) break;
    const key = scanDoubleQuotedString(message, start);
    if (!key.closed) {
      searchFrom = key.end;
      continue;
    }
    searchFrom = key.end - 1;
    let cursor = skipWhitespace(message, key.end);
    if (message[cursor] !== ":") continue;
    cursor = skipWhitespace(message, cursor + 1);
    if (message[cursor] !== `"`) continue;
    const value = scanDoubleQuotedString(message, cursor);
    if (!value.closed) continue;

    redacted += message.slice(lastWritten, start);
    redacted += replaceField(
      message.slice(start, value.end),
      message.slice(start, cursor),
      message.slice(cursor, value.end),
    );
    lastWritten = searchFrom = value.end;
  }

  return redacted + message.slice(lastWritten);
}

function redactToolString(message: string, encodedDepth: number): string {
  // Shell arguments can contain JSON fragments even when the whole string isn't JSON.
  const sanitized = replaceQuotedJsonFields(message, (field, key, value) => {
    try {
      const name: string = JSON.parse(key.trimEnd().slice(0, -1));
      const decoded: string = JSON.parse(value);
      if (isSecretFieldName(name)) return `${key}${JSON.stringify(REDACTED)}`;
      const redacted = redactRunToolText(decoded, encodedDepth + 1);
      return redacted === decoded ? field : `${key}${JSON.stringify(redacted)}`;
    } catch {
      return field;
    }
  });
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

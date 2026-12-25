import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { redactRunSensitiveText, redactRunToolText } from "./redact-sensitive-text";

// Every delimiter, escape, key and token prefix that some redaction pass reacts to, one per line.
const fragments = String.raw`
-----BEGIN X-----
-----END
-----END X-----
"
'
\
\"
\'
\\\"
:
=
-
.
_
@
{
[
a
a-
a.
a+
://
a://
a://b:
?token=
&key=
token
token-
token=
token="
token="\
"token":
"token": "
\"token\": \"
"k": "
'k': '
--token X
--token "
--a-token
mysql -p
sshpass -p
Authorization
Authorization: X
Bearer X
Basic a
eyJ
eyJ-
eyJaaaaaaaaaaa.
sk-
ghp_
xoxb-
[redacted]`
  .split("\n")
  .slice(1)
  .concat(" ", "\n", "mysql ", " -p", "--token ", '"k": ', "Authorization: ", "Bearer ");

// CPU time, not wall time, so that other processes on the machine do not count. A
// linear pass needs milliseconds at these lengths; the quadratic ones needed seconds.
const CPU_BUDGET_MS = 1_000;
const LONG = 240_000;
const SHORT = 60_000;

function cpuMilliseconds(work: () => void): number {
  const before = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1_000;
}

function repeated(unit: string, length: number): string {
  return unit.repeat(Math.ceil(length / unit.length));
}

function expectLinear(input: string): void {
  for (const redact of [redactRunSensitiveText, (text: string) => redactRunToolText(text)])
    expect(cpuMilliseconds(() => redact(input))).toBeLessThan(CPU_BUDGET_MS);
}

describe("redaction cost", () => {
  // Fix: 13cdf35b (#1150)
  it("stays within a linear budget however any fragment is repeated", () => {
    // The finite alphabet first, one by one, then generated combinations of it.
    for (const fragment of fragments) expectLinear(repeated(fragment, LONG));

    const piece = fc.constantFrom(...fragments);
    fc.assert(
      fc.property(
        fc.option(piece, { nil: "" }),
        fc.array(piece, { minLength: 2, maxLength: 4 }).map((parts) => parts.join("")),
        fc.option(piece, { nil: "" }),
        (prefix, unit, suffix) => expectLinear(prefix + repeated(unit, SHORT) + suffix),
      ),
      { numRuns: 60, endOnFailure: true },
    );
  }, 60_000);
});

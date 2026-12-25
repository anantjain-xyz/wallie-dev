import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { mapAgentRunMessageRow } from "@/features/wallie/data";

const alphabet = [..."ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"];
const body = fc
  .array(fc.constantFrom(...alphabet), { minLength: 24, maxLength: 40 })
  .map((characters) => characters.join(""));

type Printed = { secret: string; printed: string };
const SHAPES: ((raw: string) => Printed)[] = [
  (raw) => ({ secret: `sk-${raw}`, printed: `invalid key sk-${raw}` }),
  (raw) => ({ secret: `ghp_${raw}`, printed: `remote rejected ghp_${raw} for push` }),
  (raw) => ({ secret: raw, printed: `Authorization: Bearer ${raw}` }),
  (raw) => ({ secret: raw, printed: `DB_PASSWORD=${raw}` }),
  (raw) => ({ secret: raw, printed: `{"access_token": "${raw}"}` }),
  (raw) => ({ secret: raw, printed: `https://bot:${raw}@github.com/acme/app.git` }),
];
/** A credential and the text a failing command prints around it. */
const credential = fc
  .tuple(body, fc.nat(SHAPES.length - 1))
  .map(([raw, shape]) => SHAPES[shape]!(raw));

const line = fc.constantFrom(
  "npm ERR! code ELIFECYCLE",
  "fatal: could not read from remote",
  "exit status 1",
  "",
  "x".repeat(1_500),
);

describe("run messages sent to the browser", () => {
  // Fix: 42bfc8c2 (#617)
  it("never carry a credential a worker error printed, wherever it sits in the text", () => {
    fc.assert(
      fc.property(
        fc.array(line, { maxLength: 4 }),
        credential,
        fc.array(line, { maxLength: 4 }),
        (before, { secret, printed }, after) => {
          const message = mapAgentRunMessageRow({
            created_at: "2026-09-06T12:00:00.000Z",
            id: "message",
            kind: "worker_error",
            message_md: [...before, printed, ...after].join("\n"),
          });
          expect(message?.kind).toBe("error");
          expect(message?.messageMd).not.toContain(secret);
        },
      ),
      { numRuns: 200 },
    );
  });
});

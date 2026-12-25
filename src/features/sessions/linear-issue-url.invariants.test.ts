import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createSessionPayloadSchema } from "./create";
import { getLinearUrlError } from "./create-session-dialog";

const either = <T>(usual: fc.Arbitrary<T>, other: fc.Arbitrary<T>) =>
  fc.oneof({ arbitrary: usual, weight: 3 }, { arbitrary: other, weight: 1 });
const valid = (arbitrary: fc.Arbitrary<string>) => arbitrary.map((text) => ({ ok: true, text }));
const invalid = (arbitrary: fc.Arbitrary<string>) => arbitrary.map((text) => ({ ok: false, text }));
const word = fc.stringMatching(/^[a-z]{2,8}$/);

const scheme = either(
  valid(fc.constantFrom("https", "http", "HTTPS")),
  invalid(fc.constantFrom("ftp", "linear", "ws")),
);
const host = either(
  valid(
    fc.oneof(
      fc.constantFrom("linear.app", "Linear.App"),
      word.map((sub) => `${sub}.linear.app`),
    ),
  ),
  invalid(
    fc.oneof(
      word.map((name) => `${name}linear.app`),
      word.map((name) => `linear.app.${name}`),
      fc.constant("linear.dev"),
    ),
  ),
);
const team = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,5}$/);
const issue = fc.tuple(team, fc.nat(9999)).map(([key, number]) => `${key}-${number}`);
const slug = fc.constantFrom("", "/", "/fix-the-sign-in", "/fix?tab=1", "?tab=1", "#comment");
const path = either(
  valid(fc.tuple(word, issue, slug).map(([org, key, end]) => `/${org}/issue/${key}${end}`)),
  invalid(
    fc.oneof(
      fc.constantFrom("", "/", "/settings/api", "/acme/issue", "/acme/issue/"),
      word.map((name) => `/acme/project/${name}`),
      fc.tuple(word, issue).map(([org, key]) => `/${org}/project/${key}`),
      fc.tuple(word, issue).map(([org, key]) => `/${org}/view/x?from=/issue/${key}`),
      fc.tuple(word, issue).map(([org, key]) => `/${org}/issue/${key}x`),
      team.map((key) => `/acme/issue/${key}`),
      fc.nat(99).map((number) => `/acme/issue/${number}`),
    ),
  ),
);

describe("a Linear link on a new session", () => {
  // Fix: dad890e4 (#323)
  it("is accepted by the API schema and by the form exactly when it is an http(s) linear.app address whose path names an issue", () => {
    fc.assert(
      fc.property(scheme, host, path, fc.constantFrom("", " "), (scheme, host, path, space) => {
        const linearIssueUrl = `${scheme.text}://${host.text}${path.text}${space}`;
        const names = scheme.ok && host.ok && path.ok;
        const accepted = createSessionPayloadSchema.safeParse({
          linearIssueUrl,
          promptMd: "Fix the sign-in",
          workspaceId: "00000000-0000-4000-8000-000000000001",
        }).success;
        expect({ api: accepted, form: getLinearUrlError(linearIssueUrl) === null }).toEqual({
          api: names,
          form: names,
        });
      }),
      { numRuns: 400 },
    );
  });
});

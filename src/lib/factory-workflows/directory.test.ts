import { expect, it } from "vitest";

import { parseWorkflowDirectoryQuery } from "./directory";

it.each([
  [120, false],
  [121, true],
])("answers a %i-character search (reset: %s)", (length, needsReset) => {
  const q = "a".repeat(length);
  expect(parseWorkflowDirectoryQuery({ q })).toEqual({
    q: needsReset ? undefined : q,
    after: undefined,
    needsReset,
  });
});

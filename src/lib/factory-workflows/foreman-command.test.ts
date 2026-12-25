import { expect, it } from "vitest";

import { parseForemanPlan } from "./foreman-command";

const route = {
  kind: "route",
  decision: {
    kind: "choose",
    destinationNodeId: "child.first",
    reason: "The accepted source is ready for this plan.",
    confidence: 0.9,
  },
} as const;
const delegate = {
  kind: "delegate",
  targetNodeId: "child.first",
  title: "Verify the isolated implementation",
  promptMd: "Implement the declared assigned scope. Preserve the parent's accepted source.",
} as const;
const envelope = (...commands: unknown[]) => JSON.stringify({ version: 1, commands });

it("preserves delegate intent and its matching route in the parsed plan", () => {
  expect(parseForemanPlan(envelope(route, delegate))).toEqual({
    status: "parsed",
    plan: { version: 1, commands: [route, delegate] },
  });
});

it("bounds Unicode titles by character count", () => {
  expect(parseForemanPlan(envelope(route, { ...delegate, title: "🧱".repeat(200) }))).toMatchObject(
    {
      status: "parsed",
    },
  );
  expect(parseForemanPlan(envelope(route, { ...delegate, title: "🧱".repeat(201) }))).toMatchObject(
    {
      status: "blocked",
      code: "invalid_plan",
    },
  );
});

it("admits a prompt at the character limit", () => {
  const work = { ...delegate, promptMd: "a".repeat(20_000) };
  expect(parseForemanPlan(envelope(route, work))).toMatchObject({ status: "parsed" });
});

it.each([
  [route, { ...delegate, executionGrantId: "broader-grant" }],
  [route, { ...delegate, parentSessionId: "other-root" }],
  [route, { ...delegate, definitionRevisionId: "new-profile" }],
  [route, { ...delegate, title: " " }],
  [route, { ...delegate, promptMd: "a".repeat(20_001) }],
  [route, { ...delegate, promptMd: "contains\u0000nul" }],
  [route, delegate, delegate],
  [delegate],
  [{ kind: "read_child", childRef: "child-1" }],
  [{ kind: "read_child", childRef: "child-1" }, route],
  [delegate, delegate],
  [{ kind: "approve", stage: "human-gate" }],
  [{ kind: "shell", command: "request from the work item" }],
])(
  "rejects unknown commands, authority fields, malformed work text and duplicate or unbounded children",
  (...commands) => {
    expect(parseForemanPlan(envelope(...commands))).toMatchObject({
      status: "blocked",
      code: "invalid_plan",
    });
  },
);

it("enforces byte bounds and preserves duplicate-key rejection at the JSON boundary", () => {
  expect(parseForemanPlan("🌍".repeat(7_000))).toEqual({
    status: "blocked",
    code: "plan_too_large",
  });
  expect(
    parseForemanPlan(
      '{"version":1,"version":1,"commands":[{"kind":"read_child","childRef":"child-1"}]}',
    ),
  ).toEqual({
    status: "blocked",
    code: "invalid_plan",
  });
});

it("rejects a combined delegate when its target does not match the proposed route", () => {
  expect(parseForemanPlan(envelope(route, { ...delegate, targetNodeId: "child.second" }))).toEqual({
    status: "blocked",
    code: "inconsistent_target",
  });
});

it("preserves the exact child reference in a route-first read plan", () => {
  const childRead = { kind: "read_child", childRef: "child-1" };
  expect(parseForemanPlan(envelope(route, childRead))).toEqual({
    status: "parsed",
    plan: { version: 1, commands: [route, childRead] },
  });
});

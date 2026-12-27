import { expect, it } from "vitest";

import { resolveAgentFactory } from "./agent-navigation";

const second = { id: "two", isDefault: false, name: "Second", status: "active" } as const;
const first = { ...second, id: "one", isDefault: true, name: "Default" };

it("matches an explicit ID in any case and never replaces an inaccessible or repeated one", () => {
  expect(resolveAgentFactory([second, first], "TWO")).toEqual({ kind: "factory", factory: second });
  expect(resolveAgentFactory([second], first.id)).toEqual({ kind: "unavailable" });
  expect(resolveAgentFactory([second, first], ["two", "one"])).toEqual({ kind: "unavailable" });
});

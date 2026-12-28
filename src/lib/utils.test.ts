import { expect, it } from "vitest";

import { toURLSearchParams } from "./utils";

it("keeps order, repeated parameters and empty values, and drops missing ones", () => {
  const search = { b: ["2", "1"], a: "", c: undefined, d: "x y" };
  expect(toURLSearchParams(search).toString()).toBe("b=2&b=1&a=&d=x+y");
});

import { expect, it } from "vitest";

import { databaseIntParam } from "./database-int-param";

it("reads a positive int4 and refuses anything else", () => {
  expect(databaseIntParam.parse("1")).toBe(1);
  expect(databaseIntParam.parse("2147483647")).toBe(2_147_483_647);
  for (const value of ["0", "01", "-1", "1.5", "1e3", "", "2147483648", "9".repeat(400)])
    expect(databaseIntParam.safeParse(value).success, value).toBe(false);
});

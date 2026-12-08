import { z } from "zod";

/**
 * A review comment's `fullDatabaseId` from GitHub GraphQL: a BigInt, sent as a
 * decimal string. Review comment ids passed 2^31, so the deprecated 32-bit
 * `databaseId` cannot carry them; every query reads this field instead.
 * Parsed to a positive safe integer; any other value reads as absent, so one
 * odd comment degrades to "undescribed" rather than failing the response.
 */
export const fullDatabaseIdSchema = z.unknown().transform((value) => {
  if (typeof value === "string" && !/^[1-9]\d{0,15}$/.test(value)) return null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
});

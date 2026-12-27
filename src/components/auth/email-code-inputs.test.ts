import { describe, expect, it } from "vitest";

import {
  getEmailCodeDigitUpdate,
  normalizeCompleteEmailCode,
} from "@/components/auth/email-code-inputs";

describe("normalizeCompleteEmailCode", () => {
  it.each(["52631", "5263167", "Code 526316 (2 of 3)", "abc", ""])(
    "does not treat ambiguous text as a complete code %#",
    (value) => {
      expect(normalizeCompleteEmailCode(value)).toBeNull();
    },
  );
});

describe("getEmailCodeDigitUpdate", () => {
  it("keeps partial multi-digit input anchored to the focused digit", () => {
    expect(getEmailCodeDigitUpdate(2, "526")).toEqual({
      digits: "526",
      startIndex: 2,
    });
  });

  it("truncates partial multi-digit input to the available inputs", () => {
    expect(getEmailCodeDigitUpdate(4, "526")).toEqual({
      digits: "52",
      startIndex: 4,
    });
  });

  it("ignores input without digits", () => {
    expect(getEmailCodeDigitUpdate(1, "abc")).toBeNull();
  });
});

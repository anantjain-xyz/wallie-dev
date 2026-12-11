import { describe, expect, it } from "vitest";

import {
  inReleaseLabel,
  pinRevisionLabel,
  releaseLabel,
} from "@/lib/factory-definitions/release-labels";

describe("release labels", () => {
  it("names a release by its activation number", () => {
    expect(releaseLabel(4)).toBe("Release #4");
  });

  it("says In release, with the number when it is known", () => {
    expect(inReleaseLabel(4)).toBe("In release #4");
    expect(inReleaseLabel()).toBe("In release");
    expect(inReleaseLabel(null)).toBe("In release");
  });

  it("names the destination tab on a page and stays short on a row", () => {
    expect(pinRevisionLabel(3, "page")).toBe("Pin revision 3 in Runtime & Releases");
    expect(pinRevisionLabel(3, "row")).toBe("Pin revision 3");
  });
});

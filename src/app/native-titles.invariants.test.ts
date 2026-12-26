import { expect, it } from "vitest";

import { jsxSites } from "./stylesheet.fixtures";

/** `input` shows its title as a validation hint; `iframe` needs one for its accessible name. */
const TITLED = ["input", "iframe"];

// Fix: 8a2d574e (#1183)
it("no HTML element, Button or Link in the shipped interface carries a native title, except input and iframe", () => {
  const sites = jsxSites().filter(({ tag }) => /^[a-z]/.test(tag) || /^(?:Button|Link)$/.test(tag));
  expect(sites.length).toBeGreaterThan(5000);
  expect(
    sites
      .filter(({ attributes, tag }) => attributes.includes("title") && !TITLED.includes(tag))
      .map(({ file, line, tag }) => `${file}:${line} <${tag} title>`),
  ).toEqual([]);
});

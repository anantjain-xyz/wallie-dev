import { stringify } from "node:querystring";

import { checkCustomRoutes } from "next/dist/lib/load-custom-routes";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination";
import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";
import { legacyRouteRedirects } from "./legacy-route-redirects";

// Resolves a request the way the Next.js router applies `redirects()` entries:
// strict path matching, then the destination with the request query copied over.
function redirectFor(url: string) {
  const { pathname, searchParams } = new URL(url, "https://wallie.test");
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    query[key] = values.length === 1 ? values[0] : values;
  }
  for (const redirect of legacyRouteRedirects) {
    const params = getPathMatch(redirect.source, { strict: true, removeUnnamedParams: true })(
      pathname,
    );
    if (!params) continue;
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: false,
      destination: redirect.destination,
      params,
      query,
    });
    const search = stringify(parsedDestination.query);
    return {
      permanent: redirect.permanent,
      location: `${parsedDestination.pathname}${search ? `?${search}` : ""}`,
    };
  }
  return undefined;
}

describe("legacy Factory page redirects", () => {
  it("are valid Next.js redirects registered in next.config", async () => {
    expect(() => checkCustomRoutes([...legacyRouteRedirects], "redirect")).not.toThrow();
    await expect(nextConfig.redirects?.()).resolves.toEqual(legacyRouteRedirects);
  });

  it.each([
    ["/w/acme/settings/automations", "/w/acme/automations"],
    [
      "/w/acme/settings/automations?factory=f-1&automation=rule&revision=r-2&mode=new",
      "/w/acme/automations?factory=f-1&automation=rule&revision=r-2&mode=new",
    ],
    [
      "/w/acme/settings/automations?factory=f-1&historyBefore=2026-01-01&historyBeforeId=h-1",
      "/w/acme/automations?factory=f-1&historyBefore=2026-01-01&historyBeforeId=h-1",
    ],
    ["/w/acme/settings/factory-definition", "/w/acme/definition"],
    [
      "/w/acme/settings/factory-definition?factory=f-1&draft=d-1&reviewActivation=3&test=t-1",
      "/w/acme/definition?factory=f-1&draft=d-1&reviewActivation=3&test=t-1",
    ],
    [
      "/w/acme/settings/factory-definition?factory=f-1&revision=r-1&activation=7&restoreFrom=6",
      "/w/acme/definition?factory=f-1&revision=r-1&activation=7&restoreFrom=6",
    ],
    [
      "/w/acme/settings/factory-definition?implementationAgent=two&scorerRevision=s&capabilityRepository=repo",
      "/w/acme/definition?implementationAgent=two&scorerRevision=s&capabilityRepository=repo",
    ],
    ["/w/acme/settings/factory-definition/nested/page", "/w/acme/definition/nested/page"],
    ["/w/acme/settings/automations?q=a&q=b", "/w/acme/automations?q=a&q=b"],
  ])("permanently redirects %s", (from, to) => {
    expect(redirectFor(from)).toEqual({ permanent: true, location: to });
  });

  it.each([
    "/w/acme/settings",
    "/w/acme/settings?category=advanced",
    "/w/acme/settings/automations-old",
    "/w/acme/automations",
    "/w/acme/definition",
    "/w/acme/settings/factory-definitions",
  ])("leaves %s alone", (pathname) => {
    expect(redirectFor(pathname)).toBeUndefined();
  });
});

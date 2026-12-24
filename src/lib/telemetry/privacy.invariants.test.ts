import { readdirSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { routeTemplateForPath, sanitizeTelemetryUrl } from "./privacy";

const appPages = join(process.cwd(), "src/app/w/[workspaceSlug]/(app)");
/** Every page of the Workspace area, as the path below /w/<slug>. */
const workspacePages = readdirSync(join(appPages, "workspace"), {
  encoding: "utf8",
  recursive: true,
})
  .filter((file) => /(?:^|\/)page\.tsx$/.test(file))
  .map((file) => join("workspace", file).replace(/\/page\.tsx$/, ""));

const slug = fc.oneof(
  fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,20}$/),
  fc.constantFrom("workspace", "members", "w", "settings", "sessions"),
);
const segment = fc.oneof(
  fc.stringMatching(/^[a-zA-Z0-9_-]{1,20}$/),
  fc.constantFrom(...workspacePages.map((page) => page.split("/").at(-1)!)),
);

describe("telemetry routes of the Workspace area", () => {
  // Fix: 4fc30fdf (#1226)
  it("reports every Workspace area page as its own template for every workspace slug", () => {
    expect(workspacePages.length).toBeGreaterThan(1);
    for (const page of workspacePages) {
      fc.assert(
        fc.property(slug, fc.webQueryParameters(), (workspace, query) => {
          const template = `/w/[workspaceSlug]/${page}`;
          expect(routeTemplateForPath(`/w/${workspace}/${page}`)).toBe(template);
          expect(sanitizeTelemetryUrl(`https://wallie.dev/w/${workspace}/${page}?${query}`)).toBe(
            `https://wallie.dev${template}`,
          );
        }),
        { numRuns: 30 },
      );
    }
  });

  it("redacts every other path below the Workspace area", () => {
    fc.assert(
      fc.property(slug, fc.array(segment, { minLength: 1, maxLength: 3 }), (workspace, rest) => {
        fc.pre(!workspacePages.includes(["workspace", ...rest].join("/")));
        expect(routeTemplateForPath(`/w/${workspace}/workspace/${rest.join("/")}`)).toBe(
          "/redacted",
        );
      }),
    );
  });
});

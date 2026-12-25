import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ access: vi.fn(), disconnect: vi.fn() }));
vi.mock("@/lib/app-url", () => ({ resolveAppOrigin: () => "https://wallie.test" }));
vi.mock("@/features/github/service", () => ({
  disconnectGitHubInstallationForWorkspace: mocked.disconnect,
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));

import { githubReturnFeedback } from "@/features/github/connection-presentation";

import { POST as disconnect } from "./disconnect/route";
import { POST as link } from "./link/route";

const origin = "https://wallie.test";
const page = "/w/acme/workspace/integrations";
const forms = { disconnect, link };

/** Pages of the app a form can be posted from, some still showing an earlier result. */
const appPage = fc
  .tuple(
    fc.constantFrom(page, "/w/acme/onboarding"),
    fc.constantFrom("", "?step=github", "?github=link_failed&reason=authorization_failed"),
  )
  .map(([path, search]) => `${path}${search}`);
const elsewhere = fc.constantFrom(
  undefined,
  "not a url",
  "https://attacker.invalid/w/acme",
  "https://wallie.test.attacker.invalid/",
  "http://wallie.test/w/acme",
);

function post(form: keyof typeof forms, workspaceId: string, referer: string | undefined) {
  return forms[form](
    new Request(`${origin}/api/github/${form}`, {
      body: new URLSearchParams({ installationId: "71", workspaceId }),
      headers: { Origin: origin, ...(referer ? { Referer: referer } : {}) },
      method: "POST",
    }),
  );
}

afterEach(() => vi.clearAllMocks());

describe("a refused GitHub form post", () => {
  it("always sends the browser to a page of this app that says what happened, and never changes anything", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("disconnect" as const, "link" as const),
        fc.constantFrom("malformed" as const, 400, 401, 403, 404, 409),
        fc.oneof(
          appPage.map((path) => ({ path, referer: `${origin}${path}` })),
          fc.constant({ path: "//attacker.invalid/x", referer: `${origin}//attacker.invalid/x` }),
          elsewhere.map((referer) => ({ path: null, referer })),
        ),
        async (form, refusal, { path, referer }) => {
          mocked.access.mockResolvedValue({ ok: false, status: refusal, error: "Refused." });
          const workspaceId =
            refusal === "malformed" ? "nope" : "22222222-2222-4222-8222-222222222222";
          const response = await post(form, workspaceId, referer);

          expect({ body: await response.text(), status: response.status }).toEqual({
            body: "",
            status: 303,
          });
          expect(response.headers.get("cache-control")).toBe("no-store");
          expect(mocked.disconnect).not.toHaveBeenCalled();
          const location = new URL(response.headers.get("location")!);
          expect(location.origin).toBe(origin);
          if (refusal === 401) {
            expect(location.pathname).toBe("/login");
            expect(location.searchParams.get("next")).toBe(path ?? "/");
            return;
          }
          // A workspace that is gone has no page to return to.
          const from = new URL(`${origin}${refusal === 404 || !path ? "/" : path}`);
          expect(location.pathname).toBe(from.pathname);
          expect(location.searchParams.get("step")).toBe(from.searchParams.get("step"));
          expect(location.searchParams.get("reason")).toBeNull();
          expect(githubReturnFeedback(location.searchParams.get("github"), null)?.text).toMatch(
            refusal === 403 ? /Only workspace owners and admins/ : /nothing changed/,
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});

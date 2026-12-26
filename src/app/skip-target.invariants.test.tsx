// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";

import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SplashShell } from "@/components/auth/splash-shell";
import { LandingPage } from "@/components/landing/landing-page";

import { DocsPage } from "./docs/docs-page";
import ErrorPage from "./error";
import NotFoundPage from "./not-found";
import AuthorizeLayout from "./oauth/authorize/layout";
import RecoveryPage from "./recovery/page";
import { jsxSites } from "./stylesheet.fixtures";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/supabase/recovery-session", () => ({
  readRecoverySessionState: async () => "signed_out",
}));

afterEach(cleanup);

const child = <a href="/first">First</a>;
/** Every signed-out page, by the file that sets its skip target. */
const publicPages: Record<string, () => ReactNode | Promise<ReactNode>> = {
  "src/app/docs/docs-page.tsx": () => <DocsPage path="/docs">{child}</DocsPage>,
  "src/app/error.tsx": () => <ErrorPage reset={() => {}} />,
  "src/app/not-found.tsx": () => NotFoundPage(),
  "src/app/oauth/authorize/layout.tsx": () => <AuthorizeLayout>{child}</AuthorizeLayout>,
  "src/app/recovery/page.tsx": () => RecoveryPage({ searchParams: Promise.resolve({}) }),
  "src/components/auth/splash-shell.tsx": () => <SplashShell>{child}</SplashShell>,
  "src/components/landing/landing-page.tsx": () => <LandingPage />,
};
const signedInShells = [
  "src/app/onboarding/workspace/page.tsx",
  "src/components/app-shell/shell-header.tsx",
  "src/features/onboarding/onboarding-loading.tsx",
  "src/features/onboarding/onboarding-page-client.tsx",
];

// Fix: 37dd02fc (#813)
it("can take focus on every page, signed in or out", () => {
  const targets = jsxSites().filter(
    ({ file, literal }) => literal("id") === "main-content" && !file.endsWith("-showcase.tsx"),
  );
  expect(targets).toHaveLength(Object.keys(publicPages).length + signedInShells.length);
  expect(
    targets.filter(({ expression }) => expression("tabIndex") !== "-1").map(({ file }) => file),
  ).toEqual([]);
});

describe("skip link target on signed-out pages", () => {
  it("covers every signed-out page that sets the target", () => {
    const files = readdirSync("src", { encoding: "utf8", recursive: true })
      .map((file) => `src/${file}`)
      .filter(
        (file) =>
          file.endsWith(".tsx") &&
          !/\.test\.tsx$|-showcase\.tsx$|^src\/app\/dev\//.test(file) &&
          /\bid="main-content"/.test(readFileSync(file, "utf8")),
      );
    expect(files.sort()).toEqual([...Object.keys(publicPages), ...signedInShells].sort());
  });

  // Fix: 37dd02fc (#813)
  it.each(Object.entries(publicPages))(
    "is one focusable main landmark after the header, so Tab goes on into the content: %s",
    async (_, page) => {
      const user = userEvent.setup();
      const { container } = render(
        <>
          <a href="#main-content">Skip to main content</a>
          {await page()}
        </>,
      );
      const targets = container.querySelectorAll<HTMLElement>("#main-content");
      expect(targets).toHaveLength(1);
      const [target] = targets;

      // Following the skip link moves focus to the target, if the target can take it.
      container.querySelector<HTMLElement>('[href="#main-content"]')!.focus();
      target.focus();
      await user.tab();
      const next = document.activeElement;
      expect(next?.closest("header, footer")?.outerHTML.slice(0, 80), "Tab lands in").toBe(
        undefined,
      );
      expect(target.contains(next) && next !== target).toBe(true);

      expect(target.tagName).toBe("MAIN");
      // A heading group inside the content may be a header; one with links is navigation.
      for (const link of container.querySelectorAll("header a, header button, nav a")) {
        expect(target.contains(link), `${link.textContent} is inside the skip target`).toBe(false);
        expect(
          link.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING,
          `${link.textContent} comes before the skip target`,
        ).toBeTruthy();
      }
    },
  );
});

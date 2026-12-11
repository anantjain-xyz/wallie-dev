// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import RootErrorPage from "@/app/error";
import WorkspaceErrorPage from "@/app/w/[workspaceSlug]/(app)/error";
import { PageFailure } from "./page-failure";
const mocked = vi.hoisted(() => ({ refresh: vi.fn(), pathname: "/w/acme/sessions", returnTo: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => mocked,
  useParams: () => ({ workspaceSlug: "acme" }),
  usePathname: () => mocked.pathname,
  useSearchParams: () => new URLSearchParams({ returnTo: mocked.returnTo }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocked.pathname = "/w/acme/sessions";
  mocked.returnTo = "";
});
it("retries errors and keeps the workspace return destination", () => {
  const reset = vi.fn();
  render(
    <PageFailure reset={reset} returnHref="/w/acme/sessions" returnLabel="Back to sessions" />,
  );
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  expect(screen.queryByText("Try loading the page again.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledTimes(1);
  expect(mocked.refresh).toHaveBeenCalledTimes(1);
  const back = screen.getByRole("link", { name: "Back to sessions" });
  expect(back.getAttribute("href")).toBe("/w/acme/sessions");
  expect(back.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
});

it("keeps the public support action a plain link, not a back link", () => {
  render(<RootErrorPage reset={vi.fn()} />);
  const help = screen.getByRole("link", { name: "Get help with a Wallie link" });
  expect(help.getAttribute("href")).toBe("/recovery");
  expect(help.querySelector("svg")).toBeNull();
});

it("supports a route-owned failure title without replacing shared recovery actions", () => {
  render(
    <PageFailure
      reset={vi.fn()}
      returnHref="/w/acme/analytics"
      returnLabel="Back to analytics"
      title="Analytics couldn’t load"
    />,
  );
  const heading = screen.getByRole("heading", { level: 1, name: "Analytics couldn’t load" });
  expect(document.activeElement).toBe(heading);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Back to analytics" }).getAttribute("href")).toBe(
    "/w/acme/analytics",
  );
});

it("returns unavailable detail to its task and keeps supported browse filters", () => {
  mocked.pathname = "/w/acme/benchmarks/suite/comparisons/experiment";
  const view = render(<WorkspaceErrorPage reset={vi.fn()} />);
  expect(screen.getByRole("link", { name: "Back to benchmarks" }).getAttribute("href")).toBe(
    "/w/acme/benchmarks",
  );
  mocked.pathname = "/w/acme/sessions/42";
  mocked.returnTo = "/w/acme/sessions?scope=archived&q=milestone&create=1";
  view.rerender(<WorkspaceErrorPage reset={vi.fn()} />);
  expect(screen.getByRole("link", { name: "Back to sessions" }).getAttribute("href")).toBe(
    "/w/acme/sessions?scope=archived&q=milestone",
  );
});
it("does not reveal whether unavailable content exists or offer a false retry", () => {
  render(<PageFailure notFound />);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This page isn’t available");
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("link").getAttribute("href")).toBe("/");
});

it("offers a different destination when the session list itself fails", () => {
  const view = render(<WorkspaceErrorPage reset={vi.fn()} />);
  expect(screen.getByRole("link", { name: "Back to sessions board" }).getAttribute("href")).toBe(
    "/w/acme",
  );
  mocked.pathname = "/w/acme/sessions/1";
  view.rerender(<WorkspaceErrorPage reset={vi.fn()} />);
  expect(screen.getByRole("link", { name: "Back to sessions" }).getAttribute("href")).toBe(
    "/w/acme/sessions",
  );
});

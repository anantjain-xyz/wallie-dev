// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceOnboardingForm } from "./workspace-onboarding-form";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

type Outcome = { body: unknown; status: number } | "network error";

const slugPreview = () => Promise.resolve(new Response(null, { status: 503 }));
let settle: (outcome: Outcome) => void;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  // The server answers when the test says so; a string body is sent as it is.
  fetchMock.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        settle = (outcome) => {
          if (outcome === "network error") return reject(new TypeError("Failed to fetch"));
          const { body, status } = outcome;
          const text = typeof body === "string" ? body : JSON.stringify(body);
          resolve(new Response([204, 205, 304].includes(status) ? null : text, { status }));
        };
      }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openForm(name: string) {
  cleanup();
  vi.clearAllMocks();
  render(<WorkspaceOnboardingForm appHost="wallie.dev" previewSlug={slugPreview} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
    target: { value: name },
  });
}

const submit = () =>
  act(async () => {
    fireEvent.submit(document.querySelector("form")!);
  });

const answer = (outcome: Outcome) =>
  act(async () => {
    settle(outcome);
    // Reading the body takes a few turns of the event loop.
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  });

const workspaceName = fc.stringMatching(/^[A-Z][a-z]{0,12}( [A-Z][a-z]{0,12})?$/);
const slug = fc.stringMatching(/^[a-z0-9]{1,8}(-[a-z0-9]{1,8})?$/);
const receipt = slug.map((value) => ({
  redirectTo: `/w/${value}/onboarding`,
  workspace: { slug: value },
}));

const rejected: fc.Arbitrary<Outcome> = fc.record({
  body: fc.oneof(fc.constant({ error: "No" }), fc.constant("not json"), receipt),
  status: fc.constantFrom(400, 409),
});
const signedOut: Outcome = { body: { error: "Sign in" }, status: 401 };
/** A 201 whose body does not prove which workspace exists, though it may name a destination. */
const unprovenCreation: fc.Arbitrary<Outcome> = fc
  .oneof(
    fc.constantFrom("", "not json", null, [], {}),
    receipt.map(({ redirectTo }) => ({ redirectTo })),
    receipt.map(({ workspace }) => ({ workspace })),
    fc.tuple(receipt, fc.constantFrom("Two Words", "UPPER", "-", "a/b", "")).map(([body, bad]) => ({
      redirectTo: `/w/${bad}/onboarding`,
      workspace: { ...body.workspace, slug: bad },
    })),
    fc
      .tuple(receipt, fc.constantFrom("/", "/w/other-place/onboarding", "https://evil.test/w/a"))
      .map(([body, redirectTo]) => ({ ...body, redirectTo })),
  )
  .map((body) => ({ body, status: 201 }));
/** Neither a creation nor a refusal, so the workspace may or may not exist. */
const otherAnswer: fc.Arbitrary<Outcome> = fc.oneof(
  fc.constant<Outcome>("network error"),
  fc.record({
    body: fc.oneof(receipt, fc.constant({ error: "No" }), fc.constant("")),
    status: fc.oneof(
      fc.constantFrom(500, 502, 503, 504, 200, 202, 204, 403, 404, 408, 422, 429),
      fc.integer({ max: 599, min: 200 }).filter((code) => ![201, 400, 401, 409].includes(code)),
    ),
  }),
);
/** Another success, with everything a 201 answer needs. */
const otherSuccess: fc.Arbitrary<Outcome> = fc.record({
  body: receipt,
  status: fc.constantFrom(200, 202, 203, 206),
});
const createCalls = () => fetchMock.mock.calls.filter(([url]) => url === "/api/workspaces").length;

describe("WorkspaceOnboardingForm", () => {
  // Fix: 07fec74d (#267)
  it("stays busy and sends nothing more until the create request settles, then says so when it did not succeed", async () => {
    await fc.assert(
      fc.asyncProperty(
        workspaceName,
        fc.oneof(
          rejected,
          unprovenCreation,
          otherAnswer,
          fc.constant(signedOut),
          fc.record({ body: receipt, status: fc.constant(201) }),
          fc.constant<Outcome>("network error"),
        ),
        fc.array(fc.constantFrom("wait", "submit"), { maxLength: 4 }),
        async (name, outcome, meanwhile) => {
          openForm(name);
          await submit();
          for (const step of ["wait", ...meanwhile]) {
            if (step === "submit") await submit();
            else await act(async () => new Promise((resolve) => setImmediate(resolve)));
            const button = screen.getByRole("button", { name: "Creating…" }) as HTMLButtonElement;
            expect(button.disabled).toBe(true);
            expect(createCalls()).toBe(1);
            expect(screen.queryByRole("alert")).toBeNull();
          }
          await answer(outcome);
          if (router.replace.mock.calls.length > 0) return;
          expect(screen.queryByRole("alert")?.textContent).toMatch(/workspace|address/);
          expect(screen.queryByRole("button", { name: "Creating…" })).toBeNull();
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: a38e7ac1 (#924)
  it("sends no second create request after any answer except a 400 or 409 refusal", async () => {
    await fc.assert(
      fc.asyncProperty(
        workspaceName,
        fc.oneof(
          otherAnswer.map((outcome) => ({ outcome, resend: false })),
          unprovenCreation.map((outcome) => ({ outcome, resend: false })),
          fc.constant({ outcome: signedOut, resend: false }),
          rejected.map((outcome) => ({ outcome, resend: true })),
        ),
        async (name, { outcome, resend }) => {
          openForm(name);
          await submit();
          await answer(outcome);
          await submit();
          expect(createCalls()).toBe(resend ? 2 : 1);
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: a38e7ac1 (#924)
  it("opens the new workspace exactly when a 201 answer names it and its own setup page", async () => {
    await fc.assert(
      fc.asyncProperty(
        workspaceName,
        fc.oneof(
          {
            arbitrary: unprovenCreation.map((outcome) => ({ destination: null, outcome })),
            weight: 3,
          },
          fc
            .oneof(otherAnswer, rejected, fc.constant(signedOut))
            .map((outcome) => ({ destination: null, outcome })),
          otherSuccess.map((outcome) => ({ destination: null, outcome })),
          receipt.map((body) => ({
            destination: body.redirectTo,
            outcome: { body, status: 201 },
          })),
        ),
        async (name, { destination, outcome }) => {
          openForm(name);
          await submit();
          await answer(outcome);
          // Whoever is signed out goes to sign in, which is no workspace.
          const opened = router.replace.mock.calls.filter(([to]) => !/^\/login\b/.test(to));
          expect(opened).toEqual(destination ? [[destination]] : []);
        },
      ),
      { numRuns: 40 },
    );
  });
});

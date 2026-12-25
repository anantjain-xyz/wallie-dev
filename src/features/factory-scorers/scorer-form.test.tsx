// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { ScorerDraftGuard } from "@/features/factory-scorers/scorer-draft-guard";
import { ScorerFactorySelector } from "@/features/factory-scorers/scorer-factory-selector";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import type { FactoryScorerDefinition } from "@/lib/factory-scorers/contracts";
import { factoryScorerPresets } from "@/lib/factory-scorers/presets";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/w/acme/scorers",
  useSearchParams: () => new URLSearchParams("preset=verification-v1&q=invoice"),
}));

const workspaceId = "9f300000-0000-4000-8000-000000000001";
const factoryId = "9f300000-0000-4000-8000-000000000002";
const scorerId = "9f300000-0000-4000-8000-000000000003";
const revisionId = "9f300000-0000-4000-8000-000000000004";
const props = { workspaceId, factoryId, factoryLabel: "Invoices", workspaceSlug: "acme" };
const scorerHref = `/w/acme/scorers/${scorerId}?factory=${factoryId}`;
const api = `/api/workspaces/${workspaceId}/factories/${factoryId}/scorers`;
const original: FactoryScorerDefinition = {
  schemaVersion: 1,
  rubric: "Does the diff cover the acceptance criteria?",
  requiredEvidence: ["code_diff"],
  scoring: { kind: "boolean", passValue: true },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

it("validates numeric thresholds locally and creates the exact valid rubric", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { definition } = JSON.parse(String(init.body));
    return Response.json(
      {
        revision: {
          id: revisionId,
          scorer_id: scorerId,
          revision_number: 1,
          definition,
          created_at: "2026-11-19T23:00:00Z",
        },
      },
      { status: 201 },
    );
  });
  vi.stubGlobal("fetch", fetch);
  render(<ScorerForm {...props} draft={{ kind: "create" }} />);
  expect(screen.getByRole("heading", { name: "Name" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Save" })).toBeVisible();
  for (const [name, value] of [
    ["Scorer name", "Change quality"],
    ["Identifier", "change-quality"],
    ["Rubric", original.rubric],
  ]) {
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  }
  fireEvent.click(screen.getByRole("combobox", { name: "Score scale" }));
  fireEvent.click(screen.getByRole("option", { name: "Numeric" }));
  for (const [name, value] of [
    ["Minimum score", "0"],
    ["Maximum score", "10"],
    ["Pass threshold", "8"],
    ["Fail threshold", "8"],
  ]) {
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  }
  fireEvent.click(screen.getByRole("checkbox", { name: "Code diff" }));
  // The preview states no rules the save would reject.
  expect(screen.getAllByText("Set a fail threshold below 8")).toHaveLength(2);
  expect(screen.queryByText("Score of 8 or below")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check rubric" }));
  expect(screen.getByLabelText("Fail threshold")).toHaveFocus();
  expect(screen.getByLabelText("Fail threshold")).toHaveAccessibleDescription(
    /below the pass threshold/,
  );
  expect(screen.getByText(/A score can’t count as both pass and fail/)).toBeVisible();
  expect(screen.queryByText("Fix the highlighted fields.")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("Fail threshold"), { target: { value: "4" } });
  expect(screen.getByText("Score between 4 and 8")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Check rubric" }));
  expect(screen.getByRole("status")).toHaveTextContent(
    "Rubric settings are valid. No runs were evaluated.",
  );
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create scorer" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith(`${scorerHref}&published=${revisionId}`));
  expect(fetch.mock.calls[0]?.[0]).toBe(api);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({
    name: "Change quality",
    slug: "change-quality",
    definition: {
      ...original,
      scoring: {
        kind: "numeric",
        min: 0,
        max: 10,
        direction: "higher_is_better",
        passThreshold: 8,
        failThreshold: 4,
      },
    },
  });
});

it("keeps a stale rubric draft and requires a reload before another save", async () => {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
    Response.json(
      { error: "The scorer changed. Reload before publishing.", code: "stale_revision" },
      { status: 409 },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  render(
    <PortalRootProvider>
      <ScorerDraftGuard factoryId={props.factoryId}>
        <ScorerForm
          {...props}
          draft={{ kind: "revise", scorerId, expectedRevisionNumber: 1, definition: original }}
        />
      </ScorerDraftGuard>
    </PortalRootProvider>,
  );
  const rubric = screen.getByRole("textbox", { name: "Rubric" });
  fireEvent.change(rubric, { target: { value: "Preserve my edits." } });
  const publish = screen.getByRole("button", { name: "Save revision" });
  fireEvent.click(publish);
  expect(await screen.findByRole("alert")).toHaveTextContent("Another revision was saved.");
  expect(rubric).toHaveValue("Preserve my edits.");
  expect(publish).toBeDisabled();
  expect(screen.getByRole("link", { name: "Reload latest revision" })).toHaveAttribute(
    "href",
    scorerHref,
  );
  fireEvent.click(screen.getByRole("link", { name: "Reload latest revision" }));
  expect(screen.getByRole("alertdialog")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(rubric).toHaveValue("Preserve my edits.");
  fireEvent.click(screen.getByRole("button", { name: "Copy edits" }));
  await screen.findByText("Rubric edits copied, including both score scales.");
  expect(JSON.parse(writeText.mock.calls[0]?.[0])).toMatchObject({
    rubric: "Preserve my edits.",
    scale: "boolean",
    passValue: "true",
  });
  expect(fetch.mock.calls[0]?.[0]).toBe(`${api}/${scorerId}/revisions`);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({
    expectedRevisionNumber: 1,
    definition: { ...original, rubric: "Preserve my edits." },
  });
  expect(push).not.toHaveBeenCalled();
});

it("allows saving again once the form takes up the revision that caused a conflict", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { error: "The scorer changed. Reload before saving.", code: "stale_revision" },
        { status: 409 },
      ),
    ),
  );
  const form = (expectedRevisionNumber: number, definition: FactoryScorerDefinition) => (
    <PortalRootProvider>
      <ScorerDraftGuard factoryId={props.factoryId}>
        <ScorerForm
          {...props}
          draft={{ kind: "revise", scorerId, expectedRevisionNumber, definition }}
        />
      </ScorerDraftGuard>
    </PortalRootProvider>
  );
  const { rerender } = render(form(1, original));
  const rubric = screen.getByRole("textbox", { name: "Rubric" });
  fireEvent.change(rubric, { target: { value: "Edited." } });
  fireEvent.click(screen.getByRole("button", { name: "Save revision" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Another revision was saved.");

  fireEvent.change(rubric, { target: { value: original.rubric } });
  rerender(form(2, { ...original, rubric: "Saved by someone else." }));
  expect(rubric).toHaveValue("Saved by someone else.");
  fireEvent.change(rubric, { target: { value: "Edited from revision 2." } });
  expect(screen.getByRole("button", { name: "Save revision" })).toBeEnabled();
  expect(screen.queryByRole("link", { name: "Reload latest revision" })).toBeNull();
});

it("checks the exact saved revision after a malformed receipt and keeps the submitted rubric", async () => {
  const text = "Verify the next illustration caption.";
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ revision: { unexpected: true } }, { status: 201 }))
    .mockResolvedValueOnce(
      Response.json({
        revision: {
          id: revisionId,
          scorer_id: scorerId,
          revision_number: 2,
          definition: { ...original, rubric: text },
          created_at: "2026-11-19T23:00:00Z",
        },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  render(
    <ScorerForm
      {...props}
      draft={{ kind: "revise", scorerId, definition: original, expectedRevisionNumber: 1 }}
    />,
  );
  const rubric = screen.getByRole("textbox", { name: "Rubric" });
  fireEvent.change(rubric, { target: { value: text } });
  const publish = screen.getByRole("button", { name: "Save revision" });
  fireEvent.click(publish);
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t confirm the saved revision");
  expect(publish).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Check saved rubric" }));
  expect(await screen.findByRole("link", { name: /View matching revision/ })).toHaveAttribute(
    "href",
    `${scorerHref}&revision=${revisionId}`,
  );
  expect(rubric).toHaveValue(text);
  expect(push).not.toHaveBeenCalled();
  const revisions = `${api}/${scorerId}/revisions`;
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
    [revisions, "POST"],
    [`${revisions}?revisionNumber=2`, "GET"],
  ]);
});

it("does not retry an unconfirmed rubric with a server-generated identifier", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValue(new TypeError("connection reset"));
  vi.stubGlobal("fetch", fetch);
  render(<ScorerForm {...props} draft={{ kind: "create" }} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Scorer name" }), {
    target: { value: "Sketch check" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Rubric" }), {
    target: { value: original.rubric },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Code diff" }));
  const publish = screen.getByRole("button", { name: "Create scorer" });
  fireEvent.click(publish);
  const recovery = await screen.findByRole("link", { name: /Find scorer in this factory/ });
  expect(recovery).toHaveAttribute("href", `/w/acme/scorers?factory=${factoryId}&q=Sketch+check`);
  expect(publish).toBeDisabled();
  expect(fetch).toHaveBeenCalledOnce();
});

it("preserves both scales and confirms restore or a factory switch only for a dirty draft", () => {
  const preset = factoryScorerPresets.correctness;
  const secondFactoryId = "9f300000-0000-4000-8000-000000000006";
  render(
    <PortalRootProvider>
      <ScorerDraftGuard factoryId={props.factoryId}>
        <ScorerFactorySelector
          selectedValue={factoryId}
          factories={[
            {
              id: factoryId,
              name: "Invoices",
              slug: "invoices",
              isDefault: true,
              status: "active",
            },
            {
              id: secondFactoryId,
              name: "Invoices",
              slug: "invoices-qa",
              isDefault: false,
              status: "active",
            },
          ]}
        />
        <ScorerForm {...props} draft={{ kind: "create", preset }} />
      </ScorerDraftGuard>
    </PortalRootProvider>,
  );
  const restore = screen.getByRole("button", { name: "Reset to preset" });
  fireEvent.click(restore);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  function choose(field: string, option: string) {
    fireEvent.click(screen.getByRole("combobox", { name: field }));
    fireEvent.click(screen.getByRole("option", { name: option }));
  }
  choose("Passing value", "False");
  choose("Score scale", "Numeric");
  fireEvent.change(screen.getByLabelText("Minimum score"), { target: { value: "4" } });
  choose("Better score", "Lower");
  choose("Score scale", "Boolean");
  expect(screen.getByRole("combobox", { name: "Passing value" })).toHaveTextContent("False");
  choose("Score scale", "Numeric");
  expect(screen.getByLabelText("Minimum score")).toHaveValue(4);
  expect(screen.getByRole("combobox", { name: "Better score" })).toHaveTextContent("Lower");
  choose("Factory", "Invoices · invoices-qa");
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(restore);
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.getByRole("combobox", { name: "Passing value" })).toHaveTextContent("True");
  choose("Factory", "Invoices · invoices-qa");
  expect(push).toHaveBeenCalledWith(`/w/acme/scorers?factory=${secondFactoryId}`, {
    scroll: false,
  });
});

it("focuses and keeps a custom identifier after a collision", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: "Duplicate identifier.", code: "identifier_in_use" }, { status: 409 }),
    ),
  );
  render(
    <ScorerForm {...props} draft={{ kind: "create", preset: factoryScorerPresets.correctness }} />,
  );
  const slug = screen.getByLabelText("Identifier");
  fireEvent.change(slug, { target: { value: "my-scorer" } });
  fireEvent.click(screen.getByLabelText("Scorer name"));
  fireEvent.click(screen.getByRole("button", { name: "Create scorer" }));
  await waitFor(() => expect(slug).toHaveFocus());
  expect(slug).toHaveValue("my-scorer");
  expect(slug).toHaveAccessibleDescription(/already in use/);
  expect(push).not.toHaveBeenCalled();
});

it("previews the identifier the server generates from the name", () => {
  render(<ScorerForm {...props} draft={{ kind: "create" }} />);
  const name = screen.getByLabelText("Scorer name");
  const slug = screen.getByLabelText("Identifier");
  for (const [value, expected] of [
    ["Café review", "cafe-review"],
    [`${"a".repeat(59)} b`, "a".repeat(59)],
    ["¿¡", "scorer"],
  ] as const) {
    fireEvent.change(name, { target: { value } });
    expect(slug).toHaveAttribute("placeholder", expected);
  }
  fireEvent.change(name, { target: { value: "  " } });
  expect(slug).not.toHaveAttribute("placeholder");
});

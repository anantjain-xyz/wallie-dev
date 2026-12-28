// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LinearConnectorPolicies } from "./linear-policies";
import type { ConnectorResource } from "./resources";

const id = (slot: number) => `68300000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const factoryEndpoint = "/api/workspaces/w/factories/f";
const resource: ConnectorResource = {
  id: id(1),
  installationId: id(2),
  provider: "linear",
  kind: "project",
  externalId: id(3),
  label: "Demo work",
  mappingRevision: 4,
  enabled: true,
  connectionStatus: "connected",
  githubRequests: [],
};
const listed = (from: number, name: string) =>
  [0, 1, 2].map((index) => ({ id: id(from + index), label: `${name} ${index}` }));
const states = listed(10, "Status");
const labels = listed(20, "Label");
/** A status and a label that were saved earlier and that Linear no longer lists. */
const goneState = id(19);
const goneLabel = id(29);

type Filters = { stateIds: string[]; labelId: string | null };
type Command = { enabled: boolean; stateIds: string[]; labelId?: string };

/** Serves the policy routes. `answer` can replace the answer to a policy read. */
function serve(saved: Filters, answer?: (url: string) => Response | null | undefined) {
  const writes: Command[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ revision: writes.length + 2 });
    }
    if (url.includes("/linear-")) {
      const replaced = answer?.(url);
      if (replaced === null) throw new TypeError("Failed to fetch");
      if (replaced) return replaced;
      return Response.json(
        url.includes("/linear-discovery/")
          ? { revision: 2, mappingRevision: 4, enabled: true, serviceActorId: null, ...saved }
          : { revision: 2, mappingRevision: 4, commentsEnabled: true, statusMapping: null },
      );
    }
    const kind = new URL(url, "https://wallie.test").searchParams.get("kind");
    return Response.json({
      provider: "linear",
      kind,
      tenant: { id: id(4), label: "Demo organization" },
      nextCursor: null,
      resources: kind === "state" ? states : labels,
    });
  });
  return writes;
}

async function openPolicies() {
  render(
    <LinearConnectorPolicies
      factoryEndpoint={factoryEndpoint}
      onChanged={() => undefined}
      resource={resource}
    />,
  );
  await act(async () => {
    const details = screen.getByText("Linear routing and outcomes").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
  });
}

const click = (element: Element) => act(async () => void fireEvent.click(element));
const enabledBox = () =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: "Start sessions from matching issues" });
const submit = () =>
  click(screen.getByRole("button", { name: /^(Save issue rules|Turn off issue intake)$/ }));

/** Leaves the form showing exactly these filters. */
async function draft({ stateIds, labelId }: Filters) {
  const group = within(screen.getByRole("group", { name: "Linear statuses" }));
  await click(group.getByRole("button", { name: /^Linear statuses/, expanded: false }));
  for (const box of group.getAllByRole<HTMLInputElement>("checkbox")) {
    const state = states.find(({ label }) => label === box.getAttribute("aria-label"));
    if (box.checked !== Boolean(state && stateIds.includes(state.id))) await click(box);
  }
  await click(group.getByRole("button", { name: /^Linear statuses/ }));
  await click(screen.getByRole("combobox", { name: "Issue label (optional)" }));
  const label = labels.find((item) => item.id === labelId)?.label ?? "No label filter";
  await click(within(screen.getByRole("listbox")).getByRole("option", { name: label }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LinearConnectorPolicies", () => {
  const listedStates = fc.subarray(
    states.map((state) => state.id),
    { minLength: 1 },
  );
  const listedLabel = fc.constantFrom(null, ...labels.map((label) => label.id));
  const saved = fc.record<Filters>({
    stateIds: fc.oneof(
      listedStates,
      listedStates.map((ids) => [...ids, goneState]),
    ),
    labelId: fc.oneof(listedLabel, fc.constant(goneLabel)),
  });
  const valid = fc.record<Filters>({ stateIds: listedStates, labelId: listedLabel });
  /** No status at all is a draft that can't be saved. */
  const unsaved = fc.oneof(
    valid,
    fc.record<Filters>({ stateIds: fc.constant([]), labelId: listedLabel }),
  );

  // Fix: be866a24 (#817)
  it("turns intake off with the last saved filters, whatever the unsaved ones are", async () => {
    await fc.assert(
      fc.asyncProperty(saved, fc.option(valid), unsaved, async (initial, savedLater, edits) => {
        const writes = serve(initial);
        await openPolicies();
        try {
          await screen.findByRole("heading", { name: "Incoming issues" });
          if (savedLater) {
            await draft(savedLater);
            await submit();
            expect(writes).toHaveLength(1);
          }
          await draft(edits);
          await click(enabledBox());
          await submit();

          const last = savedLater ?? initial;
          const sent = writes[savedLater ? 1 : 0];
          expect(sent && { ...sent, stateIds: [...sent.stateIds].sort() }).toMatchObject({
            enabled: false,
            stateIds: [...last.stateIds].sort(),
          });
          expect(sent.labelId ?? null).toBe(last.labelId);
          expect(screen.getByText("New sessions from Linear issues are off.")).toBeTruthy();
        } finally {
          cleanup();
        }
      }),
      {
        numRuns: 12,
        examples: [
          [
            { stateIds: [states[0].id], labelId: labels[0].id },
            null,
            { stateIds: [], labelId: labels[0].id },
          ],
          [
            { stateIds: [states[0].id], labelId: labels[0].id },
            null,
            { stateIds: [states[1].id], labelId: labels[0].id },
          ],
          [
            { stateIds: [states[0].id], labelId: labels[0].id },
            null,
            { stateIds: [states[0].id], labelId: labels[1].id },
          ],
        ],
      },
    );
  });

  // Fix: be866a24 (#817)
  it("offers a retry after every failed policy load, and shows the policies once a load succeeds", async () => {
    const failure = fc.record({
      route: fc.constantFrom("/linear-discovery/", "/linear-outbound/"),
      answer: fc.constantFrom("offline", "refused", "malformed"),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(failure, { minLength: 1, maxLength: 5 }),
        saved,
        async (failures, initial) => {
          let load = 0;
          serve(initial, (url) => {
            const failed = failures[load];
            if (!failed || !url.includes(failed.route)) return undefined;
            if (failed.answer === "offline") return null;
            return failed.answer === "refused"
              ? Response.json({ error: "Linear unavailable" }, { status: 502 })
              : Response.json({ revision: "?" });
          });
          await openPolicies();
          try {
            for (; load < failures.length; ) {
              await screen.findByRole("alert");
              expect(screen.queryByRole("heading", { name: "Incoming issues" })).toBeNull();
              const retry = screen.queryByRole("button", { name: /retry/i });
              expect(retry, "a way to load the policies again").not.toBeNull();
              load += 1;
              await click(retry!);
            }
            await waitFor(() => expect(enabledBox().checked).toBe(true));
            expect(screen.queryByRole("alert")).toBeNull();
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  it.each([
    ["Save issue rules", 409, "policy_changed", /^These rules changed.*Reload the page/],
    ["Save update rules", 409, "policy_changed", /^These rules changed.*Reload the page/],
    // The database refuses a definition that lacks any of the three.
    [
      "Save issue rules",
      422,
      "definition_required",
      /^Publish a factory definition .*implementation agent.*execution grant.*service credential/,
    ],
    ["Save issue rules", 422, undefined, /Check your choices and try again\.$/],
  ])("says what stopped %s: %i %s", async (button, status, code, message) => {
    const read = serve({ stateIds: [states[0].id], labelId: null });
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? Response.json({ code, error: "Refused." }, { status })
        : answer(url, init),
    );
    await openPolicies();
    await click(await screen.findByRole("button", { name: button }));
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
    expect(read).toEqual([]);
  });
});

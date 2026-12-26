// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";

import { CalibrationForm, ScorerPauseControl } from "./scorer-governance-controls";
import {
  ScorerCalibrationSection,
  scorerGovernanceEndpoint,
  scorerHealthHistoryPath,
  ScorerHealthSection,
} from "./scorer-governance-section";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const id = (suffix: number) => `60900000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const at = "2026-11-19T23:30:00Z";
const refs = (...ids: string[]) =>
  ids.map((adjudication_id) => ({
    adjudication_id,
    attempt_id: id(7),
    run_id: id(11),
    session_title: "Saved invoice run",
    stage_name: "Build",
    attempt_number: 1,
  }));
const current = {
  id: id(1),
  set_id: id(2),
  revision: 3,
  name: "Initial set",
  scorer_revision_id: id(3),
  scorer_revision_number: 2,
  adjudication_ids: [id(4), id(5)],
  case_refs: [refs(id(4))[0]!, { adjudication_id: id(5), attempt_id: null, run_id: null }],
  created_at: at,
};
const candidates = [
  { id: id(6), note: "New case" },
  { id: id(5), note: "Recent selected case" },
].map(({ id: caseId, note }) => ({
  id: caseId,
  attempt_id: id(7),
  disposition: "confirmed" as const,
  expected_status: null,
  status: "pass" as const,
  reason: null,
  created_at: at,
  note,
  session_title: note,
}));
const candidatePage = {
  candidates,
  next_before_candidate_at: null,
  next_before_candidate_id: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockReset();
});

it("keeps earlier cases in their saved order and appends newly selected cases", async () => {
  const submit = vi.fn(async () =>
    Response.json({
      action: "calibration",
      calibration: {
        ...current,
        revision: 4,
        name: "Renamed set",
        adjudication_ids: [id(4), id(5), id(6)],
        case_refs: refs(id(4), id(5), id(6)),
      },
    }),
  );
  vi.stubGlobal("fetch", submit);
  render(
    <CalibrationForm
      current={current}
      candidatePage={candidatePage}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={id(12)}
    />,
  );
  expect(screen.getByRole("checkbox", { name: /Saved invoice run/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Recent selected case/ })).toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: /New case/ }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "new case" } });
  expect(screen.queryByRole("checkbox", { name: /Saved invoice run/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Calibration set name"), {
    target: { value: "Renamed set" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Publish next version" }));
  expect(await screen.findByText("Calibration version published.")).toBeVisible();
  expect(submit).toHaveBeenCalledWith(
    "/governance",
    expect.objectContaining({
      body: JSON.stringify({
        action: "calibration",
        setId: current.set_id,
        expectedRevision: 3,
        scorerRevisionId: current.scorer_revision_id,
        name: "Renamed set",
        adjudicationIds: [id(4), id(5), id(6)],
      }),
    }),
  );
  expect(refresh).toHaveBeenCalledOnce();
});

it("publishes the next version from the saved revision without waiting for the refresh", async () => {
  const saved = (revision: number) =>
    Response.json({
      action: "calibration",
      calibration: { ...current, revision, case_refs: refs(id(4), id(5)) },
    });
  const submit = vi.fn().mockResolvedValueOnce(saved(4)).mockResolvedValueOnce(saved(5));
  vi.stubGlobal("fetch", submit);
  render(
    <CalibrationForm
      current={current}
      candidatePage={candidatePage}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={id(12)}
    />,
  );
  const publish = screen.getByRole("button", { name: "Publish next version" });
  fireEvent.click(publish);
  expect(await screen.findByText("Calibration version published.")).toBeVisible();
  // The page refresh hasn't delivered revision 4, but the form is ready for it.
  await waitFor(() => expect(publish).toBeEnabled());
  fireEvent.click(publish);
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  const bodies = submit.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
  expect(bodies.map(({ expectedRevision }) => expectedRevision)).toEqual([3, 4]);
  expect(screen.getByLabelText("Calibration set name")).toHaveValue("Initial set");
});

it("keeps name edits made while a version is publishing", async () => {
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", vi.fn().mockReturnValue(response.promise));
  render(
    <CalibrationForm
      current={current}
      candidatePage={candidatePage}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={id(12)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Publish next version" }));
  const name = screen.getByLabelText("Calibration set name");
  fireEvent.change(name, { target: { value: "Edited while saving" } });
  response.resolve(
    Response.json({
      action: "calibration",
      calibration: { ...current, revision: 4, case_refs: refs(id(4), id(5)) },
    }),
  );
  expect(await screen.findByText("Calibration version published.")).toBeVisible();
  expect(name).toHaveValue("Edited while saving");
});

it("counts trimmed Unicode code points and publishes a name at the server limit", async () => {
  const valid = `${"a".repeat(119)}🚀`;
  const submit = vi.fn(async () =>
    Response.json({
      action: "calibration",
      calibration: { ...current, revision: 4, name: valid },
    }),
  );
  vi.stubGlobal("fetch", submit);
  render(
    <CalibrationForm
      current={current}
      candidatePage={candidatePage}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={current.scorer_revision_id}
    />,
  );
  const input = screen.getByRole("textbox", { name: "Calibration set name" });
  const publish = screen.getByRole("button", { name: "Publish next version" });
  expect(input).not.toHaveAttribute("maxlength");
  fireEvent.change(input, { target: { value: `${valid}🚀` } });
  expect(input).toHaveAccessibleDescription("121 / 120 characters. Shorten the name to publish.");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(publish).toBeDisabled();
  fireEvent.click(publish);
  expect(submit).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: ` ${valid} ` } });
  expect(input).toHaveAccessibleDescription("120 / 120 characters.");
  expect(input).not.toHaveAttribute("aria-invalid");
  fireEvent.click(publish);
  expect(await screen.findByText("Calibration version published.")).toBeVisible();
  expect(submit).toHaveBeenCalledWith(
    "/governance",
    expect.objectContaining({
      body: JSON.stringify({
        action: "calibration",
        setId: current.set_id,
        expectedRevision: 3,
        scorerRevisionId: current.scorer_revision_id,
        name: valid,
        adjudicationIds: current.adjudication_ids,
      }),
    }),
  );
});

it("retains the calibration draft on a stale revision while controls reload", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "Reload before retrying." }, { status: 409 })),
  );
  render(
    <CalibrationForm
      current={current}
      candidatePage={candidatePage}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={current.scorer_revision_id}
    />,
  );
  fireEvent.change(screen.getByLabelText("Calibration set name"), {
    target: { value: "Draft update" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Publish next version" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Publish next version" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Reload controls" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(screen.getByLabelText("Calibration set name")).toHaveValue("Draft update");
});

it("appends an older case page without resetting the draft or prior checkbox choices", async () => {
  const cursor = "2026-11-19T23:30:00.123456+00:00";
  const ids = [id(5), id(6), id(8)];
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json({
          action: "calibration",
          calibration: {
            ...current,
            name: "Draft after paging",
            revision: 4,
            adjudication_ids: ids,
            case_refs: refs(...ids),
          },
        })
      : Response.json({
          candidates: [
            {
              ...candidates[0],
              id: id(4),
              note: "Previously hidden saved case",
              session_title: "Previously hidden saved case",
            },
            {
              ...candidates[0],
              id: id(8),
              note: "Another older case",
              session_title: "Another older case",
            },
          ],
          next_before_candidate_at: null,
          next_before_candidate_id: null,
        }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(
    <CalibrationForm
      current={current}
      candidatePage={{
        ...candidatePage,
        next_before_candidate_at: cursor,
        next_before_candidate_id: id(5),
      }}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={id(12)}
    />,
  );
  fireEvent.change(screen.getByLabelText("Calibration set name"), {
    target: { value: "Draft after paging" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved invoice run/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /New case/ }));
  fireEvent.click(screen.getByRole("button", { name: "Load older calibration cases" }));
  expect(
    await screen.findByRole("checkbox", { name: /Previously hidden saved case/ }),
  ).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: /New case/ })).toBeChecked();
  expect(screen.getByLabelText("Calibration set name")).toHaveValue("Draft after paging");
  expect(
    new URL(fetcher.mock.calls[0]?.[0] ?? "", "https://wallie.test").searchParams.get(
      "beforeCandidateAt",
    ),
  ).toBe(cursor);
  fireEvent.click(screen.getByRole("checkbox", { name: /Another older case/ }));
  fireEvent.click(screen.getByRole("button", { name: "Publish next version" }));
  expect(await screen.findByText("Calibration version published.")).toBeVisible();
  expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({
    scorerRevisionId: current.scorer_revision_id,
    name: "Draft after paging",
    adjudicationIds: ids,
  });
});

it("shows authorized verdicts for loaded cases without revealing unavailable case details", () => {
  const receipt = { attempt_id: id(7), reason: null, created_at: at, note: null };
  render(
    <CalibrationForm
      current={{
        ...current,
        case_refs: [
          { adjudication_id: id(4), attempt_id: id(7), run_id: id(11) },
          { adjudication_id: id(5), attempt_id: null, run_id: null },
        ],
      }}
      candidatePage={{
        ...candidatePage,
        candidates: [
          {
            ...receipt,
            id: id(4),
            disposition: "disputed",
            status: "fail",
            expected_status: "pass",
          },
          {
            ...receipt,
            id: id(5),
            disposition: "confirmed",
            status: "pass",
            expected_status: null,
            session_title: null,
            stage_name: null,
            attempt_number: null,
            run_id: null,
          },
        ],
      }}
      endpoint="/governance"
      workspaceSlug="wallie"
      scorerRevisionId={current.scorer_revision_id}
    />,
  );
  const legacy = "Saved case 1 · Details unavailable";
  const withheld = "Saved case 2 · Details unavailable";
  expect(screen.getByRole("checkbox", { name: legacy })).toHaveAccessibleDescription(
    /Disputed · fail → pass/,
  );
  expect(screen.getByRole("checkbox", { name: withheld })).toHaveAccessibleDescription(
    /Confirmed · pass.*Adjudication note withheld/,
  );
  expect(screen.getByRole("link", { name: `Inspect adjudication: ${legacy}` })).toHaveAttribute(
    "href",
    `/w/wallie/runs/${id(11)}?evaluationAttempt=${id(7)}&evaluationAdjudication=${id(4)}#adjudication-${id(4)}`,
  );
  expect(
    screen.queryByRole("link", { name: `Inspect adjudication: ${withheld}` }),
  ).not.toBeInTheDocument();
});

it("links a reader to the rubric and exact attempts retained in the calibration version", () => {
  const scope = { workspaceId: id(20), factoryId: id(21) };
  const path = "/w/wallie/scorers/detail";
  const data = {
    pause: {
      paused: false,
      revision: 3,
      updated_at: at,
      history: [{ revision: 2, paused: true, actor_name: "Scorer Manager", created_at: at }],
      next_before_pause_revision: 2,
    },
    beforePauseRevision: 3,
    selection: { calibrationSet: current.set_id },
    calibration: {
      ...candidatePage,
      versions: [current],
      next_before_revision: null,
      next_before_set_at: null,
      next_before_set_id: null,
    },
  };
  const endpoint = scorerGovernanceEndpoint(scope, id(23));
  render(
    <>
      <ScorerHealthSection
        beforePauseRevision={data.beforePauseRevision}
        canEdit={false}
        endpoint={endpoint}
        historyPath={scorerHealthHistoryPath(path, data)}
        pause={data.pause}
        scoring
      />
      <ScorerCalibrationSection
        canEdit={false}
        data={data.calibration}
        endpoint={endpoint}
        factoryId={scope.factoryId}
        path={path}
        scorerId={id(23)}
        scorerRevisionId={id(12)}
        scorerRevisionNumber={3}
        selection={data.selection}
        workspaceSlug="wallie"
      />
    </>,
  );
  const rubric = screen.getByRole("link", { name: "Pinned rubric · Revision 2" });
  expect(screen.getByText("Accepting sampled evaluations")).toBeVisible();
  expect(screen.getByText("Evaluator errors / settled")).toBeVisible();
  expect(screen.queryByText("Sampled / eligible")).toBeNull();
  // An older history page does not hold the current state, so it names no last change.
  expect(screen.queryByText("Last change")).toBeNull();
  expect(screen.queryByText(/Paused by Scorer Manager/)).toBeNull();
  expect(screen.getByText("Pause revision 2")).toBeVisible();
  expect(screen.getByText("Scorer Manager")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pause sampled evaluations" })).toBeNull();
  const nextPause = new URL(
    screen.getByRole("link", { name: "Older pause changes" }).getAttribute("href") ?? "",
    "https://wallie.test",
  );
  expect(nextPause.searchParams.get("beforePauseRevision")).toBe("2");
  expect(nextPause.searchParams.get("calibrationSet")).toBe(current.set_id);
  expect(
    new URL(rubric.getAttribute("href") ?? "", "https://wallie.test").searchParams.get("revision"),
  ).toBe(current.scorer_revision_id);
  fireEvent.click(screen.getByText("Inspect calibration cases"));
  expect(screen.getByText("Saved case 2 · Details unavailable")).toBeVisible();
  const caseLink = screen.getByRole("link", {
    name: "Saved invoice run · Build · Evaluation attempt 1",
  });
  expect(caseLink.getAttribute("href")).toBe(
    `/w/wallie/runs/${id(11)}?evaluationAttempt=${id(7)}&evaluationAdjudication=${id(4)}#adjudication-${id(4)}`,
  );
});

it("states only the pause setting when the release could not be read", () => {
  const section = (paused: boolean) => (
    <ScorerHealthSection
      canEdit={false}
      endpoint={scorerGovernanceEndpoint({ workspaceId: id(20), factoryId: id(21) }, id(23))}
      historyPath="/w/wallie/scorers/detail"
      pause={{
        paused,
        revision: 1,
        updated_at: at,
        history: [],
        next_before_pause_revision: null,
      }}
      scoring={null}
    />
  );
  const view = render(section(false));
  expect(screen.getByText("Not paused")).toBeVisible();
  expect(screen.queryByText("Accepting sampled evaluations")).toBeNull();
  expect(screen.queryByText("Not scoring yet")).toBeNull();

  view.rerender(section(true));
  expect(screen.getByText("Paused")).toBeVisible();
  expect(screen.queryByText("Not paused")).toBeNull();
});

it("names the last pause change from the current pause revision", () => {
  render(
    <ScorerHealthSection
      canEdit={false}
      endpoint={scorerGovernanceEndpoint({ workspaceId: id(20), factoryId: id(21) }, id(23))}
      historyPath="/w/wallie/scorers/detail"
      pause={{
        paused: true,
        revision: 2,
        updated_at: at,
        history: [
          { revision: 2, paused: true, actor_name: "Scorer Manager", created_at: at },
          { revision: 1, paused: false, actor_name: null, created_at: at },
        ],
        next_before_pause_revision: null,
      }}
      scoring
    />,
  );
  expect(screen.getByText("Last change")).toBeVisible();
  expect(screen.getByText(/^Paused by Scorer Manager/)).toBeVisible();
});

it("keeps the pause confirmation open while saving and reports a failure in it", async () => {
  const pause = { paused: false, revision: 3, updated_at: null };
  const replies = [
    () => Promise.reject(new TypeError("Failed to fetch")),
    () => Response.json({ error: "Managers only." }, { status: 403 }),
    () => Response.json({ action: "pause", pause: { paused: true, revision: 4, updated_at: at } }),
  ];
  const response = [0, 1, 2].map(() => Promise.withResolvers<Response>());
  const submit = vi.fn(() => response[submit.mock.calls.length - 1]!.promise);
  vi.stubGlobal("fetch", submit);
  render(<ScorerPauseControl endpoint="/governance" pause={pause} />, {
    wrapper: PortalRootProvider,
  });
  const trigger = screen.getByRole("button", { name: "Pause sampled evaluations" });
  fireEvent.click(trigger);
  for (const [index, message] of ["Failed to fetch", "Managers only."].entries()) {
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Pause evaluations" }));
    expect(within(dialog).getByRole("button", { name: "Saving…" })).toBeDisabled();
    response[index]!.resolve(replies[index]!() as Promise<Response>);
    expect(await within(dialog).findByText(message)).toBeVisible();
    // Reported once, in the dialog.
    expect(screen.getAllByText(message)).toHaveLength(1);
  }
  fireEvent.click(screen.getByRole("button", { name: "Pause evaluations" }));
  response[2]!.resolve(replies[2]!() as Response);
  const resume = await screen.findByRole("button", { name: "Resume sampled evaluations" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByText("Scorer admission updated.")).toBeVisible();
  await waitFor(() => expect(resume).toHaveFocus());
});

it("leads from a pause confirmation refused by a conflict to reloading the controls", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "Changed." }, { status: 409 }));
  render(
    <ScorerPauseControl
      endpoint="/governance"
      pause={{ paused: false, revision: 3, updated_at: null }}
    />,
    { wrapper: PortalRootProvider },
  );
  fireEvent.click(screen.getByRole("button", { name: "Pause sampled evaluations" }));
  const dialog = screen.getByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Pause evaluations" }));
  expect(await within(dialog).findByText("Changed.")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Pause evaluations" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep evaluating" }));
  expect(screen.getByText("Changed.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Reload controls" })).toBeEnabled();
});

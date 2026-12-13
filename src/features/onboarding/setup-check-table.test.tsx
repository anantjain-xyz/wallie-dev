// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SETUP_CHECK_STATUS_LABELS,
  SETUP_CHECK_STATUS_VALUES,
  type SetupCheckStatus,
} from "@/components/shared/setup-check-table";
import type { SetupCheckRow } from "@/features/onboarding/setup-check-rows";
import { SETUP_CHECK_LABELS } from "@/features/onboarding/setup-check-status";
import {
  SetupCheckTable,
  type SetupCheckRunVerification,
} from "@/features/onboarding/setup-check-table";
import type { VerifyChecklistItem } from "@/features/onboarding/runtime-readiness";

afterEach(cleanup);

function row(
  id: SetupCheckRow["id"],
  status: SetupCheckStatus,
  overrides: Partial<SetupCheckRow> = {},
): SetupCheckRow {
  const step = id === "sandbox" ? "verify" : id === "github" ? "github" : "repository";
  return {
    action: null,
    description: `${id} description`,
    id,
    item: { detail: "", id, label: id, passed: status === "done", step } as VerifyChecklistItem,
    label: SETUP_CHECK_LABELS[id],
    status,
    statusLabel: SETUP_CHECK_STATUS_LABELS[status],
    statusTone: "neutral",
    statusValue: SETUP_CHECK_STATUS_VALUES[status],
    step,
    waitingOn: [],
    ...overrides,
  };
}

const githubNeedsAction = row("github", "needs-action", {
  action: { kind: "open-step", label: "Go to GitHub setup", step: "github" },
});
const repositoryWaiting = row("repository-setup", "waiting", { waitingOn: ["github"] });
const sandboxReady = row("sandbox", "needs-action", {
  action: { kind: "run-verification", label: "Verify setup", step: "verify" },
});

function renderTable({
  canManage = true,
  disabled = false,
  rows = [githubNeedsAction, repositoryWaiting, sandboxReady],
  runVerification = { disabled: false, form: "verify-form" },
}: {
  canManage?: boolean;
  disabled?: boolean;
  rows?: SetupCheckRow[];
  runVerification?: SetupCheckRunVerification;
} = {}) {
  const onOpenStep = vi.fn();
  const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  render(
    <form id="verify-form" onSubmit={onSubmit}>
      <SetupCheckTable
        canManage={canManage}
        disabled={disabled}
        onOpenStep={onOpenStep}
        rows={rows}
        runVerification={runVerification}
      />
    </form>,
  );
  return { onOpenStep, onSubmit };
}

function tableRow(label: string) {
  const table = screen.getByRole("table", { name: "Setup checks" });
  return within(table).getByRole("rowheader", { name: label }).closest("tr")!;
}

describe("SetupCheckTable", () => {
  it("renders Check, Description, Status and Next step columns", () => {
    renderTable();
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Check",
      "Description",
      "Status",
      "Next step",
    ]);
    expect(within(tableRow("GitHub")).getByText("github description")).toBeVisible();
  });

  it.each(Object.keys(SETUP_CHECK_STATUS_LABELS) as SetupCheckStatus[])(
    "renders the %s status with the shared Status component",
    (status) => {
      renderTable({ rows: [row("github", status)] });
      const statusBadge = within(tableRow("GitHub")).getByLabelText(
        SETUP_CHECK_STATUS_LABELS[status],
      );
      expect(statusBadge).toHaveAttribute("data-status", SETUP_CHECK_STATUS_VALUES[status]);
      expect(statusBadge).toHaveTextContent(SETUP_CHECK_STATUS_LABELS[status]);
      expect(tableRow("GitHub")).toHaveAttribute("data-status", status);
    },
  );

  it("says what a waiting row waits on, for managers and members alike", () => {
    const waitingOnMany = row("sandbox", "waiting", {
      waitingOn: ["github", "repository-setup", "sandbox-connection"],
    });
    renderTable({ canManage: false, rows: [repositoryWaiting, waitingOnMany] });
    expect(tableRow("Repository setup")).toHaveTextContent("Waiting on GitHub");
    expect(tableRow("Sandbox check")).toHaveTextContent(
      "Waiting on GitHub, Repository setup, and Sandbox",
    );
  });

  it("shows row actions to managers only", () => {
    renderTable({ canManage: false });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    cleanup();

    renderTable();
    expect(
      within(tableRow("GitHub")).getByRole("button", { name: "Go to GitHub setup" }),
    ).toHaveAccessibleDescription("GitHub");
    expect(
      within(tableRow("Sandbox check")).getByRole("button", { name: "Verify setup" }),
    ).toBeEnabled();
    expect(within(tableRow("Repository setup")).queryByRole("button")).not.toBeInTheDocument();
  });

  it("opens a row's step", () => {
    const { onOpenStep, onSubmit } = renderTable();
    fireEvent.click(screen.getByRole("button", { name: "Go to GitHub setup" }));
    expect(onOpenStep).toHaveBeenCalledWith("github");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("runs verification by submitting the Verify step's form", () => {
    const { onOpenStep, onSubmit } = renderTable();
    const button = screen.getByRole("button", { name: "Verify setup" });
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toHaveAttribute("form", "verify-form");
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenStep).not.toHaveBeenCalled();
  });

  it("runs a replacement verification action when given one", () => {
    const onClick = vi.fn();
    const { onSubmit } = renderTable({
      runVerification: { disabled: false, form: "verify-form", label: "Refresh checks", onClick },
    });
    expect(screen.queryByRole("button", { name: "Verify setup" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh checks" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("disables row actions while saving or when verification can't run", () => {
    renderTable({ runVerification: { disabled: true, form: "verify-form" } });
    expect(screen.getByRole("button", { name: "Verify setup" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Go to GitHub setup" })).toBeEnabled();
    cleanup();

    renderTable({ disabled: true });
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
  });

  it("stacks rows in a narrow container", () => {
    renderTable();
    const table = screen.getByRole("table", { name: "Setup checks" });
    expect(table.parentElement).toHaveClass("@container");
    expect(table).toHaveClass("@max-[34rem]:block", "@max-[34rem]:[&_thead]:sr-only");
    expect(tableRow("GitHub")).toHaveClass(
      "@max-[34rem]:grid",
      "@max-[34rem]:grid-cols-[minmax(0,1fr)_auto]",
    );
  });
});

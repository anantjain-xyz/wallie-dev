// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FactoryLinearStageRouting } from "@/features/settings/factory-linear-stage-routing";

vi.mock("@/components/ui/select", () => ({
  SelectField: ({
    label,
    onValueChange,
    options,
    value,
  }: {
    label: string;
    onValueChange: (value: string) => void;
    options: { label: string; value: string }[];
    value: string;
  }) => (
    <select
      aria-label={label}
      onChange={(event) => onValueChange(event.target.value)}
      value={value}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const stages = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Plan", slug: "plan" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Build", slug: "build" },
];
const routing = (index: number) => ({
  landStageId: null,
  landStageSlug: null,
  reworkStageId: stages[index]!.id,
  reworkStageSlug: stages[index]!.slug,
});
const loaded = (index: number, revisionId: string | null = null) =>
  Response.json({ canManage: true, revisionId, routing: routing(index), stages });
const fetch = vi.fn();

beforeEach(() => {
  fetch.mockReset();
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function chooseAndSave() {
  const onDirtyChange = vi.fn();
  render(
    <FactoryLinearStageRouting
      factoryId="factory"
      factoryName="Core"
      onDirtyChange={onDirtyChange}
      workspaceId="workspace"
    />,
  );
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText("Rework stage"), "plan");
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  await user.click(screen.getByRole("button", { name: "Save stage routing" }));
  return { onDirtyChange, user };
}

describe("factory Linear stage routing", () => {
  it("confirms a saved route and treats it as the new baseline", async () => {
    fetch
      .mockResolvedValueOnce(loaded(1))
      .mockResolvedValueOnce(Response.json({ routing: routing(0) }));
    const { onDirtyChange } = await chooseAndSave();

    expect(await screen.findByText("Stage routing saved for Core.")).toBeInTheDocument();
    expect(screen.getByLabelText("Rework stage")).toHaveValue("plan");
    expect(screen.getByRole("button", { name: "Save stage routing" })).toBeDisabled();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("replaces a refused draft with the reloaded routing", async () => {
    fetch
      .mockResolvedValueOnce(loaded(1))
      .mockResolvedValueOnce(
        Response.json(
          { error: "The published pipeline changed. Reload the routing options before saving." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(loaded(1, "33333333-3333-4333-8333-333333333333"));
    const { user } = await chooseAndSave();

    await user.click(await screen.findByRole("button", { name: "Reload routing options" }));
    await vi.waitFor(() => expect(screen.getByLabelText("Rework stage")).toHaveValue("build"));
    expect(screen.queryByRole("button", { name: "Reload routing options" })).toBeNull();
  });

  it("keeps the reload button and blocks saving after a failed reload", async () => {
    fetch
      .mockResolvedValueOnce(loaded(1))
      .mockResolvedValueOnce(
        Response.json(
          { error: "The published pipeline changed. Reload the routing options before saving." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(loaded(1, "33333333-3333-4333-8333-333333333333"));
    const { user } = await chooseAndSave();

    await user.click(await screen.findByRole("button", { name: "Reload routing options" }));
    expect(await screen.findByText("Couldn’t reload routing options. Try again.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save stage routing" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Reload routing options" }));
    await vi.waitFor(() => expect(screen.getByLabelText("Rework stage")).toHaveValue("build"));
  });
});

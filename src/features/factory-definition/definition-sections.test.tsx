// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { DefinitionSectionNav } from "@/features/factory-definition/definition-sections";

type Entry = Pick<IntersectionObserverEntry, "isIntersecting" | "target">;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("marks the first section in view, including after a later section leaves", () => {
  let report: (entries: Entry[]) => void = () => undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Entry[]) => void) {
        report = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  render(
    <>
      <DefinitionSectionNav
        groups={[
          {
            label: "Configure",
            items: [
              { id: "stages", label: "Stages" },
              { id: "repositories", label: "Repositories" },
            ],
          },
        ]}
      />
      <section id="stages" />
      <section id="repositories" />
    </>,
  );
  const section = (id: string) => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing section ${id}`);
    return element;
  };
  const move = (id: string, isIntersecting: boolean) =>
    act(() => report([{ isIntersecting, target: section(id) }]));
  const current = () =>
    screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "location")
      .map((link) => link.textContent);

  move("stages", true);
  expect(current()).toEqual(["Stages"]);

  // Repositories enters while Stages is still in view: Stages comes first, so it stays current.
  move("repositories", true);
  expect(current()).toEqual(["Stages"]);

  move("stages", false);
  expect(current()).toEqual(["Repositories"]);

  // Scrolling back: only Repositories reports leaving, yet Stages must become current again.
  move("stages", true);
  move("repositories", false);
  expect(current()).toEqual(["Stages"]);

  move("stages", false);
  expect(current()).toEqual([]);
});

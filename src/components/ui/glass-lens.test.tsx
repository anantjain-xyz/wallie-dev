// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import type { Context } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { LinkHighlight, LinkLens } from "./glass-lens";

const status = vi.hoisted(() => ({ loading: "" }));

// `useLinkStatus` reads the link around it; here that is the nearest `LinkName`.
vi.mock("next/link", async () => {
  const { createContext, useContext } = await import("react");
  const LinkName = createContext("");
  return {
    LinkName,
    useLinkStatus: () => ({ pending: useContext(LinkName) === status.loading }),
  };
});
const { LinkName } = (await import("next/link")) as unknown as { LinkName: Context<string> };

afterEach(cleanup);

function Row({ current }: { current: string }) {
  return (
    <LinkLens value={current}>
      {["board", "list"].map((name) => (
        <LinkName key={name} value={name}>
          <a data-name={name} href={`/${name}`}>
            <LinkHighlight current={current === name} />
          </a>
        </LinkName>
      ))}
    </LinkLens>
  );
}

const highlighted = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-glass-highlight]")].map(
    (mark) => mark.closest("a")?.dataset.name,
  );

it("moves the highlight to the link being loaded, and back if that load is dropped", async () => {
  status.loading = "";
  const { container, rerender } = render(<Row current="board" />);
  expect(highlighted(container)).toEqual(["board"]);

  status.loading = "list";
  await act(async () => rerender(<Row current="board" />));
  expect(highlighted(container)).toEqual(["list"]);

  status.loading = "";
  await act(async () => rerender(<Row current="board" />));
  expect(highlighted(container)).toEqual(["board"]);
});

it("keeps one highlight once the loaded view is current", async () => {
  status.loading = "list";
  const { container, rerender } = render(<Row current="board" />);

  status.loading = "";
  await act(async () => rerender(<Row current="list" />));
  expect(highlighted(container)).toEqual(["list"]);
});

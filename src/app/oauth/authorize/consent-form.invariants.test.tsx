// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ConsentForm } from "./consent-form";

const factories = ["Alpha", "Beta", "Gamma"];
const selections = Array.from({ length: 2 ** factories.length }, (_, mask) =>
  factories.filter((_name, index) => mask & (1 << index)),
);

/** Ticks the factories, presses the button, and returns the factoryIds of each post that left. */
function decide(selected: string[], decision: string) {
  const posts: FormDataEntryValue[][] = [];
  const { container } = render(
    <ConsentForm authorizationId="authorization">
      {factories.map((name) => (
        <label key={name}>
          <input name="factoryIds" type="checkbox" value={name} />
          {name}
        </label>
      ))}
    </ConsentForm>,
  );
  container.addEventListener("submit", (event) => {
    if (!event.defaultPrevented)
      posts.push(new FormData(event.target as HTMLFormElement).getAll("factoryIds"));
    event.preventDefault();
  });
  for (const name of selected) fireEvent.click(screen.getByRole("checkbox", { name }));
  fireEvent.click(screen.getByRole("button", { name: decision }));
  return posts;
}

describe("ConsentForm", () => {
  afterEach(cleanup);

  // Fix: 75b009e3 (#816)
  it("posts every factory selection and decision except Allow with none, which it explains in place", () => {
    for (const selected of selections) {
      for (const decision of ["Allow access", "Deny access"]) {
        const blocked = decision === "Allow access" && selected.length === 0;
        const posts = decide(selected, decision);
        expect(posts, `${decision}: ${selected.join()}`).toEqual(blocked ? [] : [selected]);
        expect(screen.queryAllByRole("alert")).toHaveLength(blocked ? 1 : 0);
        cleanup();
      }
    }
  });
});

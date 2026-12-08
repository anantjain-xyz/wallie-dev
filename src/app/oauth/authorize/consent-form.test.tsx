// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { ConsentForm } from "./consent-form";

afterEach(cleanup);

function renderForm(technicalDetails?: { issuer: string; resource: string }) {
  const submissions: string[] = [];
  const { container } = render(
    <ConsentForm authorizationId="authorization" technicalDetails={technicalDetails}>
      <label>
        <input name="factoryIds" type="checkbox" value="demo" />
        Demo factory
      </label>
    </ConsentForm>,
  );
  container.addEventListener("submit", (event) => {
    if (!event.defaultPrevented)
      submissions.push((event as SubmitEvent).submitter!.getAttribute("value")!);
    event.preventDefault();
  });
  return submissions;
}

it("blocks empty Allow in place and leaves Deny available with pending feedback", () => {
  const submissions = renderForm();
  fireEvent.click(screen.getByRole("button", { name: "Allow access" }));
  const error = screen.getByRole("alert");
  expect(error.textContent).toBe("Select at least one factory to allow access.");
  expect(document.activeElement).toBe(error);
  expect(submissions).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Deny access" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Denying access…");
  expect(submissions).toEqual(["deny"]);
});

it("copies from the Resource URL itself without submitting the consent form", async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  const resource = "https://wallie.example/api/mcp?scope=read";
  const submissions = renderForm({ issuer: "https://wallie.example", resource });
  expect(screen.queryByRole("button", { name: "Copy resource URL" })).toBeNull();
  const value = screen.getByRole("button", { name: `Copy resource URL: ${resource}` });
  expect(value.textContent).toBe(resource);
  await user.click(value);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(resource);
  expect(await screen.findByText("Resource URL copied.")).toBeTruthy();
  expect(submissions).toEqual([]);
  writeText.mockRestore();
});

it("clears the selection prompt, submits once, and announces Allow separately", () => {
  const submissions = renderForm();
  fireEvent.click(screen.getByRole("button", { name: "Allow access" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Demo factory" }));
  expect(screen.queryByRole("alert")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Allow access" }));
  expect(screen.getByRole("status").textContent).toBe("Allowing access…");
  fireEvent.click(screen.getByRole("button", { name: "Deny access" }));
  expect(submissions).toEqual(["allow"]);
});

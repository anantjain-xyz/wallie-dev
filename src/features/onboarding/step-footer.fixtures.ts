import { within } from "@testing-library/react";

/** Queries inside the rendered step footer. */
export function stepFooter() {
  const element = document.querySelector<HTMLElement>("[data-onboarding-step-footer]");
  if (!element) throw new Error("The step footer was not rendered.");
  return within(element);
}

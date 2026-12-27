import { render } from "@testing-library/react";

/** Deep-analysis sections are closed on phones only; from sm they always show. */
export function sectionDisclosures(container: HTMLElement) {
  return [...container.querySelectorAll("details")].filter((details) =>
    details.querySelector(":scope > section"),
  );
}

export function openSections(container: HTMLElement) {
  for (const details of sectionDisclosures(container)) details.open = true;
}

export function renderSections(ui: Parameters<typeof render>[0]) {
  const result = render(ui);
  openSections(result.container);
  return result;
}

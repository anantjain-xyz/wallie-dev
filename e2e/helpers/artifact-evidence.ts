import { expect, type Page } from "@playwright/test";

/**
 * Opens the artifact panel's evidence region the way each viewport offers it.
 * Desktop keeps the Evidence disclosure in the toolbar; below `sm` that button is
 * hidden and the toggle lives in the "More artifact tools" overflow menu.
 */
export async function openArtifactEvidence(page: Page, profile: "desktop" | "mobile") {
  const toolbarToggle = page.getByRole("button", { name: "Evidence", exact: true });
  if (profile === "desktop") {
    await toolbarToggle.press("Enter");
    return;
  }
  await expect(toolbarToggle).toBeHidden();
  await page.getByRole("button", { name: "More artifact tools" }).click();
  await page.getByRole("menuitem", { name: "Show evidence" }).click();
  await expect(page.getByRole("menu")).toBeHidden();
}

import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import { signInViaMagicLink } from "./helpers/auth";

function loopback(value: string | undefined) {
  const url = value ? new URL(value) : null;
  if (!url || url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("Shell fixtures require an isolated loopback app and Supabase.");
  }
  return url.origin;
}

async function checked<T>(operation: PromiseLike<{ data: T; error: unknown }>) {
  const { data, error } = await operation;
  if (error) throw error;
  return data as NonNullable<T>;
}

test("keeps sign-in delivery and a validated return together at 320 px", async ({
  page,
  baseURL,
}) => {
  const app = loopback(baseURL);
  const next = "/w/juniper-test/sessions?factory=all&status=in_progress";
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(`${app}/login?${new URLSearchParams({ next })}`);
  const form = page.getByRole("form", { name: "Sign in to Wallie" });
  const address = form.getByRole("textbox", { name: "Email address" });
  await expect(address).toHaveAccessibleDescription(
    "We’ll send a link and a 6-digit code. No password needed.",
  );
  await expect(form.locator('input[name="next"]')).toHaveValue(next);
  expect(
    await address.evaluate((input) => {
      // The delivery note ends the email field group; the send button comes straight after it.
      const fieldset = input.closest("fieldset");
      const group = fieldset?.querySelector("#email-delivery")?.parentElement;
      return group?.parentElement === fieldset ? group?.nextElementSibling?.textContent : undefined;
    }),
  ).toContain("Send sign-in email");
  await address.press("Tab");
  await expect(form.getByRole("button", { name: "Send sign-in email" })).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("uses one visible, keyboard-readable scope and safe in-place recovery", async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.WALLIE_FACTORY_QUALIFICATION !== "1", "Requires isolated local Supabase.");
  test.setTimeout(90_000);
  const app = loopback(baseURL);
  const url = loopback(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Set the isolated local Supabase service key.");
  const admin = createClient<Database>(url, key, { auth: { persistSession: false } });
  const suffix = randomUUID().slice(0, 8);
  const email = `mira-${suffix}@example.test`;
  const slug = `juniper-test-${suffix}`;
  const created = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (created.error) throw created.error;
  const ownerId = created.data.user.id;
  let workspaceId: string | undefined;
  try {
    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: ownerId,
        actor_email: email,
        requested_slug: slug,
        workspace_name: "Juniper Works",
      }),
    );
    workspaceId = workspace.id;
    const factory = await checked(
      admin.rpc("create_factory", {
        p_actor_user_id: ownerId,
        p_workspace_id: workspace.id,
        p_name: "Release Tools",
        p_slug: "release-tools",
      }),
    );
    const sessions = `/w/${slug}/sessions?factory=all`;
    const analytics = `/w/${slug}/analytics`;
    const header = page.getByRole("banner");
    const opener = header.getByRole("button", { name: "Workspace navigation: Sessions" });
    const workspacePicker = header.getByRole("button", { name: "Switch workspace: Juniper Works" });
    const factoryPicker = header.getByRole("button", { name: "Factory", exact: true });
    const launch = header.getByRole("button", { name: "New session", exact: true });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.setViewportSize({ width: 320, height: 780 });
    await signInViaMagicLink(page, sessions, { baseURL: app, email });
    const start = header.getByRole("link", { name: "Start setup" });
    await expect(launch).toBeDisabled();
    await expect(launch).toHaveAccessibleDescription("Finish workspace setup to start a session.");
    await expect(start).toHaveAttribute("href", `/w/${slug}/onboarding`);
    await expect(header.getByText("Finish workspace setup to start a session.")).toBeVisible();

    await checked(
      admin
        .from("workspace_onboarding")
        .update({ status: "completed" })
        .eq("workspace_id", workspace.id),
    );
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 780 });
      await page.goto(app + sessions);
      await expect(launch).toBeEnabled();
      const workspaceName = workspacePicker.getByText("Juniper Works");
      const factoryName = factoryPicker.getByText("All factories");
      await expect(workspaceName).toBeInViewport();
      await expect(factoryPicker).toHaveAccessibleDescription("All factories");
      for (const name of [workspaceName, factoryName]) {
        const readable = await name.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const { width } = element.getBoundingClientRect();
          const lines = range.getClientRects();
          return lines.length === 1 && lines[0]!.width <= width + 1;
        });
        expect(readable).toBe(true);
      }
      await expect(launch.getByText("New session")).toBeVisible();
      for (const control of [opener, workspacePicker, factoryPicker, launch]) {
        expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await expect
        .poll(() =>
          header.evaluate((element) => {
            const offset = parseFloat(
              getComputedStyle(document.documentElement).scrollPaddingBlockStart,
            );
            return Math.abs(offset - element.getBoundingClientRect().height);
          }),
        )
        .toBeLessThan(1);
      await opener.press("Tab");
      await expect(workspacePicker).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(factoryPicker).toBeFocused();
      await expect(factoryPicker).toHaveCSS("outline-width", "2px");
      await page.keyboard.press("Tab");
      await expect(launch).toBeFocused();
      await opener.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "Workspace pages" }).getByText("All factories"),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
    }

    await page.goto(`${app}${analytics}?factory=unavailable`);
    const main = page.getByRole("main");
    const recovery = main.getByRole("combobox", { name: "Factory", exact: true });
    await expect(main.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(factoryPicker).toHaveCount(0);
    await expect(recovery).toHaveAccessibleDescription("Choose a factory");
    await recovery.press("Enter");
    const options = page.getByRole("listbox", { name: "Factory" });
    await expect(options.getByRole("option", { name: "All factories" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(recovery).toBeFocused();
    await recovery.press("Enter");
    await options.getByRole("option", { name: "Release Tools" }).click();
    await expect(page).toHaveURL(`${app}${analytics}?factory=${factory.id}`);
    await expect(header.getByRole("button", { name: "Factory" })).toHaveAccessibleDescription(
      "Release Tools",
    );
  } finally {
    if (workspaceId) await checked(admin.from("workspaces").delete().eq("id", workspaceId));
    const deleted = await admin.auth.admin.deleteUser(ownerId);
    if (deleted.error) throw deleted.error;
  }
});

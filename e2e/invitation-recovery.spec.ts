import { createHash, randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import { signIn, signInViaMagicLink } from "./helpers/auth";

test.use({ screenshot: "off", trace: "off" });

function localAuthFixture(baseURL: string | undefined) {
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SECRET_KEY;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  test.skip(
    !api || !serviceKey || !publicKey || !baseURL,
    "Requires the isolated local auth stack",
  );
  for (const value of [api!, baseURL!]) {
    const url = new URL(value);
    expect(url.protocol).toBe("http:");
    expect(["localhost", "127.0.0.1"]).toContain(url.hostname);
  }
  const admin = createClient<Database>(api!, serviceKey!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return { admin, api: api!, publicKey: publicKey! };
}

async function checked<T>(operation: PromiseLike<{ data: T; error: unknown }>) {
  const { data, error } = await operation;
  expect(!error).toBe(true);
  return data as NonNullable<T>;
}

test("invalid invitation preserves sign-in destination and offers a usable return", async ({
  page,
}, testInfo) => {
  const invitationPath = `/invite/release-check-${crypto.randomUUID()}`;
  await page.goto(invitationPath);
  await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(invitationPath)}$`));
  await signIn(page);

  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const response = await page.goto(invitationPath);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Invitation not found");
    await expect(
      page.getByText("Ask the person who invited you to send a new link."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out and switch accounts" })).toHaveCount(0);
    const returnLink = page.getByRole("link", { name: "Back to Wallie" });
    await expect(returnLink).toBeVisible();
    await expect(returnLink).toHaveAttribute("href", "/");
    await expect(returnLink.locator('svg[aria-hidden="true"]')).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(returnLink).toBeFocused();
    expect((await returnLink.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: testInfo.outputPath(`invitation-${width}.png`), fullPage: true });
  }

  await page.getByRole("link", { name: "Back to Wallie" }).click();
  await expect(page).toHaveURL(/\/w\/acme-corp$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sessions");
});

test("retries in this browser, preserves the other session, and accepts the same invite", async ({
  baseURL,
  browser,
  page,
}) => {
  const { admin, api, publicKey } = localAuthFixture(baseURL);
  const suffix = randomUUID().slice(0, 8);
  const slug = `mosslight-invite-${suffix}`;
  const wrongEmail = `casey-${suffix}@example.test`;
  const invitedEmail = `taylor-${suffix}@example.test`;
  const ownerEmail = `riley-${suffix}@example.test`;
  const token = randomUUID();
  const invitePath = `/invite/${token}`;
  const creationPath = "/onboarding/workspace";
  const userIds: string[] = [];
  let workspaceId: string | undefined;
  const otherBrowser = await browser.newContext({ baseURL });

  try {
    for (const email of [ownerEmail, wrongEmail, invitedEmail]) {
      const created = await admin.auth.admin.createUser({ email, email_confirm: true });
      if (created.error) throw new Error("Could not create a local auth fixture.");
      userIds.push(created.data.user.id);
    }
    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: userIds[0],
        actor_email: ownerEmail,
        requested_slug: slug,
        workspace_name: "Mosslight Studio",
      }),
    );
    workspaceId = workspace.id;
    const invitation = await checked(
      admin
        .from("workspace_invitations")
        .insert({
          email: invitedEmail,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          token_hash: createHash("sha256").update(token).digest("hex"),
          workspace_id: workspaceId,
        })
        .select("id")
        .single(),
    );
    const otherPage = await otherBrowser.newPage();
    await signInViaMagicLink(otherPage, creationPath, { baseURL, email: wrongEmail });
    await signInViaMagicLink(page, creationPath, { baseURL, email: wrongEmail });

    await page.setViewportSize({ width: 320, height: 822 });
    expect((await page.goto(invitePath))?.status()).toBe(403);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "This invitation is for a different email address",
    );
    expect((await page.locator("body").innerText()).includes(invitedEmail)).toBe(false);
    expect((await page.locator("body").innerText()).includes(wrongEmail)).toBe(false);
    const pending = await checked(
      admin.from("workspace_invitations").select("status").eq("id", invitation.id).single(),
    );
    expect(pending.status).toBe("pending");

    await page.route(
      "**/auth/signout",
      async (route) => {
        const submitted = new URLSearchParams(route.request().postData() ?? "");
        expect(submitted.get("switchAccount")).toBe("1");
        expect(submitted.get("next")).toBe(invitePath);
        submitted.set("signOut", "failed");
        await route.fulfill({ status: 303, headers: { location: `/recovery?${submitted}` } });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "Sign out and switch accounts" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Wallie couldn’t sign you out",
    );
    await expect(page.locator('input[name="next"]')).toHaveValue(invitePath);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in to Wallie");
    await expect(page.locator('input[name="next"]')).toHaveValue(invitePath);

    const otherCookies = await otherBrowser.cookies();
    const otherSession = createServerClient<Database>(api, publicKey, {
      cookies: { getAll: () => otherCookies, setAll: () => undefined },
    });
    const refresh = await otherSession.auth.refreshSession();
    expect(Boolean(refresh.data.session && !refresh.error)).toBe(true);

    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: invitedEmail });
    if (link.error) throw new Error("Could not create a local acceptance link.");
    const confirm = new URL("/auth/confirm", baseURL);
    confirm.search = new URLSearchParams({
      type: "email",
      next: invitePath,
      token_hash: link.data.properties.hashed_token,
    }).toString();
    await page.goto(confirm.href);
    await expect(page).toHaveURL((url) => url.pathname === `/w/${slug}`);
    const accepted = await checked(
      admin.from("workspace_invitations").select("status").eq("id", invitation.id).single(),
    );
    expect(accepted.status).toBe("accepted");
  } finally {
    await otherBrowser.close();
    if (workspaceId) await admin.from("workspaces").delete().eq("id", workspaceId);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  }
});

test("stale all-device recovery leaves the current account signed in", async ({
  baseURL,
  page,
}) => {
  const { admin } = localAuthFixture(baseURL);
  const suffix = randomUUID().slice(0, 8);
  const slug = `mosslight-account-${suffix}`;
  const accountA = `riley-${suffix}@example.test`;
  const accountB = `jamie-${suffix}@example.test`;
  const workspacePath = `/w/${slug}`;
  const userIds: string[] = [];
  let workspaceId: string | undefined;

  try {
    for (const email of [accountA, accountB]) {
      const created = await admin.auth.admin.createUser({ email, email_confirm: true });
      if (created.error) throw new Error("Could not create a local auth fixture.");
      userIds.push(created.data.user.id);
    }
    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: userIds[0],
        actor_email: accountA,
        requested_slug: slug,
        workspace_name: "Mosslight Studio",
      }),
    );
    workspaceId = workspace.id;
    await checked(
      admin.from("workspace_members").insert({
        email: accountB,
        kind: "human",
        role: "member",
        user_id: userIds[1],
        workspace_id: workspaceId,
      }),
    );
    await checked(
      admin
        .from("workspace_onboarding")
        .update({ status: "completed", completed_at: new Date().toISOString() })
        .eq("workspace_id", workspaceId),
    );

    let signOutPosts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/auth/signout") {
        signOutPosts += 1;
      }
    });
    const menuItem = page.getByRole("menuitem", { name: "Sign out everywhere" });
    await signInViaMagicLink(page, workspacePath, { baseURL, email: accountA });
    await page.route(
      "**/auth/signout",
      async (route) => {
        expect(route.request().method()).toBe("POST");
        const submitted = new URLSearchParams(route.request().postData() ?? "");
        expect(submitted.has("switchAccount")).toBe(false);
        await route.fulfill({ status: 303, headers: { location: "/recovery?signOut=failed" } });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: `Account: ${accountA}` }).click();
    await menuItem.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Wallie couldn’t sign you out",
    );
    const receipt = new URL(page.url());
    receipt.searchParams.set("switchAccount", "0");
    await signInViaMagicLink(page, workspacePath, { baseURL, email: accountB });

    await page.setViewportSize({ width: 320, height: 822 });
    expect((await page.goto(receipt.href))?.status()).toBe(200);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "open Account to try again",
    );
    await expect(page.locator('form[action="/auth/signout"]')).toHaveCount(0);
    await page.getByRole("link", { name: "Back to Wallie" }).click();
    await expect(page).toHaveURL((url) => url.pathname === workspacePath);
    const currentAccount = page.getByRole("button", { name: `Account: ${accountB}` });
    await expect(currentAccount).toBeVisible();
    expect(signOutPosts).toBe(1);

    await currentAccount.click();
    await menuItem.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in to Wallie");
    expect(signOutPosts).toBe(2);
  } finally {
    if (workspaceId) await admin.from("workspaces").delete().eq("id", workspaceId);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  }
});

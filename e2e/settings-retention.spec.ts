import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import { signInViaMagicLink } from "./helpers/auth";

test("factory retention serializes workspace editors and rechecks shortening against the saved limits", async ({
  baseURL,
  browser,
  page,
}, info) => {
  test.skip(process.env.WALLIE_RETENTION_E2E !== "1", "Requires disposable local Supabase.");
  test.setTimeout(120_000);
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  const local = (url: string | undefined) =>
    Boolean(url && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(new URL(url).origin));
  if (!api || !key || !local(api) || !local(baseURL))
    throw new Error("Use only loopback fixtures.");
  const admin = createClient<Database>(api, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const editorContext = await browser.newContext({
    baseURL,
    viewport: { width: 375, height: 850 },
    reducedMotion: "reduce",
  });
  const viewerContext = await browser.newContext({ baseURL });
  const slug = `fernline-studio-${randomUUID().slice(0, 8)}`;
  const users: string[] = [];
  let workspaceId: string | undefined;
  async function user(label: string) {
    const email = `${slug}-${label}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    users.push(data.user.id);
    return { email, id: data.user.id };
  }

  try {
    const owner = await user("owner");
    const { data: workspace, error } = await admin.rpc("create_workspace", {
      actor_email: owner.email,
      actor_user_id: owner.id,
      requested_slug: slug,
      workspace_name: "Fernline Studio",
    });
    if (error) throw error;
    workspaceId = workspace.id;
    const [editor, viewer] = await Promise.all([user("editor"), user("viewer")]);
    await admin
      .from("workspace_members")
      .insert([
        {
          workspace_id: workspaceId,
          user_id: editor.id,
          email: editor.email,
          kind: "human",
          role: "admin",
        },
        {
          workspace_id: workspaceId,
          user_id: viewer.id,
          email: viewer.email,
          kind: "human",
          role: "member",
        },
      ])
      .throwOnError();
    await admin
      .from("workspace_onboarding")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("workspace_id", workspaceId)
      .throwOnError();

    const { data: factories } = await admin
      .from("factories")
      .select("id, is_default")
      .eq("workspace_id", workspaceId)
      .throwOnError();
    const factory = factories?.find(({ is_default }) => is_default);
    if (!factory) throw new Error("The workspace has no default factory.");
    const { data: feedback } = await admin
      .from("factories")
      .insert({
        workspace_id: workspaceId,
        name: "Customer feedback",
        slug: `feedback-${randomUUID().slice(0, 8)}`,
        is_default: false,
      })
      .select("id")
      .single()
      .throwOnError();
    // Retention lives on the default factory's Policies page (owners and admins only).
    const path = `/w/${slug}/policies?factory=${factory.id}#run-retention`;
    const endpoint = `/api/workspaces/${workspaceId}/factories/${factory.id}/run-retention`;
    const feedbackEndpoint = `/api/workspaces/${workspaceId}/factories/${feedback.id}/run-retention`;
    const indefinite = { transcriptDays: null, evidenceDays: null, contextDays: null };
    const initial = { ...indefinite, transcriptDays: 30 };
    const editorPage = await editorContext.newPage();
    const viewerPage = await viewerContext.newPage();
    await signInViaMagicLink(page, path, { baseURL, email: owner.email });
    const initialSave = await page.request.put(endpoint, {
      data: { expected: indefinite, retention: initial, confirmShortening: true },
    });
    expect(initialSave.status()).toBe(200);
    await page.reload();
    await signInViaMagicLink(editorPage, path, { baseURL, email: editor.email });
    await signInViaMagicLink(viewerPage, path, { baseURL, email: viewer.email });
    const transcript = (tab: typeof page) =>
      tab.getByRole("spinbutton", { name: "Transcript retention (days)", exact: true });
    const save = (tab: typeof page) => tab.getByRole("button", { name: "Save retention" });
    await expect(transcript(page)).toHaveValue("30");
    await expect(transcript(editorPage)).toHaveValue("30");
    await expect(transcript(viewerPage)).toHaveCount(0);
    expect((await viewerPage.request.get(endpoint)).status()).toBe(403);
    expect(
      (
        await viewerPage.request.put(endpoint, {
          data: { expected: initial, retention: indefinite, confirmShortening: false },
        })
      ).status(),
    ).toBe(403);

    await transcript(page).fill("90");
    await save(page).click();
    await expect(page.getByText(/Retention saved/)).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    const newer = { ...initial, transcriptDays: 90 };
    await transcript(editorPage).fill("60");
    await save(editorPage).click();
    await expect(
      editorPage
        .getByRole("form", { name: "Run retention for Default factory" })
        .getByRole("alert"),
    ).toContainText("Retention limits changed.");
    await expect(transcript(editorPage)).toHaveValue("60");
    await expect(transcript(editorPage)).toHaveAccessibleDescription(/Previously loaded: 30 days/);
    const reload = editorPage.getByRole("button", { name: "Reload saved limits" });
    await expect(reload).toBeFocused();
    await editorPage.screenshot({ path: info.outputPath("retention-stale-mobile.png") });

    await reload.click();
    await expect(transcript(editorPage)).toHaveAccessibleDescription(/Saved: 90 days/);
    await expect(transcript(editorPage)).toHaveValue("60");
    await save(editorPage).click();
    const confirm = editorPage.getByRole("alertdialog", {
      name: "Shorten retention limits for Default factory?",
    });
    await expect(
      confirm.getByRole("table", { name: "Limits that will shorten" }).getByRole("row", {
        name: "Transcripts 90 days 60 days",
      }),
    ).toBeVisible();
    await expect(confirm.getByRole("button", { name: "Keep saved limits" })).toBeFocused();
    await editorPage.screenshot({ path: info.outputPath("retention-confirm-mobile.png") });
    await confirm.getByRole("button", { name: "Keep saved limits" }).click();
    expect(await (await page.request.get(endpoint)).json()).toEqual({ retention: newer });
    const next = { ...newer, transcriptDays: 60 };
    expect(
      (
        await editorPage.request.put(endpoint, {
          data: { expected: newer, retention: next, confirmShortening: false },
        })
      ).status(),
    ).toBe(422);
    await save(editorPage).click();
    await confirm.getByRole("button", { name: "Apply retention limits" }).click();
    await expect(editorPage.getByText(/Retention saved/)).toBeVisible();
    expect(await (await page.request.get(endpoint)).json()).toEqual({ retention: next });

    const concurrent = await Promise.all(
      [page, editorPage].map((tab, index) =>
        tab.request.put(endpoint, {
          data: {
            expected: next,
            retention: { ...next, transcriptDays: index === 0 ? 100 : 120 },
            confirmShortening: false,
          },
        }),
      ),
    );
    expect(concurrent.map((response) => response.status()).sort()).toEqual([200, 409]);
    const winner = concurrent.find((response) => response.status() === 200);
    expect(await (await page.request.get(endpoint)).json()).toEqual(await winner?.json());

    // Another factory in the same workspace keeps its own (indefinite) limits.
    expect(await (await page.request.get(feedbackEndpoint)).json()).toEqual({
      retention: indefinite,
    });
    // The old Settings link forwards to that factory's Policies page.
    await page.goto(`/w/${slug}/settings?category=advanced&factory=${feedback.id}#run-history`);
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/w/${slug}/policies` &&
        url.searchParams.get("factory") === feedback.id &&
        url.hash === "#run-retention",
    );
    await expect(
      page.getByRole("form", { name: "Run retention for Customer feedback" }),
    ).toBeVisible();
    await expect(transcript(page)).toHaveValue("");
  } finally {
    await Promise.all([editorContext.close(), viewerContext.close()]);
    if (workspaceId) await admin.from("workspaces").delete().eq("id", workspaceId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  }
});

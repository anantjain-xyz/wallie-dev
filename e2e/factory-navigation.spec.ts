import { randomUUID } from "node:crypto";

import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import { signInViaMagicLink } from "./helpers/auth";
import {
  openWorkspaceFactoryPicker,
  selectDropdownOption,
  selectWorkspaceFactory,
  workspaceFactoryChoices,
  workspaceFactoryPicker,
} from "./helpers/select";

type Admin = SupabaseClient<Database>;

function localUrl(value: string | undefined) {
  if (!value) throw new Error("Set the disposable local app and Supabase URLs.");
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Factory navigation qualification requires loopback services.");
  }
  return url.origin;
}

async function read<T>(operation: PromiseLike<{ data: T; error: unknown }>) {
  const { data, error } = await operation;
  if (error) throw error;
  if (data == null) throw new Error("The navigation fixture row was not returned.");
  return data;
}

async function write(operation: PromiseLike<{ error: unknown }>) {
  const { error } = await operation;
  if (error) throw error;
}

async function createUser(admin: Admin, email: string) {
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error) throw error;
  return data.user.id;
}

async function seedFactoryWork(
  admin: Admin,
  {
    workspaceId,
    factoryId,
    title,
    isDefault,
    count,
    firstNumber,
    actorMemberId,
  }: {
    workspaceId: string;
    factoryId: string;
    title: string;
    isDefault: boolean;
    count: number;
    firstNumber: number;
    actorMemberId?: string;
  },
) {
  const pipeline = isDefault
    ? await read(
        admin
          .from("pipelines")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("is_default", true)
          .single(),
      )
    : await read(
        admin
          .from("pipelines")
          .insert({ workspace_id: workspaceId, factory_id: factoryId, name: title })
          .select("id")
          .single(),
      );
  const stage = isDefault
    ? await read(
        admin
          .from("pipeline_stages")
          .select("id,slug")
          .eq("pipeline_id", pipeline.id)
          .eq("slug", "plan")
          .single(),
      )
    : await read(
        admin
          .from("pipeline_stages")
          .insert({
            workspace_id: workspaceId,
            pipeline_id: pipeline.id,
            name: title,
            slug: "deliver",
            position: 1,
          })
          .select("id,slug")
          .single(),
      );
  const sessions = await read(
    admin
      .from("sessions")
      .insert(
        Array.from({ length: count }, (_, index) => ({
          workspace_id: workspaceId,
          factory_id: factoryId,
          pipeline_id: pipeline.id,
          current_stage_id: stage.id,
          number: firstNumber + index,
          title: `${title} session ${index + 1}`,
          creator_member_id: actorMemberId,
        })),
      )
      .select("id,number,title"),
  );
  const implementation = await read(
    admin
      .from("factory_agent_prompt_revisions")
      .select("id,agent_id,factory_agents!inner(is_default)")
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factoryId)
      .eq("revision_number", 1)
      .eq("factory_agents.is_default", true)
      .single(),
  );
  await write(
    admin.from("agent_runs").insert(
      sessions.map((session): Database["public"]["Tables"]["agent_runs"]["Insert"] => ({
        agent_id: implementation.agent_id,
        agent_prompt_revision_id: implementation.id,
        workspace_id: workspaceId,
        session_id: session.id,
        stage_id: stage.id,
        triggered_by_member_id: actorMemberId,
        model_name: "gpt-5.5",
        model_provider: "codex",
        run_type: "research",
        status: "success",
      })),
    ),
  );
  return { stage, sessions };
}

async function selectFactory(page: Page, name: string) {
  await selectWorkspaceFactory(page, { label: name });
}

async function expectFactoryOptions(page: Page, labels: string[]) {
  const popup = await openWorkspaceFactoryPicker(page);
  const choices = workspaceFactoryChoices(popup);
  await expect(choices).toHaveCount(labels.length);
  for (const [index, label] of labels.entries()) {
    await expect(choices.nth(index)).toHaveAccessibleName(label);
  }
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ animations: "disabled", caret: "hide", fullPage: true, path });
  await info.attach(name, { contentType: "image/png", path });
}

test("a factory switch wins before its route commits and an unconfirmed draft retries in its original factory", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_QUALIFICATION !== "1",
    "Requires a disposable local Supabase stack.",
  );
  const app = localUrl(baseURL);
  const url = localUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Export the disposable local Supabase keys.");
  const admin = createClient<Database>(url, key, { auth: { persistSession: false } });
  const slug = `draft-recovery-${randomUUID().slice(0, 8)}`;
  const email = `${slug}-owner@example.test`;
  const ownerId = await createUser(admin, email);
  let workspaceId: string | undefined;
  const createResponse = Promise.withResolvers<void>();
  const archiveResponse = Promise.withResolvers<void>();
  const failures: { step: string; error: unknown }[] = [];
  try {
    const workspace = await read(
      admin.rpc("create_workspace", {
        actor_user_id: ownerId,
        actor_email: email,
        requested_slug: slug,
        workspace_name: "Studio North",
      }),
    );
    workspaceId = workspace.id;
    await write(
      admin
        .from("workspace_onboarding")
        .update({ status: "completed" })
        .eq("workspace_id", workspaceId),
    );
    const original = await read(
      admin
        .from("factories")
        .select("id,name")
        .eq("workspace_id", workspaceId)
        .eq("is_default", true)
        .single(),
    );
    const archive = await read(
      admin.rpc("create_factory", {
        p_workspace_id: workspaceId,
        p_actor_user_id: ownerId,
        p_name: "Legacy studio",
        p_slug: "legacy-studio",
      }),
    );
    await seedFactoryWork(admin, {
      workspaceId,
      factoryId: original.id,
      title: "Studio brief",
      isDefault: true,
      count: 1,
      firstNumber: 1,
    });

    const sessions = `/w/${slug}/sessions`;
    const source = `${sessions}?factory=${original.id}`;
    const archived = `${sessions}?factory=${archive.id}`;
    const isArchivedSessions = (target: URL) =>
      target.pathname === sessions && target.searchParams.get("factory") === archive.id;
    const canonicalUrl = `${sessions}/1`;
    const prompt = "Write the next studio brief";
    const requests: unknown[] = [];
    await page.route(
      (target) => target.pathname === `/api/workspaces/${workspaceId}/session-repositories`,
      (route) =>
        route.fulfill({
          json: {
            defaultGithubRepositoryId: "repo-fixture",
            factoryId: original.id,
            linearIssueLinking: false,
            pipelineId: "pipeline-fixture",
            repositoryOptions: [{ id: "repo-fixture", fullName: "studio-north/briefs" }],
            stageOptions: [{ id: "plan-fixture", name: "Plan", position: 0, description: "" }],
          },
        }),
    );
    await page.route("**/api/sessions", async (route, request) => {
      if (request.method() !== "POST") return route.fallback();
      requests.push(request.postDataJSON());
      if (requests.length === 1) {
        await createResponse.promise;
        await route.abort("failed");
      } else {
        await route.fulfill({ status: 201, json: { canonicalUrl, number: 1 } });
      }
    });
    await page.route(isArchivedSessions, async (route) => {
      await archiveResponse.promise;
      await route.continue();
    });
    await signInViaMagicLink(page, source, { baseURL: app, email });
    await page.getByRole("button", { name: "New session", exact: true }).click();
    const composer = page.getByRole("dialog", { name: "New session", exact: true });
    await composer.getByLabel("Prompt", { exact: true }).fill(prompt);
    await composer.getByRole("button", { name: "Start session", exact: true }).click();
    const preview = page.locator("[data-session-creation]");
    await expect(preview).toBeVisible();
    await Promise.all([
      page.waitForRequest((request) => isArchivedSessions(new URL(request.url())), {
        timeout: 5_000,
      }),
      selectFactory(page, "Legacy studio"),
    ]);
    await expect(page).toHaveURL(source);
    await expect(preview).toBeHidden();
    createResponse.resolve();
    const recover = page.getByRole("button", { name: "Open draft", exact: true });
    await expect(recover).toBeVisible();
    await expect(composer).toBeHidden();
    await write(
      admin.rpc("archive_factory", {
        p_workspace_id: workspaceId,
        p_factory_id: archive.id,
        p_actor_user_id: ownerId,
        p_reason: "Verify draft recovery after the destination is archived",
      }),
    );
    archiveResponse.resolve();

    await expect(page).toHaveURL(archived);
    await expect(page.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(workspaceFactoryPicker(page)).toHaveText("Factory unavailable");
    await expect(page.getByRole("button", { name: "New session", exact: true })).toBeEnabled();
    await expect(preview).toBeHidden();
    await capture(page, info, "archived-browse-with-draft-recovery");

    await recover.click();
    await expect(page).toHaveURL(`${source}&create=1`);
    await expect(composer.getByLabel("Prompt", { exact: true })).toHaveValue(prompt);
    await expect(composer.getByText(original.name, { exact: true })).toBeVisible();
    await capture(page, info, "recovered-original-factory-draft");
    await composer.getByRole("button", { name: "Retry original request", exact: true }).click();
    await expect(page).toHaveURL(canonicalUrl);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      factoryId: original.id,
      promptMd: prompt,
      requestId: expect.stringMatching(
        /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu,
      ),
    });
    expect(requests[1]).toEqual(requests[0]);
  } catch (error) {
    failures.push({ step: "Draft recovery", error });
  } finally {
    createResponse.resolve();
    archiveResponse.resolve();
    try {
      if (workspaceId) await write(admin.from("workspaces").delete().eq("id", workspaceId));
    } catch (error) {
      failures.push({ step: "Workspace cleanup", error });
    }
    try {
      await write(admin.auth.admin.deleteUser(ownerId));
    } catch (error) {
      failures.push({ step: "Auth cleanup", error });
    }
  }
  if (failures.length === 1) throw failures[0].error;
  if (failures.length > 1) {
    const messages = failures.map(({ step, error }) => {
      const message =
        error && typeof error === "object" && "message" in error ? error.message : error;
      return `${step}: ${String(message)}`;
    });
    throw new AggregateError(
      failures.map(({ error }) => error),
      messages.join("\n"),
    );
  }
});

test("factory navigation scopes lists, resets incompatible filters, and hides restricted factories", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_QUALIFICATION !== "1",
    "Requires a disposable local Supabase stack.",
  );
  test.setTimeout(90_000);
  const app = localUrl(baseURL);
  const url = localUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Export the disposable local Supabase keys.");
  }
  const admin = createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const slug = `factory-nav-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `${slug}-owner@example.test`;
  const memberEmail = `${slug}-member@example.test`;
  const ownerId = await createUser(admin, ownerEmail);
  let memberId: string | undefined;
  let workspaceId: string | undefined;
  try {
    memberId = await createUser(admin, memberEmail);
    const workspace = await read(
      admin.rpc("create_workspace", {
        actor_user_id: ownerId,
        actor_email: ownerEmail,
        requested_slug: slug,
        workspace_name: "Factory navigation qualification",
      }),
    );
    workspaceId = workspace.id;
    const current = await read(
      admin
        .from("workspace_members")
        .insert({
          workspace_id: workspace.id,
          user_id: memberId,
          email: memberEmail,
          full_name: "Jamie Sample",
          kind: "human",
          role: "member",
        })
        .select("id")
        .single(),
    );
    const createFactory = (name: string, factorySlug: string) =>
      read(
        admin.rpc("create_factory", {
          p_workspace_id: workspace.id,
          p_actor_user_id: ownerId,
          p_name: name,
          p_slug: factorySlug,
        }),
      );
    const defaultFactory = await read(
      admin
        .from("factories")
        .select("id,name")
        .eq("workspace_id", workspace.id)
        .eq("is_default", true)
        .single(),
    );
    const visibleFactory = await createFactory("Customer tools", "customer-tools");
    const restrictedFactory = await createFactory("Restricted factory", "restricted-factory");
    await write(
      admin.rpc("grant_factory_membership", {
        p_workspace_id: workspace.id,
        p_actor_user_id: ownerId,
        p_factory_id: visibleFactory.id,
        p_member_id: current.id,
        p_role: "member",
      }),
    );
    await write(
      admin
        .from("workspace_onboarding")
        .update({ status: "completed", completed_at: new Date().toISOString() })
        .eq("workspace_id", workspace.id),
    );
    const initial = await seedFactoryWork(admin, {
      workspaceId: workspace.id,
      factoryId: defaultFactory.id,
      isDefault: true,
      title: "Default",
      count: 1,
      firstNumber: 1,
    });
    const visible = await seedFactoryWork(admin, {
      workspaceId: workspace.id,
      factoryId: visibleFactory.id,
      isDefault: false,
      title: "Customer tools",
      count: 1,
      firstNumber: 2,
      actorMemberId: current.id,
    });
    await seedFactoryWork(admin, {
      workspaceId: workspace.id,
      factoryId: restrictedFactory.id,
      isDefault: false,
      title: "Restricted",
      count: 2,
      firstNumber: 3,
    });

    const workspacePath = `/w/${workspace.slug}`;
    const agentsPath = `${workspacePath}/agents`;
    const sessionsPath = `${workspacePath}/sessions`;
    const runsPath = `${workspacePath}/runs`;
    const defaultLink = page.getByRole("link", { name: /Open session #\d+: Default session 1/ });
    const visibleLink = page.getByRole("link", {
      name: /Open session #\d+: Customer tools session 1/,
    });
    const factory = workspaceFactoryPicker(page);
    const launcher = page
      .locator("[data-shell-header]")
      .getByRole("button", { name: "New session", exact: true });
    const composer = page.getByRole("dialog", { name: "New session", exact: true });
    const destination = composer.getByRole("combobox", { name: "Factory", exact: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, sessionsPath, { baseURL: app, email: memberEmail });
    await page.goto(
      `${sessionsPath}?factory=${defaultFactory.id}&stage=${initial.stage.slug}&q=session&sort=oldest`,
    );
    await expect(defaultLink).toBeVisible();
    await expect(visibleLink).toHaveCount(0);
    await expectFactoryOptions(page, ["All factories", defaultFactory.name, visibleFactory.name]);
    const factoryGroup = page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Factory", exact: true });
    await selectFactory(page, "Customer tools");
    await expect(visibleLink).toBeVisible();
    await expect(defaultLink).toHaveCount(0);
    const switchedQuery = new URL(page.url()).searchParams;
    expect(switchedQuery.get("factory")).toBe(visibleFactory.id);
    expect(switchedQuery.has("stage")).toBe(false);
    expect(switchedQuery.get("q")).toBe("session");
    expect(switchedQuery.get("sort")).toBe("oldest");
    const factoryPath = `${workspacePath}/factory`;
    await expect(factoryGroup).toHaveAttribute(
      "href",
      `${factoryPath}?factory=${visibleFactory.id}`,
    );
    await factoryGroup.click();
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText(
        `What is live in ${visibleFactory.name}, what is set up, and what to do next.`,
        { exact: true },
      ),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get("factory")).toBe(visibleFactory.id);
    // Factory's pages are the rail's Factory group, open on arrival; no second column.
    const factoryViews = page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("navigation", { name: "Factory views" });
    await expect(
      page
        .getByRole("navigation", { name: "Workspace navigation" })
        .getByRole("button", { name: "Factory pages", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(factoryGroup).toHaveAttribute("aria-current", "page");
    await expect(factoryViews.locator('[aria-current="page"]')).toHaveText("Overview");
    await expect(page.locator("[data-workspace-subnav]")).toBeHidden();
    await expect(
      factoryViews.getByRole("link", { name: "Runtime & Releases", exact: true }),
    ).toHaveCount(0);
    await factoryViews.getByRole("link", { name: "Agents", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Agents", exact: true, level: 1 }),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get("factory")).toBe(visibleFactory.id);
    await expectFactoryOptions(page, [defaultFactory.name, visibleFactory.name]);
    await expect(page.getByRole("link", { name: "New agent" })).toHaveCount(0);
    const agents = page.getByRole("region", { name: "Factory agents" });
    const secondaryAgentHref = await agents.getByRole("link").getAttribute("href");
    if (!secondaryAgentHref) throw new Error("Missing the delegated factory agent.");
    expect(new URL(secondaryAgentHref, app).searchParams.get("factory")).toBe(visibleFactory.id);
    await capture(page, info, "05-agents-desktop-light");
    const agentsUrl = page.url();
    await launcher.click();
    await expect(destination).toHaveText(visibleFactory.name);
    await destination.press("Enter");
    await expect(composer.getByRole("option")).toHaveText(
      [defaultFactory.name, visibleFactory.name].toSorted((left, right) =>
        left.localeCompare(right),
      ),
    );
    await page.keyboard.press("Escape");
    await expect(destination).toBeFocused();
    await expect(composer).toBeVisible();
    await selectDropdownOption(destination, defaultFactory.id);
    await expect(destination).toHaveText(defaultFactory.name);
    await expect(page).toHaveURL(agentsUrl);
    await composer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(factory).toHaveText(visibleFactory.name);
    await expect(launcher).toBeFocused();

    await page.goto(`${sessionsPath}/2?factory=${defaultFactory.id}`);
    await launcher.click();
    await expect(destination).toHaveText(visibleFactory.name);
    await composer.getByRole("button", { name: "Close", exact: true }).click();

    const wrongFactory = new URL(secondaryAgentHref, app);
    wrongFactory.searchParams.set("factory", defaultFactory.id);
    const wrongScope = await page.goto(wrongFactory.href);
    expect(wrongScope?.status()).toBe(404);
    await page.goto(`${agentsPath}?factory=${restrictedFactory.id}`);
    await expect(
      page.getByRole("heading", { name: "Factory unavailable", exact: true }),
    ).toBeVisible();
    await expect(agents).toHaveCount(0);
    await page.goto(`${sessionsPath}?factory=${visibleFactory.id}`);
    await selectFactory(page, "All factories");
    const ledger = page.getByRole("table", { name: "Sessions", exact: true });
    await expect(ledger.getByRole("row")).toHaveCount(3);
    await expect(defaultLink).toBeVisible();
    await expect(visibleLink).toBeVisible();
    await expect(page.getByText(/Restricted/u)).toHaveCount(0);
    await capture(page, info, "01-desktop-light-authorized-factories");

    await page.goto(`${sessionsPath}?factory=${restrictedFactory.id}`);
    await expect(
      page.getByRole("heading", { name: "Factory unavailable", exact: true }),
    ).toBeVisible();
    await expect(ledger).toHaveCount(0);
    await expect(page.getByText(/Restricted/u)).toHaveCount(0);
    await capture(page, info, "04-restricted-factory-unavailable");

    await page.goto(`${sessionsPath}?factory=${visibleFactory.id}`);
    await page
      .getByRole("navigation", { name: "Workspace navigation", exact: true })
      .getByRole("link", { name: "Analytics", exact: true })
      .press("Enter");
    const runsEntry = page
      .getByRole("navigation", { name: "Analytics views", exact: true })
      .getByRole("link", { name: "Runs", exact: true });
    const scopedRuns = `${runsPath}?factory=${visibleFactory.id}`;
    await expect(runsEntry).toHaveAttribute("href", scopedRuns);
    await runsEntry.press("Enter");
    await expect(page).toHaveURL(scopedRuns);
    await expect(runsEntry).toHaveAttribute("aria-current", "page");
    const runs = page.getByRole("table", { name: /^Runs/ });
    const runRows = runs.locator("tbody").getByRole("row");
    await expect(runRows).toHaveCount(1);
    await expect(runs).toContainText("Customer tools session 1");

    const defaultSession = initial.sessions[0];
    if (!defaultSession) throw new Error("Missing the default session fixture.");
    await page.goto(
      `${runsPath}?factory=${defaultFactory.id}&sessionId=${defaultSession.id}&stageId=${initial.stage.id}`,
    );
    await expect(runRows).toHaveCount(1);
    await selectFactory(page, "Customer tools");
    await expect(runs).toContainText("Customer tools session 1");
    expect(new URL(page.url()).searchParams.has("stageId")).toBe(false);
    expect(new URL(page.url()).searchParams.has("sessionId")).toBe(false);
    await selectFactory(page, "All factories");
    await expect(runRows).toHaveCount(2);
    await expect(runs.getByText(/Restricted/u)).toHaveCount(0);

    await page.setViewportSize({ width: 320, height: 844 });
    // Below `sm` the filters live in a bottom sheet behind one "Filters" button.
    await page.getByRole("button", { name: /^Filters, 0 applied$/u }).click();
    const filterSheet = page.getByRole("dialog", { name: "Filters", exact: true });
    const statusGroup = filterSheet.getByRole("group", { name: "Status", exact: true });
    // The radio is visually hidden; its chip (the label text) takes the tap.
    await statusGroup.getByText("Canceled", { exact: true }).click();
    await expect(statusGroup.getByRole("radio", { name: "Canceled", exact: true })).toBeChecked();
    await expect(page).toHaveURL((url) => url.searchParams.get("status") === "canceled");
    await filterSheet.getByRole("button", { name: "Show runs", exact: true }).click();
    await expect(filterSheet).toBeHidden();
    await expect(page.getByRole("heading", { name: "No runs match these filters" })).toBeVisible();
    await page
      .getByRole("group", { name: "Applied run filters", exact: true })
      .getByRole("link", { name: "Clear all", exact: true })
      .press("Enter");
    await expect(page).toHaveURL(`${runsPath}?factory=all`);
    await expect(runRows).toHaveCount(2);
    await capture(page, info, "06-runs-narrow");
    await runs.getByRole("link", { name: /^Customer tools session 1 —/ }).press("Enter");
    await expect(page).toHaveURL((url) => url.pathname.startsWith(`${runsPath}/`));
    await page
      .getByRole("navigation", { name: "On this page", exact: true })
      .getByRole("link", { name: "Transcript", exact: true })
      .press("Enter");
    await expect(page).toHaveURL(/#run-transcript$/u);
    await expect(page.getByRole("region", { name: "Evidence", exact: true })).toBeVisible();

    await page.goto(`${runsPath}?factory=${restrictedFactory.id}`);
    await expect(page.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(runs).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`${workspacePath}?factory=${visibleFactory.id}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(
      page.getByText("Customer tools session 1", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(page.getByText("Default session 1", { exact: true })).toHaveCount(0);
    await expectFactoryOptions(page, ["All factories", defaultFactory.name, visibleFactory.name]);
    await capture(page, info, "02-mobile-dark-factory-selector");
    const trigger = page.getByRole("button", { name: "Workspace navigation: Sessions" });
    await trigger.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Workspace pages" });
    await expect(drawer.getByRole("link", { name: "Sessions", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(drawer.getByRole("link", { name: "Factory", exact: true })).toHaveAttribute(
      "href",
      `${factoryPath}?factory=${visibleFactory.id}`,
    );
    await capture(page, info, "03-mobile-dark-navigation-drawer");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();

    const views = page.getByRole("navigation", { name: "Sessions views" });
    await views.getByRole("link", { name: "List" }).click();
    await expect(page).toHaveURL(`${sessionsPath}?factory=${visibleFactory.id}&scope=active`);
    await expect(page.getByText("Customer tools session 1", { exact: true })).toBeVisible();
    await expect(page.getByText("Default session 1", { exact: true })).toHaveCount(0);
    await expect(views.getByRole("link", { name: "Board" })).toHaveAttribute(
      "href",
      `${workspacePath}?factory=${visibleFactory.id}`,
    );

    const visibleSession = visible.sessions[0];
    if (!visibleSession) throw new Error("Missing the delegated factory session fixture.");
    await page.goto(`${sessionsPath}/${visibleSession.number}`);
    await expect(page.getByRole("heading", { level: 1, name: visibleSession.title })).toBeVisible();
    const main = page.getByRole("main");
    const governancePath = `${workspacePath}/governance`;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`${governancePath}?factory=${visibleFactory.id}`);
    await expect(
      page.getByRole("heading", { name: "Factory manager access required" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage your app connections" })).toHaveAttribute(
      "href",
      /\/settings\?category=personal#connected-clients$/,
    );

    await write(
      admin.rpc("grant_factory_membership", {
        p_workspace_id: workspace.id,
        p_factory_id: visibleFactory.id,
        p_actor_user_id: ownerId,
        p_member_id: current.id,
        p_role: "manager",
      }),
    );
    const externalId = Number.parseInt(randomUUID().replaceAll("-", "").slice(0, 10), 16);
    const installation = await read(
      admin
        .from("github_installations")
        .insert({
          workspace_id: workspace.id,
          installation_id: externalId,
          installation_url: `https://github.test/installations/${externalId}`,
          app_id: 1,
          target_type: "Organization",
          target_name: "factory-demo",
          permissions: { contents: "write", pull_requests: "write" },
        })
        .select("id")
        .single(),
    );
    const repository = await read(
      admin
        .from("github_repositories")
        .insert({
          workspace_id: workspace.id,
          factory_id: visibleFactory.id,
          github_installation_id: installation.id,
          repo_id: externalId,
          name: "agent-control",
          full_name: "factory-demo/agent-control",
          private: true,
          html_url: "https://github.test/factory-demo/agent-control",
          default_branch: "main",
        })
        .select("id, full_name")
        .single(),
    );
    const budget = await read(
      admin.rpc("save_execution_policy", {
        p_workspace_id: workspace.id,
        p_actor_user_id: ownerId,
        p_expected_revision: 0,
        p_requirements: {
          version: 1,
          maxRepairAttempts: 2,
          maxExecutionMs: 30000,
          maxTotalTokens: 1000,
          maxCostUsd: 1,
        },
      }),
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(governancePath);
    await expect(page.getByRole("heading", { name: "Access", level: 1 })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Choose a factory", exact: true }),
    ).toBeVisible();
    await expect(factory).toHaveCount(0);
    const recoveryFactory = main.getByRole("combobox", { name: "Factory", exact: true });
    await expect(recoveryFactory).toHaveAccessibleDescription("Choose a factory");
    await recoveryFactory.press("Enter");
    const choices = page.getByRole("listbox", { name: "Factory", exact: true });
    await expect(workspaceFactoryChoices(choices)).toHaveText([
      "Choose a factory",
      visibleFactory.name,
    ]);
    await choices.getByRole("option", { name: visibleFactory.name, exact: true }).click();
    await expect(factory).toHaveText(visibleFactory.name);
    await expect(factory).toHaveAttribute("data-value", visibleFactory.id);
    await expect(
      page
        .getByRole("navigation", { name: "Factory views" })
        .getByRole("link", { name: "Access", exact: true }),
    ).toHaveAttribute("aria-current", "page");

    await page.getByRole("button", { name: "New service principal", exact: true }).click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Release runner");
    await expect(page.getByRole("textbox", { name: "Identifier", exact: true })).toHaveValue(
      "release-runner",
    );
    const principalCreated = page.waitForResponse(
      (response) =>
        response.url().endsWith("/service-principals") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Create service principal" }).click();
    expect((await principalCreated).status()).toBe(201);
    const principal = await read(
      admin.from("service_principals").select("id").eq("factory_id", visibleFactory.id).single(),
    );
    await expect(page).toHaveURL(
      `${governancePath}?factory=${visibleFactory.id}&principal=${principal.id}`,
    );
    await expect(
      main.getByRole("heading", { name: "Release runner", level: 1, exact: true }),
    ).toBeVisible();
    await main.getByRole("button", { name: "Approve grant", exact: true }).click();
    await selectDropdownOption(
      page.getByRole("combobox", { name: "Service principal", exact: true }),
      principal.id,
    );
    await selectDropdownOption(
      page.getByRole("combobox", { name: "Writable repository", exact: true }),
      repository.id,
    );
    await selectDropdownOption(
      page.getByRole("combobox", { name: "Execution policy", exact: true }),
      budget.id,
    );
    await selectDropdownOption(
      page.getByRole("combobox", { name: "Budget payer", exact: true }),
      current.id,
    );
    await page.getByLabel("Expires at", { exact: true }).fill(
      await page.evaluate(() => {
        const expiry = new Date(Date.now() + 2 * 60 * 60 * 1000);
        const local = new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60_000);
        return local.toISOString().slice(0, 16);
      }),
    );
    const grantApproved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/execution-grants") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Approve grant", exact: true }).click();
    expect((await grantApproved).status()).toBe(201);
    await expect(main.getByText("Machine command scopes", { exact: true })).toBeVisible();
    const grant = await read(
      admin
        .from("factory_execution_grants")
        .select("id,version,approved_by_member_id")
        .eq("factory_id", visibleFactory.id)
        .single(),
    );
    expect(grant).toMatchObject({ version: 1, approved_by_member_id: current.id });

    const fixtureSecretKey = "FACTORY_GOVERNANCE_FIXTURE_CREDENTIAL";
    const fixtureCiphertext = "unreadable-fixture-ciphertext";
    const sourceSecret = await read(
      admin
        .from("workspace_secrets")
        .insert({
          workspace_id: workspace.id,
          key: fixtureSecretKey,
          encrypted_value: fixtureCiphertext,
        })
        .select("id")
        .single(),
    );
    const assignedAgent = await read(
      admin
        .from("factory_agents")
        .select("id")
        .eq("factory_id", visibleFactory.id)
        .eq("is_default", true)
        .single(),
    );
    const credential = await read(
      admin.rpc("create_factory_secret_binding", {
        p_workspace_id: workspace.id,
        p_factory_id: visibleFactory.id,
        p_actor_user_id: ownerId,
        p_execution_grant_id: grant.id,
        p_execution_grant_version: grant.version,
        p_factory_agent_id: assignedAgent.id,
        p_agent_provider: "codex",
        p_workspace_secret_id: sourceSecret.id,
      }),
    );
    const credentialHref = `${governancePath}?factory=${visibleFactory.id}&binding=${credential.id}`;
    await page.goto(credentialHref);
    const ownership = main.locator("#credential-ownership");
    await expect(ownership.getByText(credential.id, { exact: true })).toBeVisible();
    await expect(
      ownership.getByRole("link", { name: "Release runner", exact: true }),
    ).toBeVisible();
    await expect(main).not.toContainText(fixtureSecretKey);
    await expect(main).not.toContainText(fixtureCiphertext);
    await expect(main).not.toContainText(sourceSecret.id);

    const grantHref = `${governancePath}?factory=${visibleFactory.id}&grant=${grant.id}`;
    await page.goto(grantHref);
    await expect(
      page.getByRole("button", {
        name: `Revoke grant v${grant.version} for Release runner · ${repository.full_name}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await capture(page, info, "08-governance-desktop-light");
    await page
      .getByRole("button", {
        name: `Revoke grant v${grant.version} for Release runner · ${repository.full_name}`,
        exact: true,
      })
      .click();
    const confirm = page.getByRole("alertdialog", {
      name: `Revoke execution grant v${grant.version}?`,
    });
    await expect(confirm).toContainText(
      `This removes the access granted to Release runner · ${repository.full_name}`,
    );
    await confirm
      .getByRole("textbox", { name: "Reason (optional)" })
      .fill("Rotate the release policy");
    const grantRevoked = page.waitForResponse(
      (response) =>
        response.url().endsWith("/execution-grants") && response.request().method() === "POST",
    );
    await confirm.getByRole("button", { name: "Revoke grant", exact: true }).click();
    expect((await grantRevoked).status()).toBe(200);
    await expect(main.getByText("Revoked", { exact: true }).first()).toBeVisible();
    const event = await read(
      admin
        .from("factory_audit_events")
        .select("id,actor_member_id")
        .eq("factory_id", visibleFactory.id)
        .eq("action", "execution_grant.revoked")
        .eq("detail->>id", grant.id)
        .single(),
    );
    expect(event.actor_member_id).toBe(current.id);
    const eventHref = `${governancePath}?factory=${visibleFactory.id}&event=${event.id}`;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(eventHref);
    await expect(
      main.getByText("Rotate the release policy", { exact: false }).first(),
    ).toBeVisible();
    const actorLink = main
      .getByText("Actor", { exact: true })
      .locator("..")
      .getByRole("link", { name: "Jamie Sample (current name)", exact: true });
    await expect(actorLink).toBeVisible();
    await expect(actorLink).toHaveAttribute(
      "href",
      `${governancePath}?factory=${visibleFactory.id}&actor=${event.actor_member_id}`,
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await capture(page, info, "09-governance-mobile-dark-audit");

    await page.goto(`${governancePath}?factory=${defaultFactory.id}&event=${event.id}`);
    await expect(page.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();

    const settingsUrl = `${workspacePath}/settings?category=workspace&factory=${visibleFactory.id}`;
    await page.goto(settingsUrl);
    await launcher.click();
    await expect(destination).toHaveText("Choose a factory");
    await expect(composer.getByRole("button", { name: "Start session" })).toBeDisabled();
    await expect(page).toHaveURL(settingsUrl);

    const liveGrant = await read(
      admin.rpc("approve_factory_execution_grant", {
        p_workspace_id: workspace.id,
        p_factory_id: visibleFactory.id,
        p_actor_user_id: ownerId,
        p_service_principal_id: principal.id,
        p_github_repository_id: repository.id,
        p_read_context_repository_ids: [],
        p_tool_ids: [],
        p_command_scopes: ["sessions:read"],
        p_execution_policy_revision_id: budget.id,
        p_budget_payer_member_id: current.id,
        p_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        p_expected_version: 0,
      }),
    );
    for (const factory of [visibleFactory, restrictedFactory]) {
      await write(
        admin.rpc("archive_additional_factory", {
          p_workspace_id: workspace.id,
          p_factory_id: factory.id,
          p_actor_user_id: ownerId,
        }),
      );
    }
    await page.goto(eventHref);
    await expect(page).toHaveURL(eventHref);
    await expect(
      page.getByRole("list", { name: "Selected audit event" }).getByRole("listitem"),
    ).toHaveCount(1);
    await expect(main.getByText("Rotate the release policy", { exact: true })).toBeVisible();
    await expect(main.getByText("This factory is archived.", { exact: true })).toBeVisible();
    const archivedScope = page.getByTitle(`${visibleFactory.name} (archived)`, { exact: true });
    await expect(archivedScope).toBeVisible();
    await expect(archivedScope).toHaveText(`Factory: ${visibleFactory.name} (archived)`);
    await expect(page.getByRole("heading", { name: "Access audit" })).toHaveCount(0);
    await expect(workspaceFactoryPicker(page)).toHaveCount(0);

    const liveGrantHref = `${governancePath}?factory=${visibleFactory.id}&grant=${liveGrant.id}`;
    await page.goto(liveGrantHref);
    await expect(main.getByRole("heading", { name: "Permissions", exact: true })).toBeVisible();
    await expect(main.getByRole("button", { name: /Revoke grant/ })).toHaveCount(0);
    await expect(main.getByRole("heading", { name: "Machine tokens", exact: true })).toHaveCount(0);
    await page.goto(`${governancePath}?factory=${visibleFactory.id}`);
    await expect(main.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(main.getByRole("link", { name: "Manage factories" })).toHaveAttribute(
      "href",
      `${workspacePath}/settings?category=workspace#factories`,
    );
    await expect(main.getByRole("link", { name: "View all sessions" })).toHaveCount(0);
    await expect(main.getByText(visibleFactory.name, { exact: true })).toHaveCount(0);

    await write(
      admin.rpc("grant_factory_membership", {
        p_workspace_id: workspace.id,
        p_factory_id: defaultFactory.id,
        p_actor_user_id: ownerId,
        p_member_id: current.id,
        p_role: "manager",
      }),
    );
    await page.goto(`${governancePath}?factory=${restrictedFactory.id}&event=${event.id}`);
    await expect(main.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(main.getByText(/Rotate the release policy|Restricted factory/)).toHaveCount(0);
    await write(
      admin.rpc("revoke_factory_membership", {
        p_workspace_id: workspace.id,
        p_factory_id: visibleFactory.id,
        p_actor_user_id: ownerId,
        p_member_id: current.id,
      }),
    );
    await page.goto(liveGrantHref);
    await expect(main.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(main.getByRole("heading", { name: "Permissions", exact: true })).toHaveCount(0);

    await signInViaMagicLink(page, sessionsPath, { baseURL: app, email: ownerEmail });
    await page.goto(`${governancePath}?factory=${restrictedFactory.id}&event=${event.id}`);
    await expect(main.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(main.getByRole("list", { name: "Selected audit event" })).toHaveCount(0);
  } finally {
    if (workspaceId) await write(admin.from("workspaces").delete().eq("id", workspaceId));
    if (memberId) await write(admin.auth.admin.deleteUser(memberId));
    await write(admin.auth.admin.deleteUser(ownerId));
  }
});

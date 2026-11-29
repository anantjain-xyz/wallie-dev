import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { expect, test, type APIResponse, type BrowserContext } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/supabase/database.types";

import { signInViaMagicLink } from "./helpers/auth";
import { selectDropdownOption } from "./helpers/select";

const registrationReceipt = z.object({ client: z.object({ id: z.string().uuid() }) });
const tokenReceipt = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int().positive(),
});

test.use({ screenshot: "off", trace: "off" });

function localOrigin(value: string | undefined) {
  const url = new URL(value ?? "");
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error("OAuth browser qualification requires a disposable loopback stack.");
  }
  return url.origin;
}

async function checked<T>(operation: PromiseLike<{ data: T; error: unknown }>) {
  const { data, error } = await operation;
  if (error) throw error;
  return data as NonNullable<T>;
}

async function readMcpResponse(response: APIResponse): Promise<unknown> {
  if (response.headers()["content-type"]?.includes("text/event-stream")) {
    // Legacy clients can receive a single buffered JSON-RPC message as an SSE event.
    const frame = (await response.text())
      .split(/\r?\n\r?\n/)
      .find((event) => /^data:/m.test(event));
    if (!frame) throw new Error("MCP did not return a JSON-RPC message.");
    return JSON.parse(
      frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    );
  }
  return response.json();
}

test("registers a client, consents with PKCE, rotates credentials and disconnects", async ({
  page,
  browser,
  baseURL,
  request,
}, testInfo) => {
  test.skip(process.env.WALLIE_OAUTH_E2E !== "1", "Requires disposable local Supabase.");
  test.setTimeout(100_000);
  const app = localOrigin(baseURL);
  const api = localOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Set the disposable Supabase service key.");
  const admin = createClient<Database>(api, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const slug = `oauth-proof-${randomUUID().slice(0, 8)}`;
  const email = `${slug}@example.test`;
  const clientName = "Release console";
  const account = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (account.error) throw account.error;
  const user = account.data.user;
  let workspaceId: string | undefined;
  let memberContext: BrowserContext | undefined;
  let consentingUserId: string | undefined;
  const callbackReferrers: (string | undefined)[] = [];
  const listener = createServer((request, response) => {
    if (request.url?.split("?")[0] === "/oauth-callback") {
      callbackReferrers.push(request.headers.referer);
    }
    response.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    response.end("OAuth fixture callback");
  });

  try {
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("OAuth callback did not bind.");
    const callback = new URL(`http://127.0.0.1:${address.port}/oauth-callback`);

    const workspace = await checked(
      admin.rpc("create_workspace", {
        actor_user_id: user.id,
        actor_email: email,
        requested_slug: slug,
        workspace_name: "OAuth qualification",
      }),
    );
    workspaceId = workspace.id;
    const [factory, member] = await Promise.all([
      checked(
        admin
          .from("factories")
          .select("id, name")
          .eq("workspace_id", workspace.id)
          .eq("is_default", true)
          .single(),
      ),
      checked(
        admin
          .from("workspace_members")
          .select("id")
          .eq("workspace_id", workspace.id)
          .eq("user_id", user.id)
          .single(),
      ),
    ]);
    const ordinal = randomInt(100_000_000, 1_000_000_000);
    const installation = await checked(
      admin
        .from("github_installations")
        .insert({
          app_id: 1,
          installation_id: ordinal,
          installation_url: "https://github.com/apps/oauth-qualification",
          permissions: { contents: "write" },
          target_name: slug,
          target_type: "Organization",
          workspace_id: workspace.id,
        })
        .select("id")
        .single(),
    );
    const repository = await checked(
      admin
        .from("github_repositories")
        .insert({
          workspace_id: workspace.id,
          factory_id: factory.id,
          github_installation_id: installation.id,
          repo_id: ordinal,
          name: "fixture",
          full_name: `${slug}/fixture`,
          html_url: `https://github.com/${slug}/fixture`,
          private: true,
          default_branch: "main",
        })
        .select("id")
        .single(),
    );
    await checked(
      admin
        .from("workspace_onboarding")
        .update({
          status: "completed",
          completed_at: new Date().toISOString(),
          selected_github_repository_id: repository.id,
        })
        .eq("workspace_id", workspace.id),
    );
    const policy = await checked(
      admin.rpc("save_execution_policy", {
        p_workspace_id: workspace.id,
        p_actor_user_id: user.id,
        p_expected_revision: 0,
        p_requirements: {
          version: 1,
          maxRepairAttempts: 2,
          maxExecutionMs: 30_000,
          maxTotalTokens: 1_000,
          maxCostUsd: 1,
        },
      }),
    );
    const scope = {
      p_workspace_id: workspace.id,
      p_factory_id: factory.id,
      p_actor_user_id: user.id,
    };
    const principal = await checked(
      admin.rpc("create_service_principal", {
        ...scope,
        p_name: "Release console principal",
        p_slug: "release-console",
      }),
    );
    const grant = await checked(
      admin.rpc("approve_factory_execution_grant", {
        ...scope,
        p_service_principal_id: principal.id,
        p_github_repository_id: repository.id,
        p_read_context_repository_ids: [],
        p_tool_ids: [],
        p_command_scopes: ["sessions:read"],
        p_execution_policy_revision_id: policy.id,
        p_budget_payer_member_id: member.id,
        p_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        p_expected_version: 0,
      }),
    );

    const consentingEmail = `${slug}-member@example.test`;
    const consentingAccount = await admin.auth.admin.createUser({
      email: consentingEmail,
      email_confirm: true,
    });
    if (consentingAccount.error) throw consentingAccount.error;
    consentingUserId = consentingAccount.data.user.id;
    const consentingMember = await checked(
      admin
        .from("workspace_members")
        .insert({
          workspace_id: workspace.id,
          user_id: consentingUserId,
          email: consentingEmail,
          full_name: "Release collaborator",
          kind: "human",
          role: "member",
        })
        .select("id")
        .single(),
    );
    await checked(
      admin.rpc("grant_factory_membership", {
        ...scope,
        p_member_id: consentingMember.id,
        p_role: "member",
      }),
    );

    const governance = `/w/${workspace.slug}/governance`;
    await signInViaMagicLink(page, governance, { baseURL: app, email });
    const workspaceOAuthPath = `/w/${workspace.slug}/settings?category=workspace#oauth-clients`;
    const workspaceOAuth = page.getByRole("link", { name: "Manage workspace OAuth clients" });
    await expect(workspaceOAuth).toHaveAttribute("href", workspaceOAuthPath);
    await workspaceOAuth.click();
    await expect(page).toHaveURL(
      (url) => url.pathname + url.search + url.hash === workspaceOAuthPath,
    );
    const clients = page.locator("#oauth-clients");
    await expect(
      page.getByRole("heading", { name: "Workspace", exact: true, level: 1 }),
    ).toBeVisible();
    const registrationDisclosure = clients
      .locator("summary")
      .filter({ has: page.getByText("Register OAuth client", { exact: true }) });
    await expect(registrationDisclosure).toBeVisible();
    await expect(clients.getByLabel("Client name")).toBeHidden();
    await registrationDisclosure.press("Enter");
    await clients.getByLabel("Client name").fill(clientName);
    await clients.getByLabel("Redirect URIs").fill(callback.href);
    await selectDropdownOption(
      clients.getByRole("combobox", { name: `${factory.name} execution grant` }),
      grant.id,
    );
    await clients.getByRole("checkbox", { name: "Read sessions" }).check();
    const registered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/oauth-clients"),
    );
    await clients.getByRole("button", { name: "Register OAuth client", exact: true }).click();
    const registration = await registered;
    expect(registration.status()).toBe(201);
    const clientId = registrationReceipt.parse(await registration.json()).client.id;
    await expect(clients.getByText(clientName, { exact: true })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("01-registered-oauth-client.png"),
      fullPage: true,
    });

    memberContext = await browser.newContext({ baseURL: app });
    const memberPage = await memberContext.newPage();
    await signInViaMagicLink(memberPage, `/w/${workspace.slug}/sessions`, {
      baseURL: app,
      email: consentingEmail,
    });
    await memberPage.goto(workspaceOAuthPath);
    await expect(
      memberPage.getByRole("heading", { name: "Workspace", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(memberPage.locator("#oauth-clients")).toHaveCount(0);
    await expect(memberPage.getByText("Register OAuth client", { exact: true })).toHaveCount(0);
    await expect(memberPage.getByText(clientName, { exact: true })).toHaveCount(0);
    function authorizationQuery(verifier: string, state: string, resource?: string) {
      const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: callback.href,
        scope: "sessions:read",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        state,
      });
      if (resource !== undefined) query.set("resource", resource);
      return query;
    }
    async function consent(capture: boolean, resource?: string) {
      const verifier = randomBytes(32).toString("base64url");
      const state = randomUUID();
      const query = authorizationQuery(verifier, state, resource);
      await memberPage.goto(`/oauth/authorize?${query}`);
      await expect(memberPage.getByText(`${clientName} is asking for access in`)).toBeVisible();
      await expect(memberPage.getByText("Read sessions", { exact: true }).first()).toBeVisible();
      if (resource) {
        await expect(memberPage.getByText(factory.name, { exact: true })).toBeVisible();
        const technical = memberPage.getByText("Technical details", { exact: true });
        await expect(memberPage.getByText("Issuer", { exact: true })).not.toBeVisible();
        await technical.click();
        await expect(memberPage.getByText("Issuer", { exact: true })).toBeVisible();
        await expect(memberPage.getByText(app, { exact: true })).toBeVisible();
        await expect(memberPage.getByText(resource, { exact: true })).toBeVisible();
        await technical.click();
        await expect(memberPage.getByRole("checkbox")).toHaveCount(0);
      } else {
        await memberPage.getByRole("checkbox", { name: factory.name, exact: true }).check();
      }
      if (capture) {
        await memberPage.screenshot({
          path: testInfo.outputPath(
            resource ? "05-mcp-exact-resource-consent.png" : "02-oauth-consent.png",
          ),
          fullPage: true,
        });
      }
      const previousCallbacks = callbackReferrers.length;
      const decision = memberPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/oauth/authorize/decision",
        { timeout: 10_000 },
      );
      await memberPage
        .getByRole("button", { name: "Allow access", exact: true })
        .click({ timeout: 10_000 });
      expect(
        (await decision).status(),
        "Consent POST must redirect to the registered callback",
      ).toBe(303);

      await memberPage.waitForURL(
        (url) => url.origin === callback.origin && url.pathname === callback.pathname,
        { timeout: 10_000, waitUntil: "domcontentloaded" },
      );
      expect(callbackReferrers).toHaveLength(previousCallbacks + 1);
      expect(
        callbackReferrers.at(-1) === undefined,
        "Callback does not receive the consent referrer",
      ).toBe(true);
      const result = new URL(memberPage.url()).searchParams;
      expect(result.get("state")).toBe(state);
      expect(result.get("iss")).toBe(app);
      const code = result.get("code");
      if (!code) throw new Error("OAuth callback did not receive an authorization code.");
      return { code, verifier };
    }

    const token = (form: Record<string, string>) =>
      memberPage.request.post(`${app}/oauth/token`, { form: { client_id: clientId, ...form } });
    const exchange = ({ code, verifier }: Awaited<ReturnType<typeof consent>>, resource?: string) =>
      token({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: callback.href,
        ...(resource !== undefined && { resource }),
      });
    const refresh = (value: string, resource?: string) =>
      token({
        grant_type: "refresh_token",
        refresh_token: value,
        ...(resource !== undefined && { resource }),
      });
    const factoryPath = `/api/v1/workspaces/${workspace.id}/factories/${factory.id}`;
    const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });
    const readSessions = (value: string) =>
      request.get(`${factoryPath}/sessions`, { headers: bearer(value) });
    const pending = await consent(true);
    const wrongProof = await exchange({
      code: pending.code,
      verifier: randomBytes(32).toString("base64url"),
    });
    expect(wrongProof.status()).toBe(400);
    expect(await wrongProof.json()).toMatchObject({ error: "invalid_grant" });
    const exchanged = await exchange(pending);
    expect(exchanged.status()).toBe(200);
    expect(exchanged.headers()["cache-control"]).toContain("no-store");
    const original = tokenReceipt.parse(await exchanged.json());
    const firstRead = await readSessions(original.access_token);
    expect(firstRead.status()).toBe(200);
    expect(await firstRead.json()).toMatchObject({ items: [], nextCursor: null });
    const forbiddenCancel = await request.post(`${factoryPath}/sessions/${randomUUID()}/cancel`, {
      headers: { ...bearer(original.access_token), "Idempotency-Key": randomUUID() },
      data: { expectedRunId: randomUUID() },
    });
    expect(forbiddenCancel.status()).toBe(403);
    expect(await forbiddenCancel.json()).toMatchObject({ code: "forbidden" });

    const rotated = await refresh(original.refresh_token);
    expect(rotated.status()).toBe(200);
    const successor = tokenReceipt.parse(await rotated.json());
    expect(successor.refresh_token !== original.refresh_token).toBe(true);
    expect((await readSessions(original.access_token)).status()).toBe(401);
    expect((await readSessions(successor.access_token)).status()).toBe(200);
    const replay = await refresh(original.refresh_token);
    expect(replay.status()).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    const deniedSuccessor = await readSessions(successor.access_token);
    expect(deniedSuccessor.status()).toBe(401);
    expect(await deniedSuccessor.json()).toMatchObject({ code: "unauthorized" });

    const mcpPath = `${factoryPath}/mcp`;
    const mcpResource = new URL(mcpPath, app).href;
    const otherTarget = new URL(mcpPath.replace(factory.id, randomUUID()), app).href;
    const invalidTargetState = randomUUID();
    const targeting = authorizationQuery(
      randomBytes(32).toString("base64url"),
      invalidTargetState,
      otherTarget,
    );
    await memberPage.goto(`/oauth/authorize?${targeting}`);
    await memberPage.waitForURL(
      (url) => url.origin === callback.origin && url.pathname === callback.pathname,
      { timeout: 10_000 },
    );
    expect(Object.fromEntries(new URL(memberPage.url()).searchParams)).toEqual({
      error: "invalid_target",
      state: invalidTargetState,
      iss: app,
    });
    expect(callbackReferrers.at(-1)).toBeUndefined();

    const targetCode = await consent(true, mcpResource);
    for (const attempted of [undefined, otherTarget]) {
      const response = await exchange(targetCode, attempted);
      expect(response.status()).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_target" });
    }
    const targetResponse = await exchange(targetCode, mcpResource);
    expect(targetResponse.status()).toBe(200);
    const targetToken = tokenReceipt.parse(await targetResponse.json());
    const crossSurface = await readSessions(targetToken.access_token);
    expect(crossSurface.status()).toBe(401);
    expect(await crossSurface.json()).toMatchObject({ code: "unauthorized" });

    const mcp = (
      message: Record<string, unknown>,
      value: string,
      headers: Record<string, string> = {},
    ) =>
      memberPage.request.post(mcpResource, {
        headers: {
          Accept: "application/json, text/event-stream",
          ...bearer(value),
          ...headers,
        },
        data: { jsonrpc: "2.0", ...message },
      });
    const legacyVersion = "2025-11-25";
    const legacyInitialize = await mcp(
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: legacyVersion,
          capabilities: {},
          clientInfo: { name: "Wallie fixture", version: "1" },
        },
      },
      targetToken.access_token,
    );
    expect(legacyInitialize.status()).toBe(200);
    expect(await readMcpResponse(legacyInitialize)).toMatchObject({
      id: 1,
      result: { protocolVersion: legacyVersion },
    });
    const legacyHeaders = { "MCP-Protocol-Version": legacyVersion };
    const initialized = await mcp(
      { method: "notifications/initialized" },
      targetToken.access_token,
      legacyHeaders,
    );
    expect(initialized.status()).toBe(202);
    const listName = "wallie_list_sessions";
    const legacyTool = await mcp(
      {
        id: 2,
        method: "tools/call",
        params: { name: listName, arguments: { limit: "1" } },
      },
      targetToken.access_token,
      legacyHeaders,
    );
    expect(legacyTool.status()).toBe(200);
    expect(await readMcpResponse(legacyTool)).toMatchObject({
      id: 2,
      result: { structuredContent: { items: [], nextCursor: null } },
    });

    const modernVersion = "2026-07-28";
    const modernHeaders = {
      "MCP-Protocol-Version": modernVersion,
      "Mcp-Method": "tools/call",
      "Mcp-Name": listName,
    };
    const modernRequest = {
      id: 3,
      method: "tools/call",
      params: {
        name: listName,
        arguments: { limit: "1" },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": modernVersion,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "wallie-e2e", version: "1.0.0" },
        },
      },
    };
    const modernTool = await mcp(modernRequest, targetToken.access_token, modernHeaders);
    expect(modernTool.status()).toBe(200);
    expect(await readMcpResponse(modernTool)).toMatchObject({
      id: 3,
      result: { structuredContent: { items: [], nextCursor: null } },
    });

    const deniedRefresh = await refresh(targetToken.refresh_token, otherTarget);
    expect(deniedRefresh.status()).toBe(400);
    expect(await deniedRefresh.json()).toEqual({ error: "invalid_target" });
    const targetRefresh = await refresh(targetToken.refresh_token, mcpResource);
    expect(targetRefresh.status()).toBe(200);
    const targetSuccessor = tokenReceipt.parse(await targetRefresh.json());
    const badAudienceReplay = await refresh(targetToken.refresh_token, otherTarget);
    expect(badAudienceReplay.status()).toBe(400);
    expect(await badAudienceReplay.json()).toEqual({ error: "invalid_grant" });
    const revokedModern = await mcp(modernRequest, targetSuccessor.access_token, modernHeaders);
    expect(revokedModern.status()).toBe(401);

    const second = await exchange(await consent(false));
    expect(second.status()).toBe(200);
    const active = tokenReceipt.parse(await second.json());
    expect((await mcp(modernRequest, active.access_token, modernHeaders)).status()).toBe(401);
    expect((await readSessions(active.access_token)).status()).toBe(200);
    await memberPage.goto(`/w/${workspace.slug}/sessions`);
    await memberPage.getByRole("link", { name: "Settings", exact: true }).click();
    await memberPage
      .getByRole("navigation", { name: "Settings categories" })
      .locator(`a[href="/w/${workspace.slug}/settings?category=personal"]`)
      .click();
    await memberPage.getByRole("link", { name: "App connections", exact: true }).click();
    const connections = memberPage.locator("#connected-clients");
    await expect(connections.getByText(clientName, { exact: true }).first()).toBeVisible();
    await memberPage.screenshot({
      path: testInfo.outputPath("03-oauth-connection.png"),
      fullPage: true,
    });
    const disconnectApp = connections.getByRole("button", { name: /^Disconnect app: / });
    await disconnectApp.click();
    const dialog = memberPage.getByRole("alertdialog");
    await expect(dialog).toHaveAccessibleName(`Disconnect ${clientName}?`);
    await expect(dialog.getByRole("button", { name: "Keep connection" })).toBeFocused();
    await memberPage.screenshot({
      path: testInfo.outputPath("04-oauth-disconnect-confirmation.png"),
    });
    const disconnected = memberPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/oauth-clients"),
      { timeout: 10_000 },
    );
    await dialog.getByRole("button", { name: "Disconnect app", exact: true }).click();
    expect((await disconnected).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    await expect(disconnectApp).toHaveCount(0);
    await expect(connections.getByRole("heading", { name: "App connections" })).toBeFocused();
    expect((await readSessions(active.access_token)).status()).toBe(401);
    await memberPage.screenshot({
      path: testInfo.outputPath("05-oauth-disconnected.png"),
      fullPage: true,
    });
    await connections.getByRole("link", { name: "Connection history" }).click();
    await expect(connections.getByText("Original expiry", { exact: false }).first()).toBeVisible();
    await expect(disconnectApp).toHaveCount(0);
  } finally {
    await memberContext?.close();
    if (listener.listening) await once(listener.close(), "close");
    if (workspaceId) await checked(admin.from("workspaces").delete().eq("id", workspaceId));
    const deleted = await admin.auth.admin.deleteUser(user.id);
    if (deleted.error) throw deleted.error;
    if (consentingUserId) {
      const memberDelete = await admin.auth.admin.deleteUser(consentingUserId);
      if (memberDelete.error) throw memberDelete.error;
    }
  }
});

import { APIError } from "@vercel/sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("@vercel/sandbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/sandbox")>();
  return { ...actual, Sandbox: { list: mocked.list } };
});

import { validateVercelSandboxCredentialsUnbounded } from "./server";

const credentials = { projectId: "prj_123", teamId: "team_123", token: "vca_secret_token" };

function vercelApiResponse(status: number, body: unknown = {}) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(body, { status }));
}

describe("validateVercelSandboxCredentialsUnbounded", () => {
  beforeEach(() => {
    mocked.list.mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [401, "Vercel rejected the token or team access."],
    [403, "Vercel rejected the token or team access."],
    [404, "Vercel project not found for that team."],
  ])("marks a %s project answer as a rejection of the credentials", async (status, error) => {
    vercelApiResponse(status);

    await expect(validateVercelSandboxCredentialsUnbounded(credentials)).resolves.toEqual({
      error,
      ok: false,
      rejected: true,
    });
    expect(mocked.list).not.toHaveBeenCalled();
  });

  it("does not call a Vercel outage a rejection", async () => {
    vercelApiResponse(503);

    await expect(validateVercelSandboxCredentialsUnbounded(credentials)).resolves.toEqual({
      error: "Vercel project validation failed with status 503.",
      ok: false,
    });
  });

  it("does not call an unreachable Vercel API a rejection", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));

    await expect(validateVercelSandboxCredentialsUnbounded(credentials)).resolves.toEqual({
      error: "fetch failed",
      ok: false,
    });
  });

  it("marks a refused sandbox listing as a rejection, without echoing the token", async () => {
    vercelApiResponse(200, { name: "Runner" });
    mocked.list.mockRejectedValue(
      new APIError(new Response(null, { status: 403 }), {
        message: "Status code 403 is not ok",
        json: { error: { code: "forbidden", message: `Token ${credentials.token} lacks access` } },
      }),
    );

    const result = await validateVercelSandboxCredentialsUnbounded(credentials);

    expect(result).toMatchObject({ ok: false, rejected: true });
    expect(JSON.stringify(result)).not.toContain(credentials.token);
  });

  it("does not call a failed sandbox listing a rejection when Vercel errored", async () => {
    vercelApiResponse(200, { name: "Runner" });
    mocked.list.mockRejectedValue(
      new APIError(new Response(null, { status: 500 }), { message: "Status code 500 is not ok" }),
    );

    const result = await validateVercelSandboxCredentialsUnbounded(credentials);

    expect(result).toMatchObject({ ok: false });
    expect(result).not.toHaveProperty("rejected");
  });

  it("returns the project name for working credentials", async () => {
    vercelApiResponse(200, { name: "Runner" });

    await expect(validateVercelSandboxCredentialsUnbounded(credentials)).resolves.toEqual({
      ok: true,
      projectName: "Runner",
    });
    expect(mocked.list).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1, projectId: "prj_123", teamId: "team_123" }),
    );
  });
});

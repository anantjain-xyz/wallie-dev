import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchLinearIssue } from "./client";

afterEach(() => vi.unstubAllGlobals());

describe("fetchLinearIssue", () => {
  it("asks for and returns every key of the issue and its stable id", async () => {
    const issue = {
      id: "66310000-0000-4000-8000-000000000001",
      identifier: "OPS-5",
      previousIdentifiers: ["ENG-1"],
      title: "Moved issue",
      description: "",
      url: "https://linear.app/acme/issue/OPS-5",
    };
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body)) as { query: string };
      // Linear answers with the requested fields only.
      return Response.json({
        data: {
          issue: Object.fromEntries(
            Object.entries(issue).filter(([field]) =>
              new RegExp(`\\b${field}\\b`).test(query.split("issue(id: $id)")[1]!),
            ),
          ),
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchLinearIssue("key", "ENG-1")).resolves.toEqual(issue);
  });
});

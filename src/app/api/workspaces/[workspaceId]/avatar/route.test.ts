import { beforeEach, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  remove: vi.fn(),
  updateResult: vi.fn(),
  uploadWorkspaceObject: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    from: () => ({ update: () => ({ eq: mocked.updateResult }) }),
    storage: {
      from: () => ({
        getPublicUrl: () => ({ data: { publicUrl: "https://example.test/avatar.png" } }),
        remove: mocked.remove,
      }),
    },
  }),
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({
    context: { workspace: { avatar_path: "old.png", id: WORKSPACE } },
    ok: true,
  }),
}));
vi.mock("@/lib/workspaces/resource-operations", () => ({
  uploadWorkspaceObject: mocked.uploadWorkspaceObject,
}));

import { POST } from "./route";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function upload(name = "avatar.png", bytes = PNG) {
  const body = new FormData();
  body.append("file", new File([new Uint8Array(bytes)], name, { type: "image/png" }));
  return POST(new Request("http://localhost/", { body, method: "POST" }), {
    params: Promise.resolve({ workspaceId: WORKSPACE }),
  });
}
const uploadedPath = () => mocked.uploadWorkspaceObject.mock.calls[0]?.[1].path as string;

beforeEach(() => {
  vi.clearAllMocks();
  mocked.uploadWorkspaceObject.mockResolvedValue({ error: null });
  mocked.remove.mockResolvedValue({ error: null });
});

it.each([
  ["empty", []],
  ["not the image its type names", [1]],
])("refuses a file that is %s", async (_name, bytes) => {
  expect((await upload("avatar.png", bytes)).status).toBe(400);
  expect(mocked.uploadWorkspaceObject).not.toHaveBeenCalled();
});

it("removes the previous avatar after the new one is saved", async () => {
  mocked.updateResult.mockResolvedValue({ error: null });
  expect((await upload()).status).toBe(200);
  expect(mocked.remove.mock.calls).toEqual([[["old.png"]]]);
});

it("removes the new upload when the database refuses it", async () => {
  const error = { code: "23514", message: "refused" };
  mocked.updateResult.mockResolvedValue({ error });
  await expect(upload()).rejects.toBe(error);
  expect(mocked.remove.mock.calls).toEqual([[[uploadedPath()]]]);
});

it("keeps the new upload when the update may have committed", async () => {
  // supabase-js reports a lost response without a database error code.
  const error = { code: "", message: "TypeError: fetch failed" };
  mocked.updateResult.mockResolvedValue({ error });
  await expect(upload()).rejects.toBe(error);
  expect(mocked.remove).not.toHaveBeenCalled();
});

it("answers 400 when the body is not a form", async () => {
  const response = await POST(new Request("http://localhost/", { body: "{}", method: "POST" }), {
    params: Promise.resolve({ workspaceId: WORKSPACE }),
  });
  expect(response.status).toBe(400);
});

it.each(["logo.png?v2", "a.x/%2e%2e/%2e%2e/other/file", "a.../../file"])(
  "keeps the file name %s out of the object path",
  async (name) => {
    mocked.updateResult.mockResolvedValue({ error: null });
    expect((await upload(name)).status).toBe(200);
    expect(uploadedPath()).toMatch(new RegExp(`^${WORKSPACE}/[0-9a-f-]{36}\\.png$`));
  },
);

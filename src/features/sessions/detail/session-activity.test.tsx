import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SessionActivityFallback } from "@/features/sessions/detail/session-activity";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

describe("SessionActivity", () => {
  it("provides a stable streamed loading state", () => {
    const html = renderToStaticMarkup(<SessionActivityFallback />);

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading run history"');
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PipelineLoadingSkeleton } from "@/features/pipeline/loading-skeleton";

describe("PipelineLoadingSkeleton", () => {
  it("renders an accessible non-interactive pipeline fallback matching adaptive lanes", () => {
    const html = renderToStaticMarkup(createElement(PipelineLoadingSkeleton));

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("data-route-loading");
    expect(html).toContain('aria-label="Loading Sessions Board"');
    expect(html).toContain(
      "min-h-[calc(100svh-var(--shell-scroll-padding)-env(safe-area-inset-bottom))]",
    );
    expect(html).toContain(
      "pipeline-wide:h-[calc(100svh-var(--shell-scroll-padding)-env(safe-area-inset-bottom))]",
    );
    expect(html).toContain("flex flex-col");
    expect(html).toContain("bg-canvas");
    expect(html).toContain("minmax(280px,1fr)");
    expect(html).toContain("--pipeline-stage-count");
    expect(html).toContain("pipeline-wide:overflow-auto");
    expect(html).not.toContain("max-h-");
    expect((html.match(/<article/g) ?? []).length).toBe(3);
    expect((html.match(/animate-pulse/g) ?? []).length).toBeLessThan(40);
    expect(html).not.toMatch(/<(?:a|button|input|select|textarea)\b/);
  });

  it("scales lane geometry to the requested stage count", () => {
    const html = renderToStaticMarkup(createElement(PipelineLoadingSkeleton, { stageCount: 7 }));
    expect(html).toContain("--pipeline-stage-count:7");
    expect((html.match(/<article/g) ?? []).length).toBe(7);
    expect(html).toContain("hidden pipeline-wide:flex");
    expect((html.match(/hidden pipeline-wide:flex/g) ?? []).length).toBe(6);
  });
});

"use client";

import { useCallback, useEffect, useRef } from "react";

import { WorkspaceOnboardingForm } from "@/components/onboarding/workspace-onboarding-form";

export function CreateWorkspaceFixture({
  editAddress,
  name,
  taken,
}: {
  editAddress: boolean;
  name: string;
  taken: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const previewSlug = useCallback(
    async (slug: string) =>
      Response.json({ requested: slug, resolved: taken ? `${slug}-1` : slug }),
    [taken],
  );

  useEffect(() => {
    const container = containerRef.current;
    const input = container?.querySelector<HTMLInputElement>("#workspace-name");
    if (!input || !name) return;
    // Type through React's change handling, as a person would.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setValue?.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (editAddress) {
      container?.querySelector<HTMLButtonElement>('button[aria-label="Change address"]')?.click();
    }
  }, [editAddress, name]);

  return (
    <div ref={containerRef}>
      <WorkspaceOnboardingForm appHost="wallie.dev" previewSlug={previewSlug} />
    </div>
  );
}

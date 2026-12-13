import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { CreateWorkspaceFixture } from "./fixture";

/**
 * The create-workspace form with a fake address preview. `?state=` picks what
 * the preview answers: `free` (default) or `taken` (every address gets `-1`).
 * `name` prefills the workspace name and `edit=1` opens the address editor.
 */
export default async function CreateWorkspacePreview({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; name?: string; state?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const { edit, name, state } = await searchParams;
  return (
    <main
      className="mx-auto w-full max-w-[640px] px-6 pt-8 pb-16 sm:px-8 sm:pt-16"
      id="main-content"
    >
      <h1 className="type-page-title mb-6 sm:mb-8">Create workspace</h1>
      <CreateWorkspaceFixture
        editAddress={edit === "1"}
        name={name ?? ""}
        taken={state === "taken"}
      />
    </main>
  );
}

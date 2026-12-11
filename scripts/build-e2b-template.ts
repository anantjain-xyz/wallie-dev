import { defaultBuildLogger, Template } from "e2b";

/**
 * Build an E2B template sized for Wallie runs in the account that owns
 * E2B_API_KEY. E2B fixes CPU and memory when a template is built, so this is
 * how a workspace gets sandboxes larger than the 512 MB base template.
 *
 *   E2B_API_KEY=e2b_... pnpm exec tsx scripts/build-e2b-template.ts [name] [memoryMB] [cpuCount]
 *
 * Enter the printed name under Settings -> Sandbox provider -> E2B -> Template.
 * The template extends E2B's base image, which already has what Wallie's
 * sandbox setup expects: apt, sudo, npm, and the `user` home directory.
 */
async function main() {
  const [name = "wallie-8gb", memoryArgument = "8192", cpuArgument = "2"] = process.argv.slice(2);
  const memoryMB = Number(memoryArgument);
  const cpuCount = Number(cpuArgument);
  if (!process.env.E2B_API_KEY) throw new Error("Set E2B_API_KEY to the workspace's E2B API key.");
  if (!Number.isInteger(memoryMB) || memoryMB < 512) {
    throw new Error("memoryMB must be a whole number of at least 512.");
  }
  if (!Number.isInteger(cpuCount) || cpuCount < 1) {
    throw new Error("cpuCount must be a positive whole number.");
  }

  const template = Template()
    .fromBaseImage()
    .runCmd("npm install -g n && n 22 && hash -r && corepack enable pnpm && command -v pnpm", {
      user: "root",
    });

  const built = await Template.build(template, name, {
    apiKey: process.env.E2B_API_KEY,
    cpuCount,
    memoryMB,
    onBuildLogs: defaultBuildLogger(),
  });
  console.log(
    `Built E2B template "${built.name}" (${built.templateId}): ${cpuCount} vCPU, ${memoryMB} MB.`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

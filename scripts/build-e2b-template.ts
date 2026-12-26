import { defaultBuildLogger, Template } from "e2b";

import { BROWSER_CHECK, PLAYWRIGHT_PACKAGE } from "../src/lib/sandbox/setup";

/**
 * Build an E2B template sized for Wallie runs in the account that owns
 * E2B_API_KEY. E2B fixes CPU and memory when a template is built, so this is
 * how a workspace gets sandboxes larger than the 512 MB base template.
 *
 *   E2B_API_KEY=e2b_... pnpm exec tsx scripts/build-e2b-template.ts [name] [memoryMB] [cpuCount]
 *
 * Enter the printed name under Settings -> Sandbox provider -> E2B -> Template.
 * The template extends E2B's base image, which already has what Wallie's
 * sandbox setup expects: apt, sudo, npm, and the `user` home directory. It adds
 * Node 22, pnpm, gh, and Playwright with Chromium, which setup then skips.
 *
 * Building under a name that is in use replaces that template for every new run.
 * Use a new name and switch the connection after checking it; see "E2B sandbox
 * size" in docs/architecture/sandbox-provider-contracts.md.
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
    })
    .runCmd("apt-get update && apt-get install -y gh && gh --version", { user: "root" })
    // E2B opens /usr/local to `user` only after the last step, and the packages
    // below must belong to `user` so that setup can still replace them.
    .runCmd("chmod -R 777 /usr/local", { user: "root" })
    .runCmd(`npm install -g ${PLAYWRIGHT_PACKAGE}`, { user: "user" })
    .runCmd("playwright install-deps chromium", { user: "root" })
    .runCmd("playwright install chromium", { user: "user" })
    // Fail the build instead of shipping a browser that setup would reinstall.
    .runCmd(BROWSER_CHECK, { user: "user" });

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

# Cloud development

Run these commands from the repository root on a Linux cloud machine with Bash, Node 24, npm, Corepack and Git. The full stack also needs Docker. For a reusable environment, put the first command in the cloud setup script. Source the second line in each new shell. The checkout must include these scripts.

```bash
bash scripts/cloud/run.sh setup
source scripts/cloud/activate.sh
pnpm run doctor
```

The setup uses the pnpm version in package.json, installs the frozen lockfile, and provisions Supabase CLI 2.113.0. It prefers system Chromium and otherwise downloads Playwright Chromium. The activation script points caches and tools at the ignored .wallie/cloud directory, enables Node proxy support, and gives TypeScript up to 4608 MiB of old space unless already configured. Use `pnpm run doctor` to explicitly select the repository script.

## UI without a database

Run `pnpm dev:ui` and visit `http://localhost:3000/dev/sessions-ledger` or `/dev/onboarding`. These fixtures use example data. Sign-in and jobs require the full stack. Configure a private HTTP preview on 3000 or forward it over SSH. Stop the server with Ctrl+C.

For a browser regression run, use a separate build and the fixture suite on port 3100.

```bash
pnpm build:cloud
pnpm check:route-budgets
pnpm exec playwright test --config playwright.cloud.config.ts e2e/factory-reference.spec.ts
```

Cloud web commands use local fallback fonts so builds can run without Google Fonts access. System Chromium may differ from Playwright's pinned revision. Use the standard build and browser configuration for release comparisons. Never deploy the offline build.

## Local backend and worker

Run `pnpm dev:cloud` to start the reduced CI Supabase stack, validate local credentials, and launch Next.js and the Node worker together. The CLI applies migrations and [seed data](../supabase/seed.sql) on initial database creation. The seed includes 18 sessions. Existing databases are preserved. Use `pnpm db:cloud` for the database alone.

The initial setup creates a private .env.local with a random encryption key, local URLs and fake sandbox selection. Keep that file with the local database. A conflicting configuration stops startup. Live GitHub publication and external provider calls require separate integrations. Forward both 3000 and 54321 to the same ports for local browser access to the web and Auth endpoints.

Ctrl+C stops the web and worker processes. Use `supabase stop` to stop the database separately. On small Docker vfs machines, each image layer copies its parents. The cold-start check catches the observed disk shortage. Prefer a larger disk or a copy-on-write Docker storage driver. Eight GiB free is a lower bound for the guard, not a capacity guarantee.

## Verification

```bash
node --test scripts/cloud/*.test.mjs
pnpm check
pnpm check:integration
```

Use a disposable local stack with the worker stopped for the integration checks. They exercise database types, SQL regressions, checkpoint continuity and factory execution. Run the ordinary production build and route budgets separately in a network-enabled release environment.

### Managed Codex hosts

The runner safety test exercises a real Git working directory. Wallie refuses to start that runner when it finds machine-level Codex configuration such as /etc/codex/config.toml. Keep that guard enabled. On the Debian 13 cloud image, use this equivalent split to run the safety file in a network-disabled container with a read-only checkout and the host Git executable.

```bash
pnpm check:fast
pnpm test --exclude src/lib/agent-runner/safety.test.ts
pnpm check:cloud-safety
pnpm check:cloudflare
```

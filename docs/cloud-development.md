# Cloud development

Run these commands from the repository root on a Linux cloud machine with Bash, Node 24, npm, Corepack and Git. Native Supabase needs a non-root Linux x86-64 user, Python 3.12+, curl, flock and access to npm, ghcr.io and pkg-containers.githubusercontent.com. Docker remains available for the CLI and integration checks. For a reusable environment, put the first command in the cloud setup script. Source the second line in each new shell. The checkout must include these scripts.

```bash
bash scripts/cloud/run.sh setup
source scripts/cloud/activate.sh
pnpm run doctor
```

The setup uses the pnpm version in package.json, installs the frozen lockfile, and prepares the selected Supabase backend. It prefers system Chromium and otherwise downloads Playwright Chromium. The activation script points caches and tools at the ignored .wallie/cloud directory, enables Node proxy support, and gives TypeScript up to 4608 MiB of old space unless already configured. Use `pnpm run doctor` to explicitly select the repository script.

## UI without a database

Run `pnpm dev:ui` and visit `http://localhost:3000/dev/sessions-ledger` or `/dev/onboarding`. These fixtures use example data. Sign-in and jobs require a running backend. Configure a private HTTP preview on 3000 or forward it over SSH. Stop the server with Ctrl+C.

For a browser regression run, use a separate build and the fixture suite on port 3100.

```bash
pnpm build:cloud
pnpm check:route-budgets
pnpm exec playwright test --config playwright.cloud.config.ts e2e/factory-reference.spec.ts
```

Cloud web commands use local fallback fonts so builds can run without Google Fonts access. System Chromium may differ from Playwright's pinned revision. Use the standard build and browser configuration for release comparisons. Never deploy the offline build.

## Local backend and worker

Keep `bash scripts/cloud/run.sh setup` as the Codex Cloud install command. For the Start skill, run `bash scripts/cloud/run.sh dev` from the repository root and wait for `http://localhost:3000/login`. This starts Supabase, Next.js and the Node worker. The setup snapshot itself leaves no services running.

### Native mode

Setup selects native mode on Docker `vfs` or when Docker is unavailable on a supported Linux host. It remembers the selection in `.wallie/supabase-mode`. Force it with `WALLIE_SUPABASE_MODE=native bash scripts/cloud/run.sh setup`. The native installer verifies the runtime layers, applies migrations, seeds a fresh database and checks Auth, PostgREST, Storage and Realtime. Run setup again after changing the pinned runtime. Stop the services first.

Run `bash scripts/cloud/run.sh login` in another terminal to generate a private, single-use link for the seeded Acme Corp account. Open it in the cloud browser. For a browser on your own machine, forward localhost ports 3000 and 54521 over SSH. Keep the backend private. The generated credentials and logs are under `.wallie/native/`. Native development uses the fake sandbox and refuses conflicting app settings in the shell or `.env.local`.

Ctrl+C stops the processes started by `dev`. To keep the database running across web restarts, start `bash scripts/cloud/run.sh db` in a separate terminal first. Stop that command with Ctrl+C when finished. Use `bash scripts/cloud/run.sh doctor` to check the selected mode and service status.

### Docker mode

Set `WALLIE_SUPABASE_MODE=docker` when running setup to install Supabase CLI 2.113.0 and select Docker for later commands. The CLI starts the reduced CI stack, applies migrations and loads [seed data](../supabase/seed.sql) on first startup. The cloud script validates local credentials and creates a private `.env.local` if absent. Use ports 3000 and 54321 for local browser access. Ctrl+C stops the web and worker. Use `supabase stop` to stop the database. The Docker integration checks require this mode and a disposable database. Live GitHub publication and external provider calls require separate integrations.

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

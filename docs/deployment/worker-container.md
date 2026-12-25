# Worker container

- Packages the existing worker for an always-on container host.
- Pinned Amazon Linux 2023 minimal image and Node 22.23.2 RPM, non-root user, locked production dependencies.
- Configuration is supplied when the container starts; no credentials are needed to build.
- Web hosting, Supabase, and sandbox providers remain separate services.
- OS packages come from the fixed `2023.12.20260918` repository snapshot; RPM inventory remains available to scanners. See [image qualification](aws/images/aws-image-publishing.md#verification-boundary).

## Build and verify

```bash
docker build -f docker/worker.Dockerfile -t wallie-worker:local .
node scripts/check-worker-container.mjs wallie-worker:local
```

- Smoke check: registration, empty queue polling, direct `SIGTERM`, and pre-stop draining while heartbeats continue and work polling stops.
- Also checks npm, locale support, compression, sharp, Next SWC, and Cursor parser bindings in the final image.
- Uses a synthetic Supabase API on an internal Docker network; no external services or real credentials.
- Checks non-root execution and exclusion of local environment files; removes its containers and network afterward.
- This verifies packaging and idle drain/shutdown. Unit tests cover pending claims, active jobs, and maintenance barriers; full pipeline and active-job recovery remain separate release checks.

## Keep the image in step with the code

- The image has production dependencies only. `pnpm check:deps` (rule `no-dev-dependencies-at-runtime`) fails when `src` or `cloudflare` imports a dev-only or undeclared package at run time.
- `src/lib/verification/container-images.invariants.test.ts` fails when a `COPY` in either Dockerfile names a missing or ignored path, or when a stage lacks a module its start command loads.
- No CI job builds the images; run the commands above after changing either Dockerfile.

## Run

```bash
docker run --detach --name wallie-worker \
  --env-file /secure/path/worker.env \
  --restart unless-stopped --stop-timeout 2700 \
  wallie-worker:local
```

- Supply the worker environment described in [Self-hosting](self-hosting.md#4-deploy-the-worker), including the existing encryption key and Supabase credentials.
- Supply a Docker-compatible environment file, or inject variables through the hosting platform's secret manager. Do not build credentials into the image.
- No inbound port is required. Allow outbound access to configured Supabase and integration endpoints.
- Node receives `SIGTERM` directly, stops claiming work, and drains active jobs while heartbeating.
- Allow **45 minutes** before forced termination; use `docker stop --time 2700 wallie-worker` for a manual stop.

## Drain before a planned stop

```bash
docker exec wallie-worker node scripts/worker-control.mjs status
docker exec wallie-worker node scripts/worker-control.mjs drain --timeout-seconds 2700 \
  && docker stop --time 120 wallie-worker
```

- `drain` exits successfully only after the **same worker** reports `drained`. It stops new claims, Cursor sign-in polling, and maintenance scheduling; already-claimed jobs finish.
- The drained worker stays alive, registered, and heartbeating until `SIGTERM`. Drain is one-way; restart to resume work.
- A failed, missing, changed-worker, or timed-out status check must abort the stop. A CLI timeout leaves the worker draining; inspect it and retry the command.
- Control uses an owner-only Unix socket; no inbound port. The image sets `WORKER_CONTROL_SOCKET=/tmp/wallie-worker/control.sock`. Outside Docker, opt in with an absolute path in a worker-owned `0700` directory; unset disables control. Give each worker its own path.
- **ECS gate:** Fargate allows at most a [120-second stop timeout](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html). Deployment tooling must drain and verify each exact old task **before** requesting replacement, scale-in, or stop. The image supplies worker control; automatic ECS rollout/scale-in protection remains to be implemented and tested.

See [Worker operations](worker-operations.md) for drain and recovery behavior.

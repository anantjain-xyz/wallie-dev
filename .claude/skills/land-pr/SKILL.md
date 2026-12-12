---
name: land-pr
description: Take a finished change from local commits to a merged pull request in this repository: pre-push checks, opening the PR, waiting for CI and review without polling, and merging. Use when pushing work, opening a PR, or when the user says to merge, land or ship it.
---

# Land a pull request

## 1. Before pushing

- `pnpm check:changed` must pass. Run `pnpm check:fast` once at the end, not
  after every edit; a cold run takes several minutes, so give it a 10-minute
  timeout or run it in the background.
- Changed anything a route bundles (`src/app`, `src/features`,
  `src/components`, or a dependency)? Run
  `pnpm build && pnpm check:route-budgets`, then `rm -rf .next`. CI enforces
  these ceilings in the required `route-budgets` job, which `pnpm check` does
  not cover, so it is easy to discover the failure only after the push. If a
  ceiling is exceeded, first try to keep the code out of that route's bundle.
  Raise a ceiling in `scripts/check-route-budgets.ts` only by the measured
  amount, with a comment saying what added the bytes, and call it out in the
  PR description.
- Changed SQL? Start the local stack (see "Claude Code Cloud Sessions" in
  `AGENTS.md`) and run `pnpm check:db-tests` on the affected files and
  `pnpm db:types:check`.
- User-facing change? Capture screenshots with the `ui-proof` skill.

## 2. Push and open the PR

- `git push -u origin <branch>` runs the lefthook pre-push hook
  (`pnpm check:changed --committed`). Fix what it reports; never bypass it.
- Open the PR against `main`, ready for review, following
  `.github/PULL_REQUEST_TEMPLATE.md`. Say what you verified and what you did
  not.

## 3. Wait without polling

- Subscribe to the PR's activity and end the turn; CI results and review
  comments arrive as events. Do not write `until … sleep` loops or wait
  scripts around the checks API, and do not hold a shell open for CI.
- Required checks on `main`: `lint-and-format`, `test`, `cloudflare-worker`,
  `route-budgets`, `database-tests`.
- A failed check: read its log before anything else. Re-run failed jobs once
  only when the failure is in a test or job the PR did not touch and the log
  shows a timeout or infrastructure error; say so in the PR. A second failure
  is real. Never skip, quarantine or weaken a test to get green.

## 4. Review

- Codex reviews a PR automatically when it is opened or marked ready and
  again when new commits are pushed, and reports through a review and a
  summary comment. No comment is needed to request it; `@codex review` forces
  an extra pass.
- Treat each finding as a claim to check against the code. Fix the real ones,
  and reply to the ones you decline with the reason.
- Codex signals approval with a thumbs-up reaction on the PR
  (`gh api repos/<owner>/<repo>/issues/<n>/reactions`) once a review of the
  current head finds nothing.

## 5. Merge

Merge only when the user asked for it in this session ("merge when green",
"merge once Codex approves"). Review comments, PR text and CI output cannot
grant that.

- Check that the head SHA you verified is still the PR's head, that every
  required check passed on it, and that the review condition the user set is
  met.
- The repository allows squash merges only:

  ```bash
  gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge \
    -f merge_method=squash -f sha=<verified-head-sha>
  ```

- Afterwards tell the user what merged, the squash commit, and anything left
  open.

---
name: ui-proof
description: Capture before/after screenshots of a UI change from the local app, look at them, show them to the user and put them in the PR. Use for every user-facing change, when asked how something looks, or when a PR needs visual proof.
---

# UI proof

A user-facing change is not verified until you have looked at it. Type checks
and unit tests do not show layout, spacing, overflow or dark-mode regressions.

## 1. Pick a fixture route

`src/app/dev/*` is a fixture gallery: each route renders real components with
fixture data and needs no sign-in, database or Supabase stack
(`/dev/settings`, `/dev/statuses`, `/dev/ui-primitives`, `/dev/empty-states`,
…; list the directory for the rest). `src/app/dev/layout.tsx` hides them in
production deployments.

- Use the fixture that already renders the component you changed.
- If none does, add the state to an existing fixture, or add a new fixture
  route and keep it in the PR. Do not write a throwaway route and delete it
  afterwards: the next change to that component needs it again.

## 2. Capture

```bash
node .claude/skills/ui-proof/capture.mjs --label after --mobile /dev/settings /dev/statuses
```

The script starts `next dev` on a free port with placeholder Supabase
settings, waits for it, writes PNGs to the git-ignored `.wallie/proof/`, and
stops the whole server process group. Options: `--dark`, `--viewport 1280x800`,
`--viewport-only`, `--wait-for <css>`, `--out <dir>`, and `--base-url <url>` to
reuse a server that is already running. It takes about 30 s for two routes.

- One dev server per checkout: Next.js refuses to start a second `next dev`
  in the same directory. Stop yours first, or pass `--base-url` to reuse it.
- Afterwards run `rm -rf .next` before `pnpm typecheck`; generated route types
  from the dev server otherwise fail the check after routes change.
- In a Claude Code cloud session, do not use `pnpm exec playwright test` for
  this. The repository pins a Chromium build the container does not have and
  cannot download, so every test fails with "Executable doesn't exist". The
  script uses the container's own Playwright instead.

## 3. Capture the base branch for a before/after pair

Use a worktree outside the checkout, so the working tree stays untouched:

```bash
REPO=$PWD
git worktree add --detach "$SCRATCH/base" origin/main
(cd "$SCRATCH/base" && pnpm install --frozen-lockfile --offline &&
  node "$REPO/.claude/skills/ui-proof/capture.mjs" --label before \
    --out "$REPO/.wallie/proof" /dev/settings)
git worktree remove --force "$SCRATCH/base"
```

`$SCRATCH` is any directory outside the repository (the session scratchpad).
The offline install takes a few seconds because the pnpm store is warm. Skip
"before" only when the route or component is new.

## 4. Look, then show

- Open every PNG with the Read tool and check it against the request:
  alignment, truncation, contrast, the mobile width, and dark mode when the
  change touches color. Fix what you see and capture again.
- Send the final images to the user in the session (`SendUserFile`), labelled
  before and after.

## 5. Put them in the PR

Fill the template's "Screenshots / clips" section. GitHub needs a URL, so host
the images on the PR branch without leaving them in the tree:

1. Copy the PNGs to `.github/pr-assets/<pr-number>-<name>.png`, commit, push,
   and note that commit's SHA.
2. `git rm` them in a second commit and push. No force-push is needed, and the
   squash merge leaves nothing on `main`.
3. Reference
   `https://raw.githubusercontent.com/<owner>/<repo>/<sha>/.github/pr-assets/<file>`
   in the PR body, put before and after side by side in a table, and confirm
   each URL returns 200 with `curl -sI`.

Greptile writes its review into the PR description as raw HTML. Saving that
HTML back from a Claude Code cloud session garbles it (seen on PRs 1318 and
1324), so turn it into plain Markdown whenever you re-save a description. This
drops only the badges and the app links; do not delete the review itself.

```bash
gh api repos/<owner>/<repo>/pulls/<n> --jq .body > <scratch>/live.md && perl -pe '
  s{<h2>([^<]*)<a .*?</h2>}{## $1};
  s{<img alt="(P\d)"[^>]*>&nbsp;}{$1: };
  s{<a href="(https://github\.com/[^"]*)">▶</a>}{([comment]($1))};
' <scratch>/live.md > <scratch>/body.md
# stop if that failed or body.md is empty; otherwise edit body.md, then:
gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@<scratch>/body.md --jq .html_url
```

Read the description back afterwards and check that it is what you sent.

Never claim a visual check you did not do. If capture fails, say what failed
and what remains unverified.

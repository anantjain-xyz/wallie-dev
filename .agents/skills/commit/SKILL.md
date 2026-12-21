---
name: commit
description: Create a well-scoped git commit from the intended changes.
---

# Commit

Steps:
- Inspect `git status`, `git diff`, and `git diff --staged`.
- Stage only intended paths by name.
- Keep generated artifacts, logs, credentials, and screenshots out of commits.
- Match the repository's commit-message style.
- Use `git commit -F <file>` for multi-line messages.
- Preserve Wallie's configured Git author and committer. Do not change `user.name` / `user.email`, use per-command identity config, pass `--author`, set `GIT_AUTHOR_*` or `GIT_COMMITTER_*`, or add `Co-authored-by` trailers.
- Do not bypass hooks with `--no-verify`.
- Leave commits on the branch Wallie checked out. Wallie's trusted publisher captures them after the run and updates the branch and pull request.
